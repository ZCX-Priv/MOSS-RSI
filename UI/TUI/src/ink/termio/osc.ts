// UI/TUI/src/ink/termio/osc.ts
/**
 * OSC（操作系统命令）类型与解析器
 */

import { Buffer } from 'node:buffer';

import { env } from '../../lib/env';
import { execFileNoThrow } from '../../lib/exec-file-no-throw';
import { BEL, ESC, ESC_TYPE, SEP } from './ansi';
import type { Action, Color, TabStatusAction } from './types';

/** OSC 引导前缀：ESC 后跟 `]`。 */
const OSC_PREFIX = ESC + String.fromCharCode(ESC_TYPE.OSC);

/** 字符串终止符（ESC \）——终止 OSC 时 BEL 的替代方案 */
const ST = ESC + '\\';

/**
 * 绝不能出现在 OSC 载荷内部的字符：C0/C1 控制字符会终止序列
 * 或把序列偷渡到载荷边界之外（BEL 和 ST 是终止符，ESC 开启
 * 新序列，C1 字节在 8 位终端上含义相同）。此处不会剥离
 * 空格——标题和通知文本合法地包含空格；唯一原始空格不安全的
 * 载荷（OSC 8 URI）会在超链接入口（sanitizeHyperlinkUrl）
 * 剥离它。不可信文本（模型输出、插件消息、会话标题）会进入
 * OSC 构造函数；此处的剥离是阻止注入序列进入终端的
 * 唯一关卡。
 */
const OSC_PAYLOAD_UNSAFE = /[\x00-\x1f\x7f-\x9f]/g;

function sanitizeOscPart(part: string | number): string | number {
  return typeof part === 'number' ? part : part.replace(OSC_PAYLOAD_UNSAFE, '');
}

/**
 * 生成 OSC 序列：ESC ] p1;p2;...;pN <terminator>。
 * 对 Kitty 使用 ST 终止符（避免蜂鸣），其他终端使用 BEL。
 * @param parts - 序列各部分，以分号连接。字符串部分中的控制
 * 字符会被剥离（见 OSC_PAYLOAD_UNSAFE）。
 * @returns 完整的 OSC 序列字符串。
 */
export function osc(...parts: (string | number)[]): string {
  const terminator = env.terminal === 'kitty' ? ST : BEL;
  return `${OSC_PREFIX}${parts.map(sanitizeOscPart).join(SEP)}${terminator}`;
}

/**
 * 为终端复用器透传包装转义序列。
 * tmux 和 GNU screen 会拦截转义序列；DCS 透传可将它们
 * 原样隧道传输到外层终端。
 *
 * tmux 3.3+ 通过 `allow-passthrough`（默认关闭）控制此功能。关闭时，
 * tmux 会静默丢弃整个 DCS——不会产生乱码，也不会比未包装的 OSC 更糟。
 * 需要透传的用户可在自己的 .tmux.conf 中设置；我们不会改动它。
 *
 * 切勿包装 BEL：原始的 \x07 会触发 tmux 的 bell-action（窗口标志）；
 * 包装后的 \x07 是不透明的 DCS 载荷，tmux 永远不会看到铃声。
 * @param sequence - 要包装的转义序列。
 * @returns 在 tmux 或 GNU screen 中返回经 DCS 透传包装的序列，
 *   否则原样返回该序列。
 */
export function wrapForMultiplexer(sequence: string): string {
  if (process.env['TMUX']) {
    const escaped = sequence.replaceAll('\x1b', '\x1b\x1b');
    return `\x1bPtmux;${escaped}\x1b\\`;
  }
  if (process.env['STY']) {
    return `\x1bP${sequence}\x1b\\`;
  }
  return sequence;
}

/**
 * 将负载包装进 tmux 的 DCS 透传：ESC P tmux ; <payload> ESC \
 * tmux 将负载转发给外层终端，绕过其自身的解析器。
 * 内部的 ESC 必须双写。需要在
 * ~/.tmux.conf 中设置 `set -g allow-passthrough on`；未设置时，tmux 会静默丢弃整个 DCS（无回归）。
 */
function tmuxPassthrough(payload: string): string {
  return `${ESC}Ptmux;${payload.replaceAll(ESC, ESC + ESC)}${ST}`;
}

/**
 * 通过 `tmux load-buffer` 将文本加载到 tmux 的粘贴缓冲区。
 * -w（tmux 3.2+）通过 tmux 自己的 OSC 52 发送，
 * 传播到外层终端的剪贴板。iTerm2 会去掉 -w：tmux 的 OSC 52 发送
 * 会通过 SSH 使 iTerm2 会话崩溃。
 *
 * @param text - 要加载到 tmux 粘贴缓冲区的文本。
 * @returns 成功加载缓冲区时返回 true；不在 tmux 中
 *   或 tmux 命令失败时返回 false。
 */
async function tmuxLoadBuffer(text: string): Promise<boolean> {
  if (!process.env['TMUX']) return false;
  const args =
    process.env['LC_TERMINAL'] === 'iTerm2' ? ['load-buffer', '-'] : ['load-buffer', '-w', '-'];
  const { code } = await execFileNoThrow('tmux', args, {
    input: text,
    useCwd: false,
    timeout: 2000,
  });
  return code === 0;
}

let windowsClipboardQueue: Promise<unknown> = Promise.resolve();

/**
 * OSC 52 剪贴板写入：ESC ] 52 ; c ; <base64> BEL/ST
 * 'c' 选择剪贴板（相对于 X11 上 primary selection 的 'p'）。
 *
 * 在 tmux 内（设置了 $TMUX）时，`tmux load-buffer -w -` 是首选路径。tmux
 * 缓冲区始终可达——可跨 SSH 工作、在 detach/reattach 后存活、不受过期
 * 环境变量影响。-w 标志（tmux 3.2+）告诉 tmux 也通过其自身的 OSC 52 路径
 * 传播到外层终端，tmux 会为已连接的客户端正确包装它。在较老的 tmux 上，
 * -w 被忽略，缓冲区仍会加载。iTerm2 下会去掉 -w，因为 tmux 自身的 OSC 52
 * 发射（空选择参数：ESC]52;;b64）在 SSH 下会让 iTerm2 崩溃。
 *
 * load-buffer 成功后，我们还会返回一个 DCS 直通包装的 OSC 52 供调用方写入
 * stdout。我们的序列使用显式 `c`（而非 tmux 会崩溃的空参数变体），从而
 * 绕开空选择器路径。配合 `allow-passthrough on` 和支持 OSC 52 的外层终端，
 * 选择可到达系统剪贴板；若任一关闭，tmux 会静默丢弃 DCS，而 prefix+] 仍
 * 可用。
 *
 * 若 load-buffer 完全失败，则回落到原始 OSC 52。
 *
 * 在 tmux 之外，向 stdout 写入原始 OSC 52（写入由调用方处理）。
 *
 * 本地（无 SSH_CONNECTION）：还会调用原生命令行剪贴板工具。OSC 52 和
 * tmux -w 都依赖终端设置——iTerm2 默认禁用 OSC 52，VS Code 首次使用时会
 * 弹出权限提示。原生工具（pbcopy/wl-copy/xclip/xsel/PowerShell）绕过终端
 * 设置。在 SSH 下它们会写入远端剪贴板——此时 OSC 52 才是正确的路径。
 *
 * @param text - 要放入剪贴板的文本。
 * @returns 供调用方写入 stdout 的序列（tmux 之外为原始 OSC 52，tmux 内为
 *   DCS 包装形式）。
 */
export async function setClipboard(text: string): Promise<string> {
  if (process.platform !== 'win32' || process.env['SSH_CONNECTION']) {
    return setClipboardNow(text);
  }
  // 序列化整个 Windows 路径，包括返回的 OSC 52。一个
  // 较旧的本地写入器必须先完成，下一次复制才能到达终端。
  const pending = windowsClipboardQueue.then(() => setClipboardNow(text));
  windowsClipboardQueue = pending.catch(() => {});
  return pending;
}

async function setClipboardNow(text: string): Promise<string> {
  const b64 = Buffer.from(text, 'utf8').toString('base64');
  const raw = osc(OSC.CLIPBOARD, 'c', b64);

  // 原生安全网——首先触发，在 tmux 等待之前，以便快速
  // 选择后的焦点切换不会与 pbcopy 竞争。之前这运行
  // 在 await tmux load-buffer 之后，增加约 50-100ms 的子进程延迟
  // 甚至在 pbcopy 开始之前——快速 cmd+tab → 粘贴会抢先。
  // 以 SSH_CONNECTION（而非 SSH_TTY）为门控，因为 tmux 面板会继承 SSH_TTY
  // 永久存在，而 SSH_CONNECTION 在 tmux 的默认 update-environment 中，
  // 本地附加时清除。Windows 在返回 OSC 52 前等待，以便
  // 失败的较新原生复制之后不能跟着较旧的原生写入。
  if (!process.env['SSH_CONNECTION']) {
    if (process.platform === 'win32') await copyWindows(text);
    else copyNative(text);
  }

  const tmuxBufferLoaded = await tmuxLoadBuffer(text);

  // 内部 OSC 直接使用 BEL（而非 osc()）——ST 的 ESC 需要双写
  // 也是，且 BEL 在 OSC 52 中处处可用。
  if (tmuxBufferLoaded) return tmuxPassthrough(`${ESC}]52;c;${b64}${BEL}`);
  return raw;
}

// Linux 剪贴板工具：undefined = 尚未探测，null = 无可用。
// 探测顺序：wl-copy（Wayland）→ xclip（X11）→ xsel（X11 回退）。
// 首次尝试后缓存，使重复的鼠标抬起跳过探测链。
let linuxCopy: 'wl-copy' | 'xclip' | 'xsel' | null | undefined;

/**
 * 调用原生剪贴板工具作为 OSC 52 的安全网。
 * 仅在非 SSH 会话中调用（在 SSH 上，这些工具会写入
 * 远程机器的剪贴板 —— OSC 52 才是那里的正确路径）。
 * 发后即忘：失败时静默，因为 OSC 52 可能已成功。
 */
function copyNative(text: string): void {
  const opts = { input: text, useCwd: false, timeout: 2000 };
  switch (process.platform) {
    case 'darwin':
      void execFileNoThrow('pbcopy', [], opts);
      return;
    case 'linux': {
      if (linuxCopy === null) return;
      if (linuxCopy === 'wl-copy') {
        void execFileNoThrow('wl-copy', [], opts);
        return;
      }
      if (linuxCopy === 'xclip') {
        void execFileNoThrow('xclip', ['-selection', 'clipboard'], opts);
        return;
      }
      if (linuxCopy === 'xsel') {
        void execFileNoThrow('xsel', ['--clipboard', '--input'], opts);
        return;
      }
      // 首次调用：先探测 wl-copy（Wayland），再探测 xclip/xsel（X11），缓存胜出者。
      void execFileNoThrow('wl-copy', [], opts).then((r) => {
        if (r.code === 0) {
          linuxCopy = 'wl-copy';
          return;
        }
        void execFileNoThrow('xclip', ['-selection', 'clipboard'], opts).then((r2) => {
          if (r2.code === 0) {
            linuxCopy = 'xclip';
            return;
          }
          void execFileNoThrow('xsel', ['--clipboard', '--input'], opts).then((r3) => {
            linuxCopy = r3.code === 0 ? 'xsel' : null;
          });
        });
      });
      return;
    }
  }
}

/** 显式读取 UTF-8 字节；剪贴板内容绝不进入命令文本。 */
async function copyWindows(text: string): Promise<void> {
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false), $false)',
    'Set-Clipboard -Value ($reader.ReadToEnd())',
  ].join('; ');
  // 请核: Windows PowerShell 5.1 / PowerShell 7 的原生 Unicode、超时终止与 STA 剪贴板行为须在 Windows 实机验收。
  for (const executable of ['powershell.exe', 'pwsh.exe']) {
    const result = await execFileNoThrow(
      executable,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', command],
      { input: text, useCwd: false, timeout: 2000 },
    );
    if (result.code === 0) return;
  }
  // 两个工具都失败或超时：调用方仍会发出 OSC 52。
}

/**
 * OSC 命令编号
 */
export const OSC = {
  SET_TITLE_AND_ICON: 0,
  SET_ICON: 1,
  SET_TITLE: 2,
  SET_COLOR: 4,
  SET_CWD: 7,
  HYPERLINK: 8,
  ITERM2: 9, // iTerm2 专有序列
  SET_FG_COLOR: 10,
  SET_BG_COLOR: 11,
  SET_CURSOR_COLOR: 12,
  CLIPBOARD: 52,
  KITTY: 99, // Kitty 通知协议
  RESET_COLOR: 104,
  RESET_FG_COLOR: 110,
  RESET_BG_COLOR: 111,
  RESET_CURSOR_COLOR: 112,
  SEMANTIC_PROMPT: 133,
  GHOSTTY: 777, // Ghostty 通知协议
  PROGRAM_STATUS: 7501, // 程序状态协议（见 osc7501.ts）
  TAB_STATUS: 21337, // Tab status extension
} as const;

/**
 * 将 OSC 序列解析为动作。
 *
 * @param content - 序列内容（不含 ESC ] 和终止符）。
 * @returns 解析出的动作；未识别的命令产生
 *   未知序列动作。
 */
export function parseOSC(content: string): Action | null {
  const semicolonIdx = content.indexOf(';');
  const command = semicolonIdx >= 0 ? content.slice(0, semicolonIdx) : content;
  const data = semicolonIdx >= 0 ? content.slice(semicolonIdx + 1) : '';

  const commandNum = parseInt(command, 10);

  // 窗口/图标标题
  if (commandNum === OSC.SET_TITLE_AND_ICON) {
    return { type: 'title', action: { type: 'both', title: data } };
  }
  if (commandNum === OSC.SET_ICON) {
    return { type: 'title', action: { type: 'iconName', name: data } };
  }
  if (commandNum === OSC.SET_TITLE) {
    return { type: 'title', action: { type: 'windowTitle', title: data } };
  }

  // 超链接（OSC 8）
  if (commandNum === OSC.HYPERLINK) {
    const parts = data.split(';');
    const paramsStr = parts[0] ?? '';
    const url = parts.slice(1).join(';');

    if (url === '') {
      return { type: 'link', action: { type: 'end' } };
    }

    const params: Record<string, string> = {};
    if (paramsStr) {
      for (const pair of paramsStr.split(':')) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx >= 0) {
          params[pair.slice(0, eqIdx)] = pair.slice(eqIdx + 1);
        }
      }
    }

    return {
      type: 'link',
      action: {
        type: 'start',
        url,
        params: Object.keys(params).length > 0 ? params : undefined,
      },
    };
  }

  // 标签页状态（OSC 21337）
  if (commandNum === OSC.TAB_STATUS) {
    return { type: 'tabStatus', action: parseTabStatus(data) };
  }

  return { type: 'unknown', sequence: `\x1b]${content}` };
}

/**
 * 将 XParseColor 风格的颜色规格解析为 RGB Color。
 * 接受 `#RRGGBB` 和 `rgb:R/G/B`（每个分量 1–4 位十六进制，
 * 缩放到 8 位）。解析失败时返回 null。
 * @param spec - 要解析的颜色规格字符串。
 * @returns 解析出的 RGB 颜色；规格不匹配时为 null。
 */
export function parseOscColor(spec: string): Color | null {
  const hex = spec.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (hex) {
    return {
      type: 'rgb',
      r: parseInt(hex[1]!, 16),
      g: parseInt(hex[2]!, 16),
      b: parseInt(hex[3]!, 16),
    };
  }
  const rgb = spec.match(/^rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})$/i);
  if (rgb) {
    // XParseColor：N 位十六进制数字 → value / (16^N - 1)，缩放到 0-255
    const scale = (s: string) => Math.round((parseInt(s, 16) / (16 ** s.length - 1)) * 255);
    return {
      type: 'rgb',
      r: scale(rgb[1]!),
      g: scale(rgb[2]!),
      b: scale(rgb[3]!),
    };
  }
  return null;
}

/**
 * 解析 OSC 21337 载荷：`key=value;key=value;...`，值内支持 `\;` 和 `\\`
 * 转义。仅写 key 或 `key=` 会清除该字段；未知
 * 键被忽略。
 */
function parseTabStatus(data: string): TabStatusAction {
  const action: TabStatusAction = {};
  for (const [key, value] of splitTabStatusPairs(data)) {
    switch (key) {
      case 'indicator':
        action.indicator = value === '' ? null : parseOscColor(value);
        break;
      case 'status':
        action.status = value === '' ? null : value;
        break;
      case 'status-color':
        action.statusColor = value === '' ? null : parseOscColor(value);
        break;
    }
  }
  return action;
}

/** 拆分 `k=v;k=v`，遵循 `\;` 和 `\\` 转义。产出 [key, unescapedValue]。 */
function* splitTabStatusPairs(data: string): Generator<[string, string]> {
  let key = '';
  let val = '';
  let inVal = false;
  let esc = false;
  for (const c of data) {
    if (esc) {
      if (inVal) val += c;
      else key += c;
      esc = false;
    } else if (c === '\\') {
      esc = true;
    } else if (c === ';') {
      yield [key, val];
      key = '';
      val = '';
      inVal = false;
    } else if (c === '=' && !inVal) {
      inVal = true;
    } else if (inVal) {
      val += c;
    } else {
      key += c;
    }
  }
  if (key || inVal) yield [key, val];
}

// 输出生成器

/**
 * 开始一个超链接（OSC 8）。自动分配从 URL 派生的 id= 参数，
 * 使终端将同一链接的换行行归为一组（规范规定 URI 匹配且 id 非空的单元会被连接；
 * 没有 id 时每个换行行都是独立链接——悬停不一致，提示不完整）。
 * 空 url = 关闭序列（按规范为空参数）。
 * @param url - 链接目标 URL；空字符串发出关闭序列。
 * @param params - 可选的 OSC 8 参数，合并覆盖自动分配的 id。
 * @returns OSC 8 序列。
 */
export function link(url: string, params?: Record<string, string>): string {
  if (!url) return LINK_END;
  // 原始空格在 OSC 8 URI 形式中特别不安全；标题和
  // 通知负载保留它们的，因此这放在这里，而不是 osc() 中。
  // 编码而非删除——`file:///C:/My Project/x` 必须继续指向
  // 经过终端往返时走同一路径。
  const safeUrl = url.replaceAll(' ', '%20');
  const p = { id: osc8Id(safeUrl), ...params };
  const paramStr = Object.entries(p)
    .map(([k, v]) => `${k}=${v.replaceAll(' ', '')}`)
    .join(':');
  return osc(OSC.HYPERLINK, paramStr, safeUrl);
}

function osc8Id(url: string): string {
  let h = 0;
  for (let i = 0; i < url.length; i++) h = ((h << 5) - h + url.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** 结束超链接（OSC 8） */
export const LINK_END = osc(OSC.HYPERLINK, '', '');

// iTerm2 OSC 9 子命令

/** iTerm2 OSC 9 子命令编号 */
export const ITERM2 = {
  NOTIFY: 0,
  BADGE: 2,
  PROGRESS: 4,
} as const;

/** 进度操作码（用于 ITERM2.PROGRESS） */
export const PROGRESS = {
  CLEAR: 0,
  SET: 1,
  ERROR: 2,
  INDETERMINATE: 3,
} as const;

/**
 * 清除 iTerm2 进度条序列（OSC 9;4;0;BEL）
 * 使用 BEL 终止符，因为这是用于清理（而非运行时通知），
 * 且我们希望确保无论终端类型如何都始终发送它。
 */
export const CLEAR_ITERM2_PROGRESS = `${OSC_PREFIX}${OSC.ITERM2};${ITERM2.PROGRESS};${PROGRESS.CLEAR};${BEL}`;

/** 清除全部三个 OSC 21337 标签状态字段。退出时使用。 */
export const CLEAR_TAB_STATUS = osc(OSC.TAB_STATUS, 'indicator=;status=;status-color=');

/** 仅当终端所有者显式请求时才启用实验性标签页状态。 */
export function supportsTabStatus(): boolean {
  return process.env.MOSS_TUI_TAB_STATUS === '1';
}

/**
 * 发出 OSC 21337 标签页状态序列。省略的字段由接收终端
 * 保持不变；`null` 发送空值以清除。
 * 状态文本中的 `;` 和 `\` 按规范转义。
 * @param fields - 要发出的标签页状态字段；省略的字段
 *   由终端保持不变，null 值清除该字段。
 * @returns OSC 21337 序列。
 */
export function tabStatus(fields: TabStatusAction): string {
  const parts: string[] = [];
  const rgb = (c: Color) =>
    c.type === 'rgb'
      ? `#${[c.r, c.g, c.b].map((n) => n.toString(16).padStart(2, '0')).join('')}`
      : '';
  if ('indicator' in fields)
    parts.push(`indicator=${fields.indicator ? rgb(fields.indicator) : ''}`);
  if ('status' in fields)
    parts.push(`status=${fields.status?.replaceAll('\\', '\\\\').replaceAll(';', '\\;') ?? ''}`);
  if ('statusColor' in fields)
    parts.push(`status-color=${fields.statusColor ? rgb(fields.statusColor) : ''}`);
  return osc(OSC.TAB_STATUS, parts.join(';'));
}
