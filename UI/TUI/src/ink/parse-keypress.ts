// UI/TUI/src/ink/parse-keypress.ts
/**
 * 键盘输入解析器 - 将终端输入转换为按键事件
 *
 * 使用 termio 分词器检测转义序列边界，
 * 然后将序列解释为按键。
 */
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';

import { isCSIFinal, isCSIIntermediate, isCSIParam, PASTE_END, PASTE_START } from './termio/csi';
import { createTokenizer, type Tokenizer } from './termio/tokenize';

const META_KEY_CODE_RE = /^(?:\x1b)([a-zA-Z0-9])$/;

const FN_KEY_RE = /^(?:\x1b+)(O|N|\[|\[\[)(?:(\d+)(?:;(\d+))?([~^$])|(?:1;)?(\d+)?([a-zA-Z]))/;

// 完整 CSI 帧，包括我们键盘词表之外的序列。
// 保留它们的身份，以便 InputEvent 的未知代码守卫抑制协议
// 字节，而不是剥离 ESC 并把参数作为文本插入。
const COMPLETE_CSI_RE = /^\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]$/;

// CSI u（kitty 键盘协议）：ESC [ codepoint [; modifier] u
// 示例：ESC[13;2u = Shift+Enter，ESC[27u = Escape（无修饰键）
// Modifier 是可选的——缺省时默认为 1（无修饰键）
const CSI_U_RE = /^\x1b\[(\d+)(?:;(\d+))?u/;

// xterm modifyOtherKeys: ESC [ 27 ; modifier ; keycode ~
// 示例：ESC[27;2;13~ = Shift+Enter。由 Ghostty/tmux/xterm 在
// modifyOtherKeys=2 生效或通过用户按键绑定，通常在 SSH 上，那里
// TERM 嗅探会漏掉 Ghostty，而且我们从不推送 Kitty 键盘模式。
// 注意参数顺序与 CSI u 相反（修饰键在前，键码在后）。
const MODIFY_OTHER_KEYS_RE = /^\x1b\[27;(\d+);(\d+)~/;

// win32-input-mode（ConPTY、DECSET 9001）：CSI Vk;Sc;Uc;Kd;Cs;Rc _
// 每个按键事件一条记录，携带完整 INPUT_RECORD 状态：
//   Vk = 虚拟键码（VK_RETURN=13、VK_ESCAPE=27、VK_UP=38、...）
//   Sc = 扫描码（未使用 —— Vk+Uc 已完全确定按键）
//   Uc = 生成字符的 UTF-16 码元（非打印字符为 0）
//   Kd = keydown(1)/keyup(0)
//   Cs = dwControlKeyState（0x01/0x02 Alt、0x04/0x08 Ctrl、0x10 Shift；
//        另有 NUMLOCK 0x20 / CAPSLOCK 0x80 / ENHANCED 0x100——先掩码再
//        测试修饰键）
//   Rc = 重复次数
// 根据规范 #4999，六个字段都是可选的，并取各自的 KEY_EVENT_RECORD
// 省略或为空时使用默认值（Vk/Sc/Uc/Kd/Cs=0，Rc=1）——一个精简的 'a'
// keydown 合法地就是 `CSI 65;30;97;1_`。这是唯一
// 在 Windows 上保留 Enter 的 Shift/Ctrl 位（issue #147）。启用于
// win32，而非 kitty/modifyOtherKeys。
const WIN32_INPUT_RE = /^\x1b\[([\d;]*)_$/;
const WIN32_INPUT_TAIL_RE = /\[\d*;\d*;\d*;[01](?:;\d*){0,2}_/g;
const WIN32_INPUT_TAILS_RE = /^(?:\[\d*;\d*;\d*;[01](?:;\d*){0,2}_)+$/;
const WIN32_INPUT_PREFIX_RE = /^\x1b\[[\d;]*$/;
const WIN32_INPUT_BODY_PREFIX_RE = /^\x1b\[\d*;\d*;\d*;[01]?(?:;\d*){0,2}$/;
// 一条记录远小于 64 字节（六个 INPUT_RECORD 整数字段）。
// 同时限制内存以及 ESC 之后可保留歧义数字的时间。
const WIN32_INPUT_MAX_LENGTH = 64;
const WIN32_INPUT_GRACE_MS = 1000;

// 分片 SGR 鼠标报告的前缀（`[<btn;col;rowM/m`）。ConPTY 可以
// 将一个报告拆分到多次 stdin 读取；当 App 的 50ms 转义定时器
// 在片段之间触发，这些片段就不再属于同一个缓冲
// 序列，并会作为可见的 `[<0;32;5M` 垃圾泄漏到提示中
// （下方的孤立尾部分支只匹配完整的尾部）。一个
// 匹配此正则的前缀（且不是普通的 `[` 键入文本——见保持逻辑）
// 是鼠标协议形态的，可以安全地保持 50ms 宽限窗口。
const SGR_MOUSE_PREFIX_RE = /^\[<\d+(?:;\d*){0,2}$/;
// 完整 SGR 尾部，与孤儿分支期望的完全一致。
const SGR_MOUSE_TAIL_RE = /^\[<\d+;\d+;\d+[Mm]$/;
// 前缀变体（无 $ 锚点）：在开头匹配完整的 SGR 报告
// 较长字符串的一部分，用于流式消费“report + suffix”token
// （例如 `;34Mabc`——终端把尾部与下一次按键批量在一起
// 合并为一次读取）。上面以 $ 锚定的 SGR_MOUSE_TAIL_RE 保留用于
// “token 恰好是一个报告”路径。
const SGR_MOUSE_TAIL_PREFIX_RE = /^\[<\d+;\d+;\d+[Mm]/;
// SGR 报告体的真前缀（`[<btn;col;row`），包括
// 有歧义的 2/3 字节头部 `[` 和 `[<`。镜像 SGR_MOUSE_RE 的文法
// （三个数字参数，不含最终字节），并且必须与
// SGR_MOUSE_RE / parseMouseEvent()——此
// 家族。只有下方受来源门控的头部保持会使用它；原有的
// 保持 `[<`+数字 时保留 SGR_MOUSE_PREFIX_RE。
const SGR_MOUSE_HEAD_PREFIX_RE = /^\[(?:<(?:\d+(?:;\d*){0,2})?)?$/;

// ADR-0007 D4：有歧义的 `[`/`ESC[` 头部可在一次刷新后这么久被认领
// 已解析到 REAL 鼠标报告（kind:'mouse'）——即用户确实
// 正在使用鼠标的 P2 证据。5s 是初始值；设备上校准
// 可能会重新调整它（仍受下方首次捕获保持截止时间限制）。
const MOUSE_REPORT_ACTIVITY_MS = 5000;
// ADR-0007 D5：受门控的头部保持遵循该族的 64 字节上限。
const MOUSE_HEAD_HOLD_MAX_LENGTH = 64;

// 被保持的 SGR 鼠标前缀在等待其后续部分多久之后
// 被丢弃。保持哨兵会重新启动 App 的 50ms 刷新计时器，因此该保持
// 在每次解析调用时都面临丢弃决定——生命周期是
// 从首次捕获算起，而非"在这次调用中存活"，否则被两次拆分的按压
// 静默刷新（>~100ms 的 SSH 抖动 / 渲染停滞）会被销毁，其
// 尾部会作为文本泄漏到提示中（现场复现：`18;34M` 被键入
// 本身）。1s 可覆盖 WAN 抖动和重度渲染停滞。数字/分号
// 在该窗口期间键入的内容与报告片段无法区分；
// 截止时间限制了这种歧义。它在每次调用时都运行，因此连续
// 输入无法使其饿死成事实上的永久保持。
const MOUSE_TAIL_HOLD_GRACE_MS = 1000;
// 未完成的终端回复前缀可为其……保留多久
// 延续，以及它可累积多少字节。与下方的
// 上方的 win32 记录保持：从首次捕获起计时（后续刷新不得
// 续期它），每次解析调用都检查截止时间，而超限或
// 过期的保持由 tokenizer.reset() 释放——协议字节被丢弃
// 而不是泄漏到提示中。
const TERMINAL_RESPONSE_TAIL_GRACE_MS = 1000;
const TERMINAL_RESPONSE_MAX_LENGTH = 64;

// dwControlKeyState 修饰位（其他——NUMLOCK_ON 0x20、CAPSLOCK_ON
// 0x80、ENHANCED_KEY 0x100——是状态指示符，而非按下的修饰键）
const WIN32_CS_ALT = 0x01 | 0x02;
const WIN32_CS_CTRL = 0x04 | 0x08;
const WIN32_CS_SHIFT = 0x10;

// 不产生自身输入事件的虚拟键码：裸
// 修饰键。它们的按下状态随下一个真实键的 Cs 字段携带，
// 因此它们的 keydown 和 keyup 记录都会被丢弃。
const WIN32_VK_MODIFIER = new Set([16, 17, 18]); // VK_SHIFT, VK_CONTROL, VK_MENU

// VK_PACKET：记录的负载就是 Uc 中的字符（SendInput /
// keybd_event Unicode 注入；Windows Terminal 以这种方式重新编码粘贴
// 在 win32-input-mode 下）。因此它采用相同的“字符随 Uc 携带”
// 与 conhost 的 Vk=0 合成记录同一通道——没有它，粘贴的换行
// 拼成 VK_PACKET 的 CR/LF 被整体吞掉，而重新组装的粘贴
// 在每个行边界丢失一个换行（#1251 UAT：10 行 / 760 字符的 Ctrl+V
// 折叠为 `1 line・751 chars` 且从未提交）。
const WIN32_VK_PACKET = 231;

// 虚拟键码 → 非打印键的键名。名称与
// 下面的 keyName 词汇表，以便 input-event 的 nonAlphanumericKeys 过滤器
// 会从文本输入中清除其原始序列。可打印键不在此处——
// 它们通过 Uc 映射（Ctrl+字母则用 Vk，其 Uc 是控制码）。
const WIN32_VK_NAMES: Record<number, string> = {
  8: 'backspace', // VK_BACK
  9: 'tab', // VK_TAB
  13: 'return', // VK_RETURN
  27: 'escape', // VK_ESCAPE
  32: 'space', // VK_SPACE
  33: 'pageup', // VK_PRIOR
  34: 'pagedown', // VK_NEXT
  35: 'end', // VK_END
  36: 'home', // VK_HOME
  37: 'left', // VK_LEFT
  38: 'up', // VK_UP
  39: 'right', // VK_RIGHT
  40: 'down', // VK_DOWN
  45: 'insert', // VK_INSERT
  46: 'delete', // VK_DELETE
};
// VK_F1 (112) .. VK_F12 (123)
for (let i = 0; i < 12; i++) WIN32_VK_NAMES[112 + i] = `f${i + 1}`;

// OEM 标点虚拟键码 → 基础字符，用于恢复
// Ctrl+<标点> 组合（Ctrl+] 等），其 Uc 会折叠为控制
// 代码。美式布局的值；其他布局不同，但这些组合是
// 足够罕见，尽力而为的基础按键胜过吞掉事件。
const WIN32_VK_OEM_CHARS: Record<number, string> = {
  186: ';', // VK_OEM_1
  187: '=', // VK_OEM_PLUS
  188: ',', // VK_OEM_COMMA
  189: '-', // VK_OEM_MINUS
  190: '.', // VK_OEM_PERIOD
  191: '/', // VK_OEM_2
  192: '`', // VK_OEM_3
  219: '[', // VK_OEM_4
  220: '\\', // VK_OEM_5
  221: ']', // VK_OEM_6
  222: "'", // VK_OEM_7
  226: '\\', // VK_OEM_102
};

// -- 终端响应模式（来自终端自身的入站序列） --
// DECRPM：CSI ? Ps ; Pm $ y  — 对 DECRQM（请求模式）的响应
const DECRPM_RE = /^\x1b\[\?(\d+);(\d+)\$y$/;
// DA1：CSI ? Ps ; ... c  — 主要设备属性响应
const DA1_RE = /^\x1b\[\?([\d;]*)c$/;
// DA2：CSI > Ps ; ... c  — 次要设备属性响应
const DA2_RE = /^\x1b\[>([\d;]*)c$/;
// Kitty 键盘标志：CSI ? flags u  —— 对 CSI ? u 查询的响应
// （私有 ? 标记用于与 CSI u 按键事件区分）
const KITTY_FLAGS_RE = /^\x1b\[\?(\d+)u$/;
// Kitty 图形 APC 响应：ESC_G key=value,...;OK|error ESC\
const KITTY_GRAPHICS_RE = /^\x1b_G([^;]*);([^\x1b]*)\x1b\\$/;
// DECXCPR 光标位置：CSI ? row ; col [ ; page ] R
// ? 标记用于与带修饰的 F3 键区分（Shift+F3 = CSI 1;2 R，
// Ctrl+F3 = CSI 1;5 R 等）——纯 CSI row;col R 确实有歧义。
const CURSOR_POSITION_RE = /^\x1b\[\?(\d+);(\d+)(?:;(\d+))?R$/;
// XTWINOPS 像素尺寸回复：CSI 6;height;width t（单元格）和
// CSI 4;height;width t（文本区域）。
const TERMINAL_PIXEL_SIZE_RE = /^\x1b\[([46]);(\d+);(\d+)t$/;
// OSC 响应：OSC code ; data (BEL|ST)
const OSC_RESPONSE_RE = /^\x1b\](\d+);(.*?)(?:\x07|\x1b\\)$/s;
// XTVERSION：DCS > | name ST  —— 终端名称/版本字符串（对 CSI > 0 q 的回答）。
// xterm.js 回复“xterm.js(X.Y.Z)”；Ghostty、kitty、iTerm2 等回复
// 它们各自的名称。与 TERM_PROGRAM 不同，这能穿透 SSH，因为查询/回复
// 通过 pty 传递，而非环境变量。
const XTVERSION_RE = /^\x1bP>\|(.*?)(?:\x07|\x1b\\)$/s;
// SGR 鼠标事件：CSI < button ; col ; row M（按下）或 m（释放）
// 按钮码：64=滚轮上、65=滚轮下（0x40 | wheel-bit）。
// 按钮 32=左键拖动（0x20 | 移动位）。普通 0/1/2 = 左/中/右键单击。
const SGR_MOUSE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/;

/**
 * 绝不可存活进入粘贴载荷的终端控制序列。
 *
 * 桌面文件拖放以终端字节而非文本到达 TUI：Windows Terminal / OpenConsole
 * 把拖入的路径作为 OSC 8 超链接交付（`ESC ] 8 ; <params> ; file:///… ST`），
 * 而 `DECSET 9001`（win32-input-mode）宿主还会把该载荷分解为逐字符的按键
 * 记录（见下方分解粘贴匹配器）。超链接本身在此卫生处理运行之前会被恢复
 * 为其本地路径（见 `createPasteKey` 和下方 OSC 8 块）；这里剥离的是粘贴
 * 载荷可能携带的其余协议形态。
 *
 * 范围（DESIGN D3，经测量收窄）：仅完整的 OSC 序列。CSI 序列、裸 ESC 字节
 * 和 C0 控制字节被刻意保留——括号粘贴的载荷是用户数据。PR #1142 钉住
 * 协议形状的字面文本（`ESC[1;2;3;1A`）逐字节存活
 * （`scripts/verify-win32-input.tsx`），而整个 C0 频段属于编辑器：每个单行
 * 粘贴入口都会把 C0/C1 展平为空格（`flattenPasteInline`），因此在此丢弃
 * C0 字节并不会净化任何东西——它删除了编辑器应得的那个空格
 * （`scripts/verify-question-paste.tsx` 1a/1c 钉住该展平，包括 TAB/CR/LF 和
 * DEL）。宽剥离（CSI + 残留 ESC）被证明与 #1142 契约互斥。
 */
// 有意为之：粘贴载荷携带终端序列
const OSC_IN_PASTE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/gu;
/**
 * 剥离一次粘贴载荷可携带的协议帧——确切范围见 {@link OSC_IN_PASTE}。
 *
 * 这是粘贴咽喉点的最后一步，且特意是唯一一步：此处不删除任何 C0/C1 字节，
 * 因为删除是有损的而输入框不是（它将那些字节展平为空格）。曾在此短暂添加
 * 惰性 C0 剥离的注册正是 `scripts/verify-question-paste.tsx` 1a/1c 捕获的
 * CI 回归；`verify-paste-drop` 重新固定了该契约中幸存的一侧。
 */
function cleanPastePayload(content: string): string {
  return content.replace(OSC_IN_PASTE, '');
}

/**
 * 粘贴载荷中以文本形式出现的记录语法：`CSI Vk;Sc;Uc;Kd;Cs;Rc _`
 * 带可选的前导 ESC，因此一次最左匹配扫描即可覆盖两种写法——
 * 完整的记录由 {@link WIN32_INPUT_RE} 在 token 层解码，
 * 以及被消费的 ESC 留下的无 ESC 尾部（ADR-0002）。最左匹配
 * 意味着完整记录总是被整体取走，绝不会从中间切开。
 *
 * 形态来源：保持字段形态与 {@link WIN32_INPUT_RE} 以及
 * `components/PromptInput.tsx` 中的 `WIN32_RECORD_RESIDUE` /
 * `WIN32_RECORD_RESIDUE_TAIL` 同步，后者为入口侧的残留规则
 * 镜像了此语法。
 */
const WIN32_RECORD_TEXT_RE = /\u001b?\[(\d*);(\d*);(\d*);(\d*);(\d*);(\d*)_/gu;
/**
 * 解码所需的载荷内帧证据：至少一条完整的
 * 含 ESC 记录（ADR-0008）。没有它时载荷自身的字符
 * 就可能拼出该形状，因此不得改写任何内容。
 */
const WIN32_RECORD_FRAME_RE = /\u001b\[\d*(?:;\d*){5}_/u;

/**
 * 单条记录的 `Uc` 所携带的字符；不携带任何字符时为 undefined。
 * 与 token 级转换器将记录转换成的结果，以及 {@link win32RecordChar} 随后
 * 交给粘贴缓冲区的内容一致：ESC/TAB/space/DEL 在那里是命名按键，
 * 0x20 以上且不在 C0/C1/DEL 区间内的都是文本，其余（0、其他控制码）
 * 没有字符含义并被吞掉。`Uc` 是一个 UTF-16 码元，因此补充字符会以高半区
 * 后接低半区的形式流式到达。
 *
 * 每个代理项半区自身都是文本（T-FIX-06）。一个字符的两个半区相邻到达并拼接
 * ——UTF-16 拼接*就是*配对规则——而搭档从未到达的半区会保持可见，而不是
 * 被消费却毫无返回（L-012：`probe/review/minimal-counterexamples.txt`
 * R10 测得 `a` + 一个高半区对 + `b` 为
 * `ab`，两条记录都被吃掉且零返回）。这里刻意不设跨记录携带半区的暂存槽：
 * 先前的 `pending` 状态让一个无关记录的低半区与更早的孤立半区配对，打印出
 * 源中从未包含的字符（`edge-frames.txt` D2：对从未包含 U+1F600 的流输出
 * `aX😀b`）。没有状态，任意两个输入都无法被拼接——无论跨记录还是跨载荷文本。
 */
function decodedRecordChar(uc: number): string | undefined {
  // 任一半都按其本身的码元交回；仅相邻（绝不
  // 暂存的一半）决定其中两个是否组成一个补充字符。
  if (uc >= 0xd800 && uc <= 0xdfff) return String.fromCharCode(uc);
  if (uc === 27) return '\x1b';
  if (uc === 9) return '\t';
  if (uc === 8 || uc === 0x7f) return '\x7f';
  if (uc === 0x20) return ' ';
  if (uc > 0x20 && !(uc >= 0x7f && uc <= 0x9f)) return String.fromCharCode(uc);
  return undefined;
}

/**
 * 匹配记录的一个数值字段（`Vk;Sc;Uc;Kd;Cs;Rc`）。缺失的
 * 分组和空字段都读作 0，与 token 级
 * 转换器自己的字段读取器完全一致。
 */
function recordField(match: RegExpMatchArray, index: number): number {
  const raw = match[index + 1];
  return raw === undefined || raw === '' ? 0 : Number(raw);
}

/**
 * 当记录向折叠逻辑提供字符或换行时为 true——在 LITERAL 泳道消耗
 * 转换对的 DOWN 半部分之前询问（T-FIX-05）。
 * keyup、裸修饰键转换以及没有字符含义的 `Uc` 不携带
 * 任何内容，而 L-012 禁止在无法归还字节的泳道上消耗字节：
 * 这样的转换对保留自己的字节，并继续受入口的
 * 残留契约约束，与之前完全一样。
 */
function recordCarriesText(match: RegExpMatchArray): boolean {
  const vk = recordField(match, 0);
  const uc = recordField(match, 2);
  if (recordField(match, 3) !== 1) return false;
  if (WIN32_VK_MODIFIER.has(vk)) return false;
  if (uc === 13 || uc === 10) return true;
  return decodedRecordChar(uc) !== undefined;
}

/**
 * 将一个匹配的记录折叠进解码结果。其 `Uc` 要么是换行半部分——
 * CR 和 LF 都会经过 {@link foldNewline}——要么是一个字符
 * （{@link decodedRecordChar}）；两者都不携带的记录会让折叠结果
 * 保持不变，这正是匹配器自身对 keyup、
 * 裸修饰键转换以及没有字符含义的 Uc 的处理方式（ADR-0002，
 * “不可解码 → 无内容”）。
 */
function appendDecodedRecord(fold: NewlineFold, match: RegExpMatchArray): NewlineFold {
  const vk = recordField(match, 0);
  const uc = recordField(match, 2);
  const keydown = recordField(match, 3) === 1;
  // Alt+小键盘合成搭载在单个 keyup 上，其 Uc 携带组合后的
  // 字符（与 token 级转换器相同的例外）；其他每个
  // keyup 和每次裸修饰键切换都不携带新字符，并且
  // 被丢弃，像匹配器一样不动折叠标志。
  const altNumpadRelease = !keydown && vk === 18 && uc !== 0;
  if (!keydown && !altNumpadRelease) return fold;
  if (keydown && WIN32_VK_MODIFIER.has(vk)) return fold;
  if (uc === 13 || uc === 10) return foldNewline(fold, uc);
  const ch = decodedRecordChar(uc);
  if (ch === undefined) return fold;
  return { text: `${fold.text}${ch}`, lastWasCarriageReturn: false };
}

/**
 * 将粘贴载荷可能携带的记录文本解码回这些记录所编码的字符（DESIGN D7
 * 方向 ③）。
 *
 * 泄漏的记录流不是载荷的损坏副本——它就是载荷本身，只是用记录拼写出来。
 * 删除它在构造上就是有损的（实测：即使无剥离的入口也会丢失换行和行首字符），
 * 因此重写每条记录自身的字段是让“芯片行 == 载荷行”成立的唯一办法。“不可
 * 解码 → 剥离”留给完全不携带字符的记录（ADR-0002）。
 *
 * 证据门禁（ADR-0008）——在触碰任何一个字节之前两者都必须成立：调用方知道
 * 载荷是由分解 win32 粘贴匹配器组装的（每个字节都以按键记录到达，因此记录流
 * 就是载荷自身的来源），且载荷本身携带一条完整的带 ESC 记录作为帧证据。其他
 * 一切保持其字面字节。
 *
 * 换行从两条通道到达 {@link foldNewline}——记录自身的 Uc，以及记录之间载荷
 * 文本内的 LF 字节（T08 的 X1：一个换行的两半可能各以其中一种到达）——因此
 * 规则保持唯一。镜像泄漏（T08 的 X1d）还需要一个输入，因为载荷文本无法显示
 * 它：`carriageReturnBreaks` 指明哪些换行是 CR 半，因为匹配器中的
 * Return/CR 记录产生了它们。
 */
function decodeWin32RecordText(
  payload: string,
  carriageReturnBreaks: readonly number[] = [],
): string {
  if (!WIN32_RECORD_FRAME_RE.test(payload)) return payload;
  // 汇编器的偏移按负载顺序排列，而此扫描只移动
  // 向前，因此一个单调光标即可读取全部。
  let breakCursor = 0;
  /** 运行区间 `[from, to)` 内 CR 半换行的偏移量，或 -1。 */
  const carriageReturnIn = (from: number, to: number): number => {
    while (breakCursor < carriageReturnBreaks.length && carriageReturnBreaks[breakCursor]! < from) {
      breakCursor++;
    }
    const at = carriageReturnBreaks[breakCursor];
    return at !== undefined && at < to ? at - from : -1;
  };
  let cursor = 0;
  let fold: NewlineFold = { text: '', lastWasCarriageReturn: false };
  for (const match of payload.matchAll(WIN32_RECORD_TEXT_RE)) {
    const start = match.index;
    if (start > cursor) {
      // 两条记录之间的字节是负载文本，但其中的 LF
      // 换行的 LF 半部分：它经过单一规则
      // （{@link appendPayloadText} → {@link foldNewline}），而不是被
      // 打印在 CR 记录已发出的换行旁边——而当
      // 汇编器表明此换行就是 CR 的那一半时，该规则也会学到这一点。
      fold = appendPayloadText(fold, payload.slice(cursor, start), carriageReturnIn(cursor, start));
    }
    cursor = start + match[0].length;
    fold = appendDecodedRecord(fold, match);
  }
  // 最后一条记录之后的尾部与任意两条记录之间的内容一样，是负载文本
  // 记录，并且它出于相同原因到达同一规则。
  return appendPayloadText(fold, payload.slice(cursor), carriageReturnIn(cursor, payload.length))
    .text;
}

/**
 * 解码字面粘贴（LITERAL paste）携带的记录（T-FIX-05）——即 VT 括号粘贴
 * 通道：它的载荷以字节而非记录形式到达，因此背后没有汇编器。证据必须来自
 * 载荷本身，而用户抓包说明了哪种形态符合条件：Windows Terminal + PowerShell
 * 在括号粘贴标记内投递 `Ctrl+V` 载荷，每个换行都拼成终端自身的按下+抬起
 * 记录对——紧邻的下一条记录，和其按下半一样带 ESC，相同的 `Vk;Sc;Uc;Cs`，
 * `Kd` 从 1 → 0，即 `CSI 13;28;13;1;0;1_` 后跟 `CSI 13;28;13;0;0;1_`
 * （`Uc=13`）。这对记录就是终端拼写一个粘贴字符的方式（conhost
 * `Clipboard::TextToKeyEvents`），而入口残留剥离会删除每一条带 ESC 的记录
 * ——整对一起删——所以没有这段解码，换行就被丢弃（抓包中为
 * `1 line・751 chars`；有解码时为 `10 lines・760 chars`）。
 *
 * 这对记录既是重写的单元，也是其证据的单元，这让解码严格窄于它所替代的
 * 删除：
 *
 * - 门禁就是这对记录本身——近似命中（NEAR-MISS）的一对仍算一对
 *   （{@link recordTransition}：相同 `Uc`，一次按下 + 一次抬起，到达顺序
 *   不限，两次拼写之间允许出现载荷文本）。孤立记录形态是载荷自身的文本
 *   （ADR-0008 D1），不会被重写；无 ESC 的形态也不会，即便旁边就有一对
 *   可解码记录（用户粘贴记录片段时投递的正是这种形态）；
 * - 按下半没有向折叠交付任何字符的记录对（`Uc=0`，纯修饰键转换）也不会
 *   被消费（{@link recordCarriesText}，L-012）；
 * - 抬起半本身不携带字符，因此消费它不丢失任何东西——这对记录拼写出的
 *   唯一字符是按下半的 `Uc`——且换行经过唯一的新行规则（{@link foldNewline}），
 *   所以解码出的换行与相邻的真实换行仍会折叠为一行。
 *
 * 解码不做的事是拯救它拒绝重写的字节：每条完整的带 ESC 记录都会被入口的
 * 残留契约删除（ADR-0002 决策 1 / ADR-0008 决策 2，`sanitizePastedText`），
 * 因此孤立记录的字节仅在此处存活，别处都不会。本函数早先的表述声称孤立
 * 记录“保留每个字节”，仿佛端到端成立；实际从未成立——入口会删除它，而
 * 这种职责划分正是 `verify-paste-integrity.tsx` (m) 所钉住的已声明残留。
 * 反方向放宽门禁是安全的：解码消费的每条记录反正都会被整体删除，因此
 * 近似命中现在会产出它所拼写的字符，而不是什么都没有（T-FIX-06，F-2）。
 */
function decodeLiteralRecordText(payload: string): string {
  // 没有含 ESC 的记录就无法重写任何内容，而带有
  // 其中不含 `ESC[` 就无法构成一对：普通粘贴会跳过扫描，
  // 与此解码存在之前完全相同。
  if (!payload.includes('\u001b[')) return payload;
  const records = [...payload.matchAll(WIN32_RECORD_TEXT_RE)];
  let cursor = 0;
  let fold: NewlineFold = { text: '', lastWasCarriageReturn: false };
  for (let i = 0; i < records.length; i++) {
    const first = records[i]!;
    const second = records[i + 1];
    if (second === undefined) continue;
    // 未消费——要么门控没有发现转换，要么该配对的按下
    // 一半没有可交回的内容：保持光标原位会复制
    // 字节经由下方的载荷文本段原样通过。这是针对
    // 无 ESC 形状、单条记录，以及 `Uc=0` / 裸修饰键对（L-012
    // 禁止在无法归还字节的通道上消费字节）。
    const transition = recordTransition(first, second);
    if (transition === null) continue;
    if (!recordCarriesText(transition)) continue;
    const start = first.index ?? 0;
    if (start > cursor) fold = appendPayloadText(fold, payload.slice(cursor, start));
    cursor = (second.index ?? 0) + second[0].length;
    // 到达顺序决定该对中唯一字符落在哪里：按下的一半
    // 在其位于配对中的位置交出它，而两者之间的连续段
    // 两半之间是保持其位置的负载文本。（一次 release
    // 第一个是反转拼写；字符仍会以其……到达
    // 按下，且两种记录拼写之间没有其他内容。）
    const gap = payload.slice(start + first[0].length, second.index);
    if (first === transition) {
      fold = appendDecodedRecord(fold, transition);
      if (gap !== '') fold = appendPayloadText(fold, gap);
    } else {
      if (gap !== '') fold = appendPayloadText(fold, gap);
      fold = appendDecodedRecord(fold, transition);
    }
    // 该配对已被整体消费：它的另一半不是候选
    // 下一轮也不会，因此循环会越过它。
    i++;
  }
  return appendPayloadText(fold, payload.slice(cursor)).text;
}

/**
 * 两条相邻记录拼出的按键转换的按下半，若它们不能构成一个字符的按下+抬起
 * 对则返回 null。这对记录是证据单元（ADR-0008 D1），而 T-FIX-06 放宽了
 * 何谓一对：两条带 ESC 的记录，具有相同的 `Uc`——那个本身就是字符的
 * 字段——一次按下和一次抬起，到达顺序任意，两次拼写之间允许出现载荷文本
 * （抬起半是下一条记录，而非下一个字节；两条记录之间的文本不是第三条
 * 记录）。
 *
 * `Vk`/`Sc`/`Cs` 刻意不属于身份的一部分。它们描述终端把该转换归因于哪个
 * 物理键，而合成的抬起允许拼写不同——conhost 发出的 keyup 带
 * `Vk=0`/`Sc=0`，且修饰键在 keyup 之前释放时 `Cs` 会变化。要求它们匹配
 * 会把每次这样的近似命中变成静默删除：该对未通过此门禁，落入载荷文本
 * 运行，入口的残留剥离删除两条记录——连同按下半编码的换行一起删掉
 * （`probe/review/minimal-counterexamples.txt` R1/R2/R3/R3b/R3c，每个都由
 * `verify-paste-integrity.tsx` (m) 中的断言钉住）。
 *
 * 只返回按下半：它是交付字符的那一半，而它是否先到决定了该字符在到达
 * 顺序中落在何处（`verify-paste-integrity.tsx` m2）。
 */
function recordTransition(a: RegExpMatchArray, b: RegExpMatchArray): RegExpMatchArray | null {
  // 两半都必须保留其 ESC：无 ESC 的拼写没有其自身的帧
  // 自有（ADR-0008 D1）并保持字面量。
  if (!a[0].startsWith('\u001b') || !b[0].startsWith('\u001b')) return null;
  const aIsDown = recordField(a, 3) === 1;
  const bIsDown = recordField(b, 3) === 1;
  // 恰好一次 press 和一次 release：两次 press 或两次 release 不构成
  // 转换，无论它们还有什么共同点。
  if (aIsDown === bIsDown) return null;
  const down = aIsDown ? a : b;
  const up = aIsDown ? b : a;
  return recordField(down, 2) === recordField(up, 2) ? down : null;
}

/**
 * 构造所有粘贴路径统一发出的那一个粘贴按键。
 *
 * @param content - 该路径的负载字节。
 * @param assembledFromKeyRecords - 仅当负载由分解式
 *   win32 粘贴匹配器从逐键记录拼装而成时为 true。这一来源是记录解码
 *   可依赖的两种证据之一（{@link decodeWin32RecordText}）；
 *   其他所有调用方（VT 括号粘贴、恢复的拖放路径、VT flush）传入的是
 *   字面字节，{@link decodeLiteralRecordText} 仅在负载自身具有
 *   成对转换证据时才改写它们。
 * @param carriageReturnBreaks - 该匹配器用 Return/CR 记录开启、但尚未用
 *   LF 记录闭合的换行（{@link Win32PasteState.carriageReturnBreaks}），
 *   以便解码器将泄漏的 LF 记录折叠进已代表其 CR 那一半的换行中。
 *   仅在配合 `assembledFromKeyRecords` 时有意义。
 */
function createPasteKey(
  content: string,
  assembledFromKeyRecords = false,
  carriageReturnBreaks: readonly number[] = [],
): ParsedKey {
  // 顺序是一种契约（D6/D1）：完整的 OSC 8 丢弃帧会被 RESTORED 为
  // 其本地路径，位于负载净化之前——净化会剥离正是该 OSC
  // 编码丢弃的帧。每条粘贴路径都经过这同一个
  // 关键汇聚点（VT 括号粘贴、分解式 win32 粘贴以及两个
  // 刷新路径），因此调用方无需记住该顺序。记录解码
  // （ADR-0008）位于恢复与清理之间：解码泄漏的
  // 先流，然后让卫生处理看到用户实际
  // 已粘贴。
  const dropPath = osc8DropPath(content);
  const text =
    dropPath === null
      ? cleanPastePayload(
          assembledFromKeyRecords
            ? decodeWin32RecordText(content, carriageReturnBreaks)
            : decodeLiteralRecordText(content),
        )
      : pastePayloadForPath(dropPath);
  return {
    kind: 'key',
    name: '',
    fn: false,
    ctrl: false,
    meta: false,
    shift: false,
    option: false,
    super: false,
    sequence: text,
    raw: text,
    isPasted: true,
  };
}

// -- OSC 8 丢弃帧 -------------------------------------------------------
//
// Windows 将拖放的文件作为 OSC 8 超链接传递：
//
//   ESC ] 8 ; <params> ; <URI> ( BEL | ST )
//
// `params` 是超链接属性列表（`id=16:42`，或为该形式时为空
// 本 TUI 自身发出的）而 URI 是第二个 `;` 之后的一切——一个
// URI 可以合法包含 `;`，参数则不行。
//
// 帧按固定决策顺序（D6）被认领，由
// `claimProtocolSequence`，并且——当帧集合已被重新组装
// 合并为一个粘贴体（win32 分解粘贴 / VT 括号粘贴）——
// `createPasteKey`，在载荷清理运行之前。

/** OSC 8 引导符：`ESC ] 8 ;`。 */
const OSC8_FRAME_PREFIX = '\x1b]8;';
/**
 * 记录累积器将持有的最长 OSC 8 帧。拖放 URI 是本地
 * 路径加百分号编码，而输入框自身的粘贴路径上限为 4096
 * 字符（`MAX_PASTED_PATH_CHARS`），因此超过此长度的内容不可能成为
 * 可用路径，也绝不能无限延长持有。
 */
const OSC8_FRAME_MAX_LENGTH = 4096;

type Osc8Frame = {
  /** 帧 URI——超链接 CLOSE 帧为 ''（`ESC ] 8 ; ; …`）。 */
  uri: string;
  /** 刚过帧的偏移，存在终止符时包含它。 */
  end: number;
};

/**
 * 在 `offset` 处读取一个 OSC 8 帧。若该处字节不是 OSC 8 帧，
 * 或 URI 之后紧跟的不是帧终止符（BEL 0x07 / ST `ESC \`）
 * 或下一帧的开始，则返回 null。
 *
 * “下一帧”形态很重要，因为 win32 记录转换器会直接丢弃
 * BEL（合成的 Uc=7 记录不携带按键含义），因此分解的拖放
 * 可能在载荷重组之前丢失其 BEL 终止符。既无终止符
 * 也无后继的孤立帧保持未认领：截断流的尾部
 * 绝不能当作路径读取。
 */
function readOsc8Frame(payload: string, offset: number): Osc8Frame | null {
  if (!payload.startsWith(OSC8_FRAME_PREFIX, offset)) return null;
  const paramsEnd = payload.indexOf(';', offset + OSC8_FRAME_PREFIX.length);
  if (paramsEnd === -1) return null;
  const uriStart = paramsEnd + 1;
  let uriEnd = uriStart;
  while (uriEnd < payload.length && payload[uriEnd] !== '\u0007' && payload[uriEnd] !== '\x1b') {
    uriEnd++;
  }
  const uri = payload.slice(uriStart, uriEnd);
  if (payload[uriEnd] === '\u0007') return { uri, end: uriEnd + 1 };
  if (payload.startsWith('\x1b\\', uriEnd)) return { uri, end: uriEnd + 2 };
  if (payload.startsWith(OSC8_FRAME_PREFIX, uriEnd)) return { uri, end: uriEnd };
  return null;
}

/**
 * 载荷恢复出的本地路径；当载荷*不是*纯 OSC 8 帧集或其 URI 不是可解码的
 * *本地* file URL 时返回 null。以一个完整序列（决策链）或
 * 整个重组后的粘贴主体（汇聚点）调用。
 *
 * 失败关闭规则（DESIGN D4 / AC-4）：
 * - 仅恢复 `file://` URI——其他协议落到
 *   普通响应/散文处理；
 * - 携带空白的 URI 是多个 token 而非一个路径，会被拒绝
 *   （与 `parsePastedImagePath` 相同的保守契约）；
 * - 多个不同 URI 是多文件拖放，v1 不覆盖：
 *   失败关闭，而不是静默只保留第一个文件；
 * - 远程权威（`file://server/share/…`）或解码失败
 *   绝不被静默重新解释为本地路径；
 * - 带有任何尾部非 OSC-8 字节的载荷*不是*拖放，留给
 *   卫生处理路径，因此仅引用链接的散文保留其文本。
 */
function osc8DropPath(payload: string): string | null {
  let offset = 0;
  let uri: string | undefined;
  while (offset < payload.length) {
    const frame = readOsc8Frame(payload, offset);
    if (frame === null || frame.end <= offset) return null;
    if (frame.uri !== '') {
      if (uri !== undefined && uri !== frame.uri) return null;
      uri = frame.uri;
    }
    offset = frame.end;
  }
  if (uri === undefined || /\s/u.test(uri)) return null;
  return localPathOfFileUri(uri);
}

/**
 * `file://` URI → 本地路径（百分号转义由 `fileURLToPath` 解码），
 * URI 不是本地文件 URL 或解码失败时为 null。
 */
function localPathOfFileUri(uri: string): string | null {
  if (!/^file:\/\//iu.test(uri)) return null;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  // 非空 authority 是远程共享（UNC）：拒绝它而不是
  // 让 `fileURLToPath` 在……的宿主上将其重新解释为本地路径
  // 忽略 authority。`localhost` 即本机。
  if (url.host !== '' && url.host !== 'localhost') return null;
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

/**
 * 恢复拖放路径时使用的粘贴载荷。`parsePastedImagePath` 接受
 * 恰好一个不含空白的 token，或整体加引号的整个载荷——而一次拖放
 * 就是单个无歧义的文件，因此含空白的路径以
 * 输入框已有文档说明的加引号单 token 形式传入
 * （`@"my dir/a.ts"` 是同一形态的提及写法）。任何引号都无法
 * 表示的路径（字面量 `"`）保持裸形式：输入框随后原样
 * 插入它，这是对歧义 token 既有的 fail-closed 行为。
 * Windows 路径不能包含 `"`，因此在此平台上加引号
 * 形式恰好就是解码后的路径。
 */
function pastePayloadForPath(path: string): string {
  if (!/[\s"]/u.test(path)) return path;
  return path.includes('"') ? path : `"${path}"`;
}

/**
 * 从终端收到的响应序列（不是按键）。
 * 作为对 DECRQM、DA1、OSC 11 等查询的回答而发出。
 */
export type TerminalResponse =
  /** DECRPM：对 DECRQM（请求 DEC 私有模式状态）的应答 */
  | { type: 'decrpm'; mode: number; status: number }
  /** DA1：主设备属性（用作通用哨兵） */
  | { type: 'da1'; params: number[] }
  /** DA2：次要设备属性（终端版本信息） */
  | { type: 'da2'; params: number[] }
  /** Kitty 键盘协议：当前标志位（对 CSI ? u 的应答） */
  | { type: 'kittyKeyboard'; flags: number }
  /** 对 a=q 能力查询的 Kitty 图形协议响应。 */
  | { type: 'kittyGraphics'; imageId: number; status: string }
  /** DSR：光标位置报告（对 CSI 6 n 的回答） */
  | { type: 'cursorPosition'; row: number; col: number; page?: number }
  /** XTWINOPS：单个单元格或终端文本区域的物理像素。 */
  | {
      type: 'terminalPixelSize';
      scope: 'cell' | 'window';
      height: number;
      width: number;
    }
  /** OSC 响应：通用操作系统命令回复（例如 OSC 11 背景色） */
  | { type: 'osc'; code: number; data: string }
  /** XTVERSION：终端名称/版本字符串（对 CSI > 0 q 的回答）。
   *  示例值："xterm.js(5.5.0)"、"ghostty 1.2.0"、"iTerm2 3.6"。 */
  | { type: 'xtversion'; name: string };

// parseTerminalResponse() 已知的每种回复形状的未完成前缀。
// 必须与上方的模式列表保持同步：在那里新增的回复类型
// 这里也需要替代方案，否则该形状的 ConPTY 拆分尾部会
// 在 flush 时释放，并作为字面文本泄漏到 prompt 中。
//   ESC [ ? ...              DA1 / kitty flags / DECXCPR / DECRPM
//   ESC [ ? ... $            DECRPM 的 `$y` 中间字节
//   ESC [ > …              DA2
//   ESC [ digits [; digits]  DSR（row;col）与 XTWINOPS 像素尺寸回复
//   ESC [ … $              等待其最终字节的 `$` 中间符 CSI
//   ESC P > | …            XTVERSION (DCS)
// 只匹配前缀；完整性始终由……决定
// parseTerminalResponse()，绝不由此正则处理。仅有引导符的前缀
// （`ESC [`、`ESC P`）被有意排除：它们无法与
// 与普通按键输入区分，而保留裸 `ESC [` 会吞掉
// #1073 审查中的 `ESC[`+字母 输入。
const TERMINAL_RESPONSE_PREFIX_RE =
  /^(?:\x1b\[\?[\d;]*\$?|\x1b\[>[\d;]*|\x1b\[[\d;]*\$|\x1b\[\d+(?:;\d+)*|\x1bP>\|)/;

/**
 * 尝试将序列 token 识别为终端响应。
 * 如果序列不是已知的响应模式则返回 null
 * （即应将其视为按键）。
 *
 * 这些模式在语法上可与键盘输入区分——
 * 没有物理按键会产生 CSI ? ... c 或 CSI ? ... $ y，因此它们可以
 * 随时从输入流中安全地解析出来。
 */
function parseTerminalResponse(s: string): TerminalResponse | null {
  // 带 CSI 前缀的响应
  if (s.startsWith('\x1b[')) {
    let m: RegExpExecArray | null;

    if ((m = DECRPM_RE.exec(s))) {
      return {
        type: 'decrpm',
        mode: parseInt(m[1]!, 10),
        status: parseInt(m[2]!, 10),
      };
    }

    if ((m = DA1_RE.exec(s))) {
      return { type: 'da1', params: splitNumericParams(m[1]!) };
    }

    if ((m = DA2_RE.exec(s))) {
      return { type: 'da2', params: splitNumericParams(m[1]!) };
    }

    if ((m = KITTY_FLAGS_RE.exec(s))) {
      return { type: 'kittyKeyboard', flags: parseInt(m[1]!, 10) };
    }

    if ((m = CURSOR_POSITION_RE.exec(s))) {
      return {
        type: 'cursorPosition',
        row: parseInt(m[1]!, 10),
        col: parseInt(m[2]!, 10),
        ...(m[3] === undefined ? {} : { page: parseInt(m[3], 10) }),
      };
    }

    if ((m = TERMINAL_PIXEL_SIZE_RE.exec(s))) {
      return {
        type: 'terminalPixelSize',
        scope: m[1] === '6' ? 'cell' : 'window',
        height: parseInt(m[2]!, 10),
        width: parseInt(m[3]!, 10),
      };
    }

    return null;
  }

  // OSC 响应（例如用于背景色查询的 OSC 11 ; rgb:...）
  if (s.startsWith('\x1b]')) {
    const m = OSC_RESPONSE_RE.exec(s);
    if (m) {
      return { type: 'osc', code: parseInt(m[1]!, 10), data: m[2]! };
    }
  }

  // DCS 响应（例如 XTVERSION：DCS > | name ST）
  if (s.startsWith('\x1bP')) {
    const m = XTVERSION_RE.exec(s);
    if (m) {
      return { type: 'xtversion', name: m[1]! };
    }
  }

  if (s.startsWith('\x1b_G')) {
    const m = KITTY_GRAPHICS_RE.exec(s);
    if (m) {
      const imageId = m[1]!
        .split(',')
        .map((field) => field.split('=', 2))
        .find(([key]) => key === 'i')?.[1];
      if (imageId !== undefined && /^\d+$/u.test(imageId)) {
        return {
          type: 'kittyGraphics',
          imageId: parseInt(imageId, 10),
          status: m[2]!,
        };
      }
    }
  }

  return null;
}

// parseTerminalResponse() 所接受的回复形状的未完成前缀，
// 并与它们仍可完成成的响应类型配对。这是
// 认领门控的形状一半：保持的回复片段只与其
// 在待定查询实际期望这些类型之一时继续
// 查询（terminalExpectedResponseTypes）。这些模式被故意
// 比 TERMINAL_RESPONSE_PREFIX_RE 更严格：`?` + 两个参数仍可增长
// 成 DA1 但绝不会成 DECRPM（`?mode;status$y` 恰好有两个
// 参数），因此 DA1 形状的片段会尽快作为字面文本释放
// 只有 DECRPM 在进行中。`parseTerminalResponse` 仍然是唯一
// 完整性的权威。
const INCOMPLETE_RESPONSE_PREFIXES: ReadonlyArray<readonly [TerminalResponse['type'], RegExp]> = [
  // DA1：任何 `?` 参数列表（包括裸引导符）。
  ['da1', /^\x1b\[\?[\d;]*$/],
  // DECRPM：`$` 中间符之前的 `?mode;status`，然后同样的形式在
  // `$` + final.
  ['decrpm', /^\x1b\[\?\d*(?:;\d*)?$/],
  ['decrpm', /^\x1b\[\?\d+;\d+\$$/],
  // Kitty flags 接收一个参数；DECXCPR 允许可选的第三个 page。
  ['kittyKeyboard', /^\x1b\[\?\d*$/],
  ['cursorPosition', /^\x1b\[\?\d*(?:;\d*){0,2}$/],
  // DA2：任意 `>` 参数列表。
  ['da2', /^\x1b\[>[\d;]*$/],
  // XTWINOPS：`6;h;w t` / `4;h;w t`，直到终止字节。
  ['terminalPixelSize', /^\x1b\[[46](?:;\d*){0,2}$/],
  // XTVERSION：`P>` 仍可能获得 `|` 和负载；ST 的 ESC 可能触发刷新。
  ['xtversion', /^\x1bP>(?:\|[^\x1b]*(?:\x1b)?)?$/],
];

/**
 * 一个未完成的回复形态候选仍可能补全成的响应类型，
 * 仅根据其引导字节和参数字节判断。为空表示
 * 这些字节无法成为已知回复（要么最终字节已经
 * 结束了另一个序列，要么形态未知），必须保持字面量。
 * @param candidate - 入站字节，其中 ESC 引导符已合成。
 * @returns 后续继续输入仍可能产生的类型。
 */
function possibleResponseTypes(candidate: string): Set<TerminalResponse['type']> {
  const types = new Set<TerminalResponse['type']>();
  for (const [type, pattern] of INCOMPLETE_RESPONSE_PREFIXES) {
    if (pattern.test(candidate)) types.add(type);
  }
  return types;
}

/**
 * 未完成的候选是否仍可能成为宿主当前正在等待的
 * 响应。两者缺一不可：类型匹配的在途查询，
 * 以及仍能产生它的形状。
 */
function expectsResponseType(
  candidate: string,
  expected: ReadonlySet<TerminalResponse['type']>,
): boolean {
  for (const type of possibleResponseTypes(candidate)) {
    if (expected.has(type)) return true;
  }
  return false;
}

/**
 * 在刷新后尾部的开头查找最短的完整终端响应，该尾部的前导
 * ESC 已作为按键被刷出。调用方会补回合成的 ESC；
 * `parseTerminalResponse` 判断完整性，因此只有宿主
 * 预期的类型才会被认领，尾随字节留给普通解析。
 * @param tail - 不含 ESC 前导的片段。
 * @param expected - 仍在等待回复的查询的响应类型。
 * @returns 被认领的响应及其消费的 `tail` 字节数；
 *   若开头没有预期回复完整闭合则为 undefined。
 */
function claimExpectedResponseHead(
  tail: string,
  expected: ReadonlySet<TerminalResponse['type']>,
): { response: TerminalResponse; consumed: number } | undefined {
  const limit = Math.min(tail.length, TERMINAL_RESPONSE_MAX_LENGTH);
  for (let consumed = 2; consumed <= limit; consumed++) {
    const head = '\x1b' + tail.slice(0, consumed);
    const response = parseTerminalResponse(head);
    if (response) {
      return expected.has(response.type) ? { response, consumed } : undefined;
    }
    // 不再能成为预期回复的头部结束扫描：
    // 更长的候选会扩展一个已闭合或未知的形态。
    if (!expectsResponseType(head, expected)) return undefined;
  }
  return undefined;
}

function splitNumericParams(params: string): number[] {
  if (!params) return [];
  return params.split(';').map((p) => parseInt(p, 10));
}

/**
 * 从 win32 记录构建无修饰键的文本按键（用于 Alt 释放时的
 * Alt+小键盘载荷）。`sequence` 默认为该字符——
 * 空格需要字面量 ' '，以便 input-event 将其作为文本放行。
 */
function win32TextKey(raw: string, name: string, sequence = name): ParsedKey {
  return {
    kind: 'key',
    name,
    fn: false,
    ctrl: false,
    meta: false,
    shift: false,
    option: false,
    super: false,
    sequence,
    raw,
    isPasted: false,
  };
}

/**
 * 将 win32-input-mode 记录（CSI Vk;Sc;Uc;Kd;Cs;Rc _）转换为
 * ParsedKey，使输入流水线的其余部分看到的按键对象与
 * VT 协议终端上相同（issue #147）。
 *
 * @param ctx - 代理对暂存状态。Uc 是一个 UTF-16 码元，因此
 *   补充平面字符（emoji、CJK ext-B）会以两条连续记录到达；
 *   高半部分在 `ctx.high` 中等待其低半部分。
 *   在此处修改，绝不在调用方的 KeyParseState 上修改——调用方
 *   将其传入下一次调用的状态。
 * @returns 当 `s` 不是 win32 记录时返回 `undefined`（调用方转入
 *   VT 解析器）；对于必须吞掉的记录（keyup、
 *   裸修饰键转换、孤立的代理半）返回 `null`；否则返回按键
 *   及其重复次数（Rc——ConPTY 将按住键的重复合并为一条
 *   记录）。
 */
function parseWin32KeyEvent(
  s: string,
  ctx: { high?: number; altHigh?: number },
): { key: ParsedKey; repeat: number } | null | undefined {
  const m = WIN32_INPUT_RE.exec(s);
  if (!m) return undefined;

  const fields = m[1]!.split(';');
  const num = (i: number, dflt: number): number => {
    const f = fields[i];
    return f === undefined || f === '' ? dflt : parseInt(f, 10);
  };
  const vk = num(0, 0);
  const uc = num(2, 0);
  const keydown = num(3, 0) === 1;
  const cs = num(4, 0);
  // Rc 会合并自动重复；为其设上限，防止损坏/巨大的字段淹没
  // 输入队列（合法的突发本来就会作为单独记录到达）。
  const repeat = Math.max(1, Math.min(num(5, 1) || 1, 64));

  // 行编辑器只作用于按键——keyup 没有意义，且
  // 如果分发会使每个键翻倍。在结算待定项之前检查
  // 代理对：CharToKeyEvents 按每个 UTF-16 单元发出 down+up，因此
  // 补充字符合法地流式表现为 high-down、high-up、
  // 低位按下 —— keyup 绝不能清除保持的高半部分。
  if (!keydown) {
    // 例外：Alt+小键盘 Unicode 输入（WindowsInbox 的
    // Feature_UseNumpadEventsForClipboardInput）。流是 Alt 按下、
    // 无文本的数字记录，然后一个单独的 Alt KEYUP，其 Uc 携带
    // 组合字符——流中唯一的载荷。普通
    // keyup 也携带 Uc，因此这严格以 VK_MENU 释放为条件
    // 具有非零 Uc。
    if (vk !== 18 || uc === 0) return null;
    // 补充平面字符按每个 UTF-16 单元合成：两个 Alt
    // 轮，先高半部分再低半部分，各自搭载自己的 Alt-up。该
    // 待处理高半部等待在 ctx.altHigh 中——专用槽位，因为
    // 下一轮的 Alt-down/小键盘记录是 keydown，它们会结算
    // 常规 ctx.high，在低半部分到达之前。
    if (uc >= 0xd800 && uc <= 0xdbff) {
      ctx.altHigh = uc;
      return null;
    }
    if (uc >= 0xdc00 && uc <= 0xdfff) {
      const high = ctx.altHigh;
      ctx.altHigh = undefined;
      if (high === undefined) return null;
      return { key: win32TextKey(s, String.fromCharCode(high, uc)), repeat: 1 };
    }
    // BMP 负载：任何待处理的合成 high 都会被此字符孤立。
    ctx.altHigh = undefined;
    if (uc === 0x20) {
      return { key: win32TextKey(s, 'space', ' '), repeat: 1 };
    }
    if (uc > 0x20 && !(uc >= 0x7f && uc <= 0x9f)) {
      return { key: win32TextKey(s, String.fromCharCode(uc)), repeat: 1 };
    }
    return null;
  }

  // 每次 keydown 都会结算待定配对：一个高半部后跟任何内容
  // 但其低半部分被丢弃，绝不跨按键组合。
  const highSurrogate = ctx.high;
  ctx.high = undefined;

  // Alt+小键盘待处理高位只存活于合成流自身的
  // 填充记录：无负载的 VK_MENU 转换（下一轮的
  // Alt-down），或在按住 Alt 时的无负载小键盘数字（Cs 携带
  // Alt 位）。真实的 Shift/Ctrl 转换以及未按下……的数字
  // Alt 是真实输入 —— 它们会结算（丢弃）挂起的高位。
  const altHeld = (cs & WIN32_CS_ALT) !== 0;
  const isSynthesisFiller =
    (vk === 18 && uc === 0) || (vk >= 96 && vk <= 105 && uc === 0 && altHeld);
  if (!isSynthesisFiller) {
    ctx.altHigh = undefined;
  }

  // 裸修饰键切换：其状态随下一个真实键的 Cs 传递。
  if (WIN32_VK_MODIFIER.has(vk)) return null;

  const shift = (cs & WIN32_CS_SHIFT) !== 0;
  let ctrl = (cs & WIN32_CS_CTRL) !== 0;
  let meta = (cs & WIN32_CS_ALT) !== 0;

  const base = {
    kind: 'key' as const,
    fn: false,
    ctrl,
    meta,
    shift,
    option: false,
    super: false,
    raw: s,
    isPasted: false,
  };

  // 可打印文本通过 Uc 传来，已由……完成 shift/IME 组合
  // 控制台宿主——因此它必须优先于 Vk 名称表：NumLock 开启的小键盘
  // 按键会合法地携带 Ins/Del/Home/... 键区的 Vk 以及数字
  // 在 Uc 中（tcell 对小键盘 0 发出例如 CSI 45;82;48;1;32;1_），且只有 Uc
  // （加上文本键从不设置的 ENHANCED_KEY 位）可将它们区分开。
  // "可打印" 排除 C0、DEL 和 C1 区间（与 Windows 一致
  // 终端自身的 codepoint > 0x20 && != 0x7f 规则，扩展到 C1）：
  // Ctrl+8 / Ctrl+/ 报告 Uc=0x7F，必须进入 Ctrl 恢复链
  // 下方。
  let char: string | undefined;
  if (uc >= 0xd800 && uc <= 0xdbff) {
    ctx.high = uc;
    return null;
  }
  if (uc >= 0xdc00 && uc <= 0xdfff) {
    // 孤立低半部（无待处理高半部）：立即吞掉。回退
    // 传到 Vk 表会将其复活为命名按键——一个游离的
    // CSI 32;57;56832;1;0;1_ 不得变成 Space。
    if (highSurrogate === undefined) return null;
    char = String.fromCharCode(highSurrogate, uc);
  } else if (uc > 0x20 && !(uc >= 0x7f && uc <= 0x9f)) {
    char = String.fromCharCode(uc);
  }

  // Space 有自己的与 Vk 无关的分支：符合规范的记录省略 Vk
  // （CSI ;;32;1_），而 Unicode 注入的输入以 VK_PACKET (231) 到达——
  // 两者都不会到达下方的 Vk=32 名称条目。与图形字符不同，
  // 空格保留 ctrl/meta：Ctrl+Alt+Space 是一个绑定，而非 AltGr 文本
  // （input-event 将 ctrl+space 映射为 ' '）。
  if (uc === 0x20) {
    return { key: { ...base, name: 'space', sequence: ' ' }, repeat };
  }

  if (char !== undefined) {
    // AltGr 以 RightAlt + 合成的 LeftCtrl 到达，并带有可打印的
    // Uc 中的字符 — 那是文本输入（'@'、'€'、'\'、'|'，以及……上的花括号
    // 国际布局），而不是 Ctrl+Alt 绑定。清除修饰键
    // 是文本能够被插入的必要条件（PromptInput 会拒绝
    // 携带 ctrl/meta 的输入）。真正的 Ctrl+Alt+<printable> 绑定是
    // 按 Windows 设计，与 AltGr 无法区分。
    if (ctrl && meta) {
      ctrl = false;
      meta = false;
    }
    return { key: { ...base, ctrl, meta, name: char, sequence: char }, repeat };
  }

  // 合成字符记录（conhost 的 SynthesizeKeyEvent：Vk=0、
  // Sc=0, Cs=0）将整个负载放在 Uc 中——包括控制
  // 拼出 bracketed-paste 标记（ESC[200~ / ESC[201~）的字符，以及
  // 在分解式粘贴内部，中断记录（CR 13 / LF 10 / Tab 9 /
  // Backspace 8 或 DEL 127 / Escape 27）。VK_PACKET 记录携带相同的
  // Uc 中的 payload，因此它们也走这条路径；只有不含……的记录
  // 可解码负载（Uc=0）仍会被吞掉。
  // 将编辑相关的键映射为命名键，以便分解粘贴
  // 下方的重组器才能看到标记字符。
  if (vk === 0 || vk === WIN32_VK_PACKET) {
    if (uc === 27) return { key: { ...base, name: 'escape', sequence: s }, repeat };
    if (uc === 13 || uc === 10) return { key: { ...base, name: 'return', sequence: s }, repeat };
    if (uc === 9) return { key: { ...base, name: 'tab', sequence: s }, repeat };
    if (uc === 8 || uc === 0x7f)
      return { key: { ...base, name: 'backspace', sequence: s }, repeat };
    return null;
  }

  // 按虚拟键码划分的非打印键。sequence 保持为原始记录，以便
  // input-event 通过 nonAlphanumericKeys 清除它（'space' 不在那
  // 列表——它需要字面 ' ' 作为序列才能到达文本输入）。
  const named = WIN32_VK_NAMES[vk];
  if (named) {
    return {
      key: { ...base, name: named, sequence: named === 'space' ? ' ' : s },
      repeat,
    };
  }

  // Ctrl 组合会将 Uc 折叠为控制码（Ctrl+C → 3、Ctrl+[ → 27、
  // Ctrl+2 → 0）。从 Vk 恢复基础键，使该组合不会
  // 被吞掉：Ctrl+[ 必须仍可用作 Escape（旧式 VT 对等——
  // \x1b 字节），字母映射为其名称，用于 Ctrl+C 之类的绑定
  // （exitOnCtrlC），标点通过 OEM 表。
  if (ctrl) {
    if (uc === 27) {
      return { key: { ...base, name: 'escape', sequence: s }, repeat };
    }
    const baseChar =
      vk >= 65 && vk <= 90
        ? String.fromCharCode(vk + 32)
        : vk >= 48 && vk <= 57
          ? String.fromCharCode(vk)
          : WIN32_VK_OEM_CHARS[vk];
    if (baseChar !== undefined) {
      return { key: { ...base, name: baseChar, sequence: baseChar }, repeat };
    }
  }

  // 无可用的负载（未映射的功能键、死键、Uc=0）：吞掉，以便
  // 原始记录无法作为文本泄漏到提示符中。
  return null;
}

// -- 分解的括号粘贴（win32-input-mode 下的经典 conhost） --
//
// 经典 conhost 通过 Clipboard::TextToKeyEvents 粘贴：字面标记
// 字符串 ESC[200~ / ESC[201~ 以及粘贴正文都被合成为
// 每个 UTF-16 单元的 KEY_EVENT_RECORD，win32-input-mode 随后将其编码为
// 单个 CSI 记录。token 级的 PASTE_START/PASTE_END 处理
// 从不触发时，标记字符会以 `[200~` 泄漏到提示符中，并且
// 主体换行会作为真正的 Return 按键到达，从而 SUBMIT 提示符
// （issue #147 审查）。Windows Terminal 发送原始的括号粘贴
// 而是使用字符串，不受影响。在此从……重新组装标记
// 按键记录流：当起始标记前缀正在匹配时，候选
// 键被保持（不发出），这样误启动可以被完整释放；
// 标记之间，等价文本的记录会归集为一个粘贴事件。

/** 分解粘贴匹配器的可变跨调用状态。 */
type Win32PasteState = {
  /** 在分解的起始与结束标记之间为 true */
  active: boolean;
  /** 当前正在匹配的标记模式的进度 */
  matched: number;
  /** 标记前缀匹配进行期间保持的按键 */
  held: ParsedKey[];
  /** 活动期间收集的粘贴内容 */
  buffer: string;
  /**
   * 当追加到 `buffer` 的最后一个字符来自 CR 记录
   * （Uc=13）时为 true。经典 conhost 将粘贴的 CRLF 换行表示为
   * 一个 CR 记录后跟一个 LF 记录（Uc=10）；LF 部分必须
   * 折入 CR 的换行中，而不是再追加一个（issue #1090）。
   */
  lastWasCarriageReturn: boolean;
  /**
   * 本匹配器用 Return/CR 记录开启、但尚未用 LF 记录闭合的换行
   * 在负载中的偏移，按负载顺序排列。只有这条通道
   * 能指出拼装负载中哪些 `\n` 字节是某换行的 CR 那一半：
   * 半泄漏的换行可能把其 CR 半放在本通道（经翻译的 Return，
   * 其换行落入 `buffer`），而把 LF 半作为泄漏记录放入
   * 负载文本——泄漏记录的字符会像
   * 其他负载字符一样被追加，从而抹去该 `\n` 来自何处的
   * 唯一痕迹（{@link appendWin32PasteChar}）。这些偏移经由
   * {@link createPasteKey} 传到负载解码器，后者恰好将
   * 那些换行折叠进紧随其后的 LF 记录（T08 的 X1d）。
   */
  carriageReturnBreaks: number[];
};

// CSI 200~ / CSI 201~ 作为按键记录的字符拼写：ESC 字符
// 以 Vk=27 记录（名称 'escape'）到达，其余作为文本字符。
const WIN32_PASTE_START_CHARS = ['\x1b', '[', '2', '0', '0', '~'];
const WIN32_PASTE_END_CHARS = ['\x1b', '[', '2', '0', '1', '~'];

/**
 * 翻译后的 win32 按键的文本等价物，用于粘贴：字符
 * 映射到自身，具名编辑键映射到其控制字符。没有文本
 * 含义的键（方向键、功能键）返回 undefined。
 */
function win32RecordChar(key: ParsedKey): string | undefined {
  switch (key.name) {
    case 'escape':
      return '\x1b';
    case 'space':
      return ' ';
    case 'tab':
      return '\t';
    case 'return':
      return '\n';
    case 'backspace':
      return '\x7f';
    default:
      // 文本键将字符同时作为 name 和 sequence 携带；命名键
      // 保留原始 CSI 记录作为 sequence。这避免了 UTF-16 长度
      // 检查 — 补充平面字符（emoji、CJK ext-B）是
      // 长度为 2 的字符串，但仍是文本。
      return key.sequence === key.name ? key.name : undefined;
  }
}

/**
 * `key` 背后原始 win32 记录的 Uc 字段；当该键并非来自
 * 此类记录时为 undefined（分解流也携带普通按键）。
 */
function win32RecordUc(key: ParsedKey): number | undefined {
  const match = WIN32_INPUT_RE.exec(key.raw ?? '');
  if (!match) return undefined;
  const field = match[1]!.split(';')[2];
  return field === undefined || field === '' ? 0 : parseInt(field, 10);
}

/** 缓冲区及其携带的 CR+LF 折叠标志（ADR-0002 决策 2）。 */
type NewlineFold = {
  readonly text: string;
  readonly lastWasCarriageReturn: boolean;
};

/**
 * 将 ADR-0002 决策 2 实现为一条规则，供所有 win32 换行路径共享——
 * 分解式匹配器的 {@link appendWin32PasteChar}、负载解码器
 * {@link decodeWin32RecordText}，以及解码器在记录之间复制的负载文本
 * （{@link appendPayloadText}）——使它们绝不会产生分歧：
 * 粘贴的 CRLF 换行以 CR 半（Uc=13）后跟 LF 半
 * （Uc=10）到达，LF 半折叠进 CR 已经产生的换行。
 * 只有 CR 会武装这次折叠，因此仅含 LF 的文本、单独的 CR 以及普通字符
 * （包括真实的 `_`）都保留其字节。未以记录形式传递的 CR 半——
 * 半泄漏换行经翻译后的 Return——会以 uc=13 从
 * {@link appendPayloadText} 到达此规则，这与匹配器记录在
 * {@link Win32PasteState.carriageReturnBreaks} 中的 CR 来源相同。
 */
function foldNewline(fold: NewlineFold, uc: number | undefined): NewlineFold {
  if (uc === 10 && fold.lastWasCarriageReturn) {
    // 关闭 CRLF 对的 LF 记录：CR 已经发出了换行。
    return { text: fold.text, lastWasCarriageReturn: false };
  }
  return { text: `${fold.text}\n`, lastWasCarriageReturn: uc === 13 };
}

/**
 * 追加一段载荷文本——两条记录之间的字节，或最后一条记录之后的尾部——经由
 * {@link foldNewline} 处理，使其中的 LF 折入 CR 半区已经开启的换行，
 * 而不是为同一换行再打印一个换行符。
 *
 * 一次换行的两个半区可能经由任一通道到达（ADR-0002 决策 2），T08 的独立审查
 * 也读过两种顺序。在 X1 中，CR 半区作为记录文本泄漏，而 LF 半区仍是真正
 * 换行，这个复制路径——唯一绕过规则的新行处理点——把*那一个*换行变成了两行
 * （4 行源 → 7 行，chip 7 行，AC-3②）。在 X1d 中则相反：CR 半区是被转换的
 * Return，因此它产生的换行已经*在*本次运行中，而 LF 半区作为记录文本泄漏，
 * 解码器随后立即读取该记录。`carriageReturnAt` 是汇编器对“这些 `\n` 中
 * 哪个是那个 CR 半区”的回答——来自 {@link Win32PasteState.carriageReturnBreaks}
 * 的运行内偏移——因此那个字节、且仅那个字节，会启用泄漏 LF 记录所需的折叠。
 * 其他每个字节都保持自身字节并像以前一样解除折叠，包括字面 CR：它自己的
 * CRLF 折叠属于入口层，而非解码器。
 */
function appendPayloadText(fold: NewlineFold, text: string, carriageReturnAt = -1): NewlineFold {
  let out = fold.text;
  let lastWasCarriageReturn = fold.lastWasCarriageReturn;
  let at = 0;
  for (const ch of text) {
    if (ch !== '\n') {
      out += ch;
      lastWasCarriageReturn = false;
      at += ch.length;
      continue;
    }
    // 当汇编器用 Return/CR 记录开启此换行时 uc=13：
    // 唯一的规则，带有该字节自身无法携带的来源信息。`at`
    // 按 UTF-16 单元计数，与其比较的偏移量一致。
    const folded = foldNewline(
      { text: out, lastWasCarriageReturn },
      at === carriageReturnAt ? 13 : 10,
    );
    out = folded.text;
    lastWasCarriageReturn = folded.lastWasCarriageReturn;
    at += 1;
  }
  return { text: out, lastWasCarriageReturn };
}

/**
 * 将一个粘贴正文按键追加到分解粘贴缓冲区。换行走
 * {@link foldNewline}；其他内容保留自身字节。
 *
 * 这条通道也是唯一知道换行来源的地方：
 * Return/CR 记录的断行被记入 `carriageReturnBreaks`，并在
 * LF 记录闭合它时退役，这样载荷解码器可以把泄漏的 LF
 * 记录折叠进本匹配器已经发出的 CR 半段所对应的那个换行
 * （T08 的 X1d）。泄漏记录的字符在这里只是普通载荷文本，
 * 有意不触碰那条记录——它们是 LF 半段自己的拼写，
 * 因此断行在它们之后仍然处于开启状态。
 */
function appendWin32PasteChar(state: Win32PasteState, key: ParsedKey): void {
  const ch = win32RecordChar(key);
  if (ch === undefined) return;
  if (ch !== '\n') {
    state.lastWasCarriageReturn = false;
    state.buffer += ch;
    return;
  }
  const uc = win32RecordUc(key);
  const closesCarriageReturnBreak = uc === 10 && state.lastWasCarriageReturn;
  const folded = foldNewline(
    { text: state.buffer, lastWasCarriageReturn: state.lastWasCarriageReturn },
    uc,
  );
  state.buffer = folded.text;
  state.lastWasCarriageReturn = folded.lastWasCarriageReturn;
  if (closesCarriageReturnBreak) {
    // LF 半部分也到达了该通道，因此换行完整：其
    // 换行不再等待，也不得吸收后续换行的 LF。
    state.carriageReturnBreaks.pop();
  } else if (uc === 13) {
    state.carriageReturnBreaks.push(state.buffer.length - 1);
  }
}

/**
 * 将一个已转换的 win32 按键送入分解粘贴匹配器。
 * 返回要发出的按键（在持有候选前缀或
 * 收集粘贴内容期间为空）。
 */
function feedWin32Paste(state: Win32PasteState, key: ParsedKey): ParsedKey[] {
  const pattern = state.active ? WIN32_PASTE_END_CHARS : WIN32_PASTE_START_CHARS;
  // 在合成流中标记字符绝不携带 Ctrl/Alt；要求
  // 这可防止用户真实的 Ctrl+[ 启动幻影粘贴。Shift 是
  // 允许 —— '~' 确实会随之到来。
  const ch = key.ctrl || key.meta ? undefined : win32RecordChar(key);

  if (ch !== undefined && ch === pattern[state.matched]) {
    state.held.push(key);
    state.matched++;
    if (state.matched === pattern.length) {
      state.matched = 0;
      state.held = [];
      if (!state.active) {
        state.active = true;
        state.buffer = '';
        state.lastWasCarriageReturn = false;
        state.carriageReturnBreaks = [];
        return [];
      }
      // 结束标记完成：整个粘贴作为单个事件。其正文已被
      // 由按键记录拼装而成，这正是……所需的来源信息
      // 负载解码器需要（泄漏的记录流会以文本形式拼写为
      // 它）—— 见 `createPasteKey`。
      const paste = createPasteKey(state.buffer, true, state.carriageReturnBreaks);
      state.active = false;
      state.buffer = '';
      state.lastWasCarriageReturn = false;
      state.carriageReturnBreaks = [];
      return [paste];
    }
    return [];
  }

  // 不匹配：释放此前保留的任何前缀，然后重新评估
  // 从干净匹配位置开始的当前按键（它本身可能开启一个标记，
  // 例如 ESC ESC [ 2 0 1 ~）。
  if (state.matched > 0) {
    const held = state.held;
    state.held = [];
    state.matched = 0;
    if (state.active) {
      for (const k of held) appendWin32PasteChar(state, k);
      return feedWin32Paste(state, key);
    }
    return [...held, ...feedWin32Paste(state, key)];
  }

  if (state.active) {
    appendWin32PasteChar(state, key);
    return [];
  }
  return [key];
}

// -- 终端协议分解为合成的 win32 按键记录 --

type Win32ProtocolState = {
  held: ParsedKey[];
  sequence: string;
};

function synthesizedWin32Char(key: ParsedKey): string | undefined {
  const match = WIN32_INPUT_RE.exec(key.raw ?? '');
  if (!match) return undefined;
  const fields = match[1]!.split(';');
  const num = (index: number, dflt: number): number => {
    const field = fields[index];
    return field === undefined || field === '' ? dflt : parseInt(field, 10);
  };
  if (num(0, 0) !== 0 || num(1, 0) !== 0 || num(3, 0) !== 1 || num(4, 0) !== 0) {
    return undefined;
  }
  return win32RecordChar(key);
}

/**
 * 完整重组终端序列的唯一决策链。其顺序
 * 是一项契约（DESIGN D6），不可调换：
 *
 *   1. OSC 8 拖放帧——拖入文件的超链接。它必须优先于
 *      第 2 步中的 OSC 响应形态，后者也匹配 `ESC ] 8 ; …`，
 *      曾把整个链接当作伪造的终端回复吞掉（#1067）。
 *   2. 终端响应——对自身查询的 DECRPM/DA/OSC 回复
 *      （#1177 的按类型认领）。
 *   3. 鼠标报告——SGR（1006），以 X10 报告作为旧版
 *      兼容回退。
 *
 * 三者都未命中的序列是记录主体或按键，且
 * 只有调用方能区分（记录用 `parseReassembledWin32Protocol`，
 * VT 输入用 token 循环），因此该分发留给调用方。
 */
function claimProtocolSequence(sequence: string): ParsedInput | null {
  const dropPath = osc8DropPath(sequence);
  if (dropPath !== null) {
    // 将本地路径交给唯一的粘贴收口点（D2），使现有的
    // 图像阶段 / `@` 引用管道看到的是普通粘贴。
    return createPasteKey(pastePayloadForPath(dropPath));
  }

  const response = parseTerminalResponse(sequence);
  if (response) return { kind: 'response', sequence, response };

  return parseMouseEvent(sequence) ?? parseX10MouseEvent(sequence);
}

function parseReassembledWin32Protocol(sequence: string): ParsedInput | null {
  // 固定决策顺序（D6）—— 参见 claimProtocolSequence。
  const claimed = claimProtocolSequence(sequence);
  if (claimed) return claimed;

  if (SGR_MOUSE_RE.test(sequence) || (sequence.length === 6 && sequence.startsWith('\x1b[M'))) {
    return parseKeypress(sequence);
  }
  return null;
}

/** 释放为当前候选序列保持的所有按键。 */
function releaseWin32ProtocolHold(state: Win32ProtocolState): ParsedKey[] {
  const held = state.held;
  state.held = [];
  state.sequence = '';
  return held;
}

/**
 * 解析一个累积的协议候选。数组是派发结果（帧仍不完整时为空）；
 * null 表示这些字节不是我们可以保留的协议形状，调用方释放其按键。
 *
 * 顺序与界限是既有契约（#1142/#1177），并*最先*加入 OSC 8
 * 拖放帧（D1）：在 win32-input-mode 下，拖放可能以没有括号粘贴标记的
 * 逐字符合成记录到达，因此超链接必须在此重组，先于任何响应/鼠标认领。
 * 在引入符之后保持也使它避开 `parseTerminalResponse`，否则其 OSC 形状
 * 会把 `ESC ] 8 ; …` 当作虚假回复并吞掉拖放路径（#1067）。
 * OSC 终止符是 BEL 或 ST，并有自己的长度上限：BEL 记录没有按键含义，
 * 会被转换器丢弃，因此分解的帧可能丢失其 BEL——此类帧会像任何其他
 * 被遗弃序列一样由刷新界限释放。
 */
function resolveWin32ProtocolCandidate(
  state: Win32ProtocolState,
  sequence: string,
  ch: string,
): ParsedInput[] | null {
  if (sequence === '\x1b' || sequence === '\x1b[') return [];

  if (sequence.startsWith('\x1b]')) {
    const terminated = sequence.endsWith('\u0007') || sequence.endsWith('\x1b\\');
    if (!terminated) return sequence.length <= OSC8_FRAME_MAX_LENGTH ? [] : null;
    const held = releaseWin32ProtocolHold(state);
    const parsed = parseReassembledWin32Protocol(sequence);
    return parsed ? [parsed] : held;
  }

  if (!sequence.startsWith('\x1b[') || sequence.length > 64) return null;

  if (sequence.startsWith('\x1b[M')) {
    if (sequence.length < 6) return [];
    const held = releaseWin32ProtocolHold(state);
    const parsed = sequence.length === 6 ? parseReassembledWin32Protocol(sequence) : null;
    return parsed ? [parsed] : held;
  }

  const code = ch.charCodeAt(0);
  if (code >= 0x20 && code <= 0x3f) return [];
  if (code >= 0x40 && code <= 0x7e) {
    const held = releaseWin32ProtocolHold(state);
    const parsed = parseReassembledWin32Protocol(sequence);
    return parsed ? [parsed] : held;
  }

  return null;
}

function feedWin32Protocol(state: Win32ProtocolState, key: ParsedKey): ParsedInput[] {
  const ch = synthesizedWin32Char(key);
  if (state.held.length === 0) {
    if (ch !== '\x1b') return [key];
    state.held.push(key);
    state.sequence = ch;
    return [];
  }

  if (ch === undefined) {
    const held = releaseWin32ProtocolHold(state);
    return [...held, ...feedWin32Protocol(state, key)];
  }

  state.held.push(key);
  state.sequence += ch;
  return (
    resolveWin32ProtocolCandidate(state, state.sequence, ch) ?? releaseWin32ProtocolHold(state)
  );
}

function feedWin32Input(
  pasteState: Win32PasteState,
  protocolState: Win32ProtocolState,
  key: ParsedKey,
): ParsedInput[] {
  const inputs: ParsedInput[] = [];
  for (const pasteKey of feedWin32Paste(pasteState, key)) {
    inputs.push(...feedWin32Protocol(protocolState, pasteKey));
  }
  return inputs;
}

/**
 * 在 parseMultipleKeypresses 调用之间携带的解析器状态：粘贴模式、
 * 缓冲的不完整输入，以及内部的分词器实例。
 */
export type KeyParseState = {
  mode: 'NORMAL' | 'IN_PASTE';
  incomplete: string;
  pasteBuffer: string;
  /**
   * 宿主注入的平台门控：此机器可能运行私有 win32
   * 输入模式（`supportsWin32InputMode()`）。只读——仅有能力
   * 不是证据，本身绝不点亮任何东西；只有显式
   * `false` 关闭门控，字段缺省则为直接调用方保留解析器的
   * 门控前行为。
   */
  win32Capable?: boolean;
  /**
   * 成功解码 win32 记录后点亮。只有在这一证据之下，
   * 普通的 `ESC[` 片段才能延长保持（见 isRecordPrefix）。
   */
  win32InputMode?: boolean;
  /** 缓冲的 win32 记录的首次捕获；刷新从不续期。 */
  win32InputStartedAt?: number;
  /** 已刷出的孤立 ESC 之后可能跟随不含 ESC 的记录片段。 */
  win32EscFlushedAt?: number;
  /**
   * win32-input-mode 记录中待配对的高位代理项。Uc 是 UTF-16
   * 码元，因此辅助平面字符（emoji、CJK 扩展 B）会以两条连续记录到达；
   * 高半部分在此等待其低半部分。
   */
  win32HighSurrogate?: number;
  /**
   * 用于 Alt+小键盘合成路径的待定高代理项 —— 与
   * win32HighSurrogate 分开，因为一个增补字符的两轮 Alt
   * 会与 keydown 记录（Alt 按下、小键盘数字）交错，
   * 这些记录会在低半部分到达之前就结算常规槽位。
   */
  win32AltHighSurrogate?: number;
  /**
   * 针对 win32-input-mode 的分解式括号粘贴跟踪。经典
   * conhost 将粘贴合成为逐字符的 KEY_EVENT_RECORD —— 包括
   * ESC[200~ / ESC[201~ 标记本身 —— 因此在 W32IM 下这些标记
   * 以普通按键记录到达，必须在此处重新组装（issue #147）。
   */
  win32Paste?: Win32PasteState;
  /**
   * 经典 conhost 合成的终端 CSI 字节，每个字符对应一条 win32 输入
   * 记录。只有 Vk=0/Sc=0 的记录进入此匹配器，使
   * 物理键入的文本不进入协议路径。
   */
  win32Protocol?: Win32ProtocolState;
  /**
   * 在序列中途碎片化的 SGR 鼠标报告的待定前缀
   * （ConPTY 将一份报告拆到多次读取中，且 App 的转义计时器刷出了
   * 缓冲的 ESC 前缀）。最多持有一个不完整的 `[<btn;col;row` 尾部；
   * 下一块会补全它（重组）或使其失效——以 `[` 开头的
   * 键入文本从不匹配该保护模式，直接通过。门控
   * 保持（mouseTailHoldReleasable === true）在失效时作为普通按键
   * 释放（ADR-0007 D5）；旧版保持则保留门控前的丢弃行为。
   * 一旦有证据表明其报告已死，保持绝不存活：报告字节在线上是
   * 连续的，因此新的 ESC 序列、完整的鼠标
   * 报告，或无法延续该模式的文本都会使其失效。
   */
  mouseTailHold?: string;
  /**
   * 当前 mouseTailHold 首次捕获时的 Date.now()。一旦此年龄超过
   * MOUSE_TAIL_HOLD_GRACE_MS 就丢弃该保持——在每次解析调用顶部检查，
   * 而不仅是在刷新时：持续输入会不断重新武装 App 的 50ms 刷新定时器，
   * 因此用户键入时仅刷新时检查可能永不运行。挺过一次安静刷新也不够
   * （哨兵会重新武装定时器，否则下一次安静刷新会杀死缓慢的拆分）。
   */
  mouseTailHoldAt?: number;
  /**
   * 宿主注入的证据（ADR-0007 D2）：终端可能发出 SGR 鼠标
   * 报告——`<AlternateScreen mouseTracking>` 已生效。App 在每次
   * `processInput` 时从 Ink 的 `altScreenMouseTracking` 重新注入；
   * 解析器只读取它。缺省时为直接调用方保留门控前行为，
   * 显式 `false` 关闭门控（不声明任何形状）。
   */
  mouseReportingActive?: boolean;
  /**
   * 最近一次成功解码的鼠标报告（`kind:'mouse'`）的
   * Date.now()。有歧义的 `[`/`ESC[` 开头（ADR-0007 D4，证据 P2）
   * 仅在真实报告处于 MOUSE_REPORT_ACTIVITY_MS 内时才会被认领。
   */
  lastMouseReportAt?: number;
  /**
   * 当当前 `mouseTailHold` 是通过注入的
   * mouseReportingActive 门控声明时为 true：过期/溢出时会把持有的字节
   * 作为普通按键释放（ADR-0007 D5）。未跟踪的旧式特定形状持有
   * （从不注入门控的直接调用方）保留门控前的静默丢弃行为。
   */
  mouseTailHoldReleasable?: boolean;
  /**
   * 针对有歧义的 2 字节 `ESC[` 头的传输层证据（ADR-0007 D4 附录）：
   * 当两个字节都在从空分词器缓冲区开始的同一次非刷新读取中缓冲时即为 `ESC[`。
   * 人类两键输入（Esc，然后 `[`）不可能落在同一次读取中，因此这是协议头形态证据，
   * 可在没有 P2 的情况下授予 P1 声明；跨读取累积的头保持未设置，仍需 P2。
   * 仅限解析器内部——App 从不注入它。由下一次解析调用消费（并清除）。
   */
  mouseHeadSingleRead?: string;
  /**
   * 最近一次从残缺终端序列中发出孤立 Escape 键的刷新的
   * Date.now()。该窗口内的任何文本块都可能是该
   * 序列延迟的尾部 —— 边界是时间（TERMINAL_RESPONSE_TAIL_GRACE_MS），
   * 而不仅仅是紧跟刷新之后的那个块。
   */
  terminalResponseTailAfterEscFlushAt?: number;
  /**
   * 当前跨刷新保持打开的回复前缀第一次捕获时的
   * Date.now()（参见 TERMINAL_RESPONSE_TAIL_GRACE_MS）。后续刷新和
   * 续接永远不会续期它；一旦过期或其
   * 在途声明消失，保持即释放——字节被丢弃。由解析器维护，与
   * mouseTailHoldAt 一样；绝不由宿主注入。
   */
  terminalResponseHoldAt?: number;
  /**
   * 解析器维护的回复片段，在其引导符 ESC 已作为独立键刷新后跨调用保留
   * （落在尾部中间的 ConPTY 拆分）。该片段已移除合成的 ESC；下一个文本块可能补全它。
   * 它只存在于 terminalResponseTailAfterEscFlushAt 窗口内，一旦该窗口关闭、
   * 证据消失或片段不再呈回复形态，就被丢弃——绝不作为文本发出。
   */
  terminalResponseReattachTail?: string;
  /**
   * 宿主注入、只读的在途证据，用于终端查询应答：仍在等待回复的查询的响应类型
   * （querier.pendingResponseTypes）。只有当其中一个类型既被预期又与字节形态兼容时
   * 才认领回复；缺失或空列表表示无证据，因此解析器从不认领响应尾部，
   * 直接调用方保持门控前的行为。宿主每次调用都会重新注入，
   * 因此已结算的查询立即停止计数。
   */
  terminalExpectedResponseTypes?: readonly TerminalResponse['type'][];
  // 内部分词器实例
  _tokenizer?: Tokenizer;
};

/** 新解析器的初始 `KeyParseState`。 */
export const INITIAL_STATE: KeyParseState = {
  mode: 'NORMAL',
  incomplete: '',
  pasteBuffer: '',
};

function inputToString(input: Buffer | string): string {
  if (Buffer.isBuffer(input)) {
    if (input[0]! > 127 && input[1] === undefined) {
      (input[0] as unknown as number) -= 128;
      return '\x1b' + String(input);
    } else {
      return String(input);
    }
  } else if (input !== undefined && typeof input !== 'string') {
    return String(input);
  } else if (!input) {
    return '';
  } else {
    return input;
  }
}

/**
 * 将一块终端输入分词并解析为已解析按键、鼠标
 * 事件和终端响应，同时维护粘贴模式状态。
 * @param prevState - 上一次调用返回的状态，或 INITIAL_STATE。
 * @param input - 输入块；null 会应用转义超时（传输中的
 * win32 记录保留其有界恢复宽限期）。
 * @returns 已解析的输入，以及要传给下一次调用的状态。
 */
export function parseMultipleKeypresses(
  prevState: KeyParseState,
  input: Buffer | string | null = '',
): [ParsedInput[], KeyParseState] {
  const isFlush = input === null;
  let inputString = isFlush ? '' : inputToString(input);

  // 获取或创建分词器
  const tokenizer =
    prevState._tokenizer ??
    createTokenizer({
      x10Mouse: true,
      splitInputControls: true,
    });

  // 将记录帧定界保留在 tokenizer 中，而不是把超时的
  // 前缀拆成按键，之后再试图清除其文本（#827）。宿主
  // 能力标志只说明平台可能运行该私有模式；只有
  // 已解码记录证明如此，因此两者保持分离：一个帧，其
  // 自身形状已特定于记录时自行保持（这样即便是
  // 第一条记录在拆分后仍保留），而其他任何情况都需要开启门控
  // 加上一个点亮的解析器。因此单独的 ESC 在主机上保持其 50ms 行为
  // 忽略 DECSET 9001 的终端，而括号粘贴的负载保持字面形式。
  let win32InputMode = prevState.win32InputMode ?? false;
  let win32InputStartedAt = prevState.win32InputStartedAt;
  let win32EscFlushedAt = prevState.win32EscFlushedAt;
  let inPaste = prevState.mode === 'IN_PASTE';
  const now = Date.now();
  // 门控 × 证据。空值默认值让从未……的直接调用方
  // 在预检查行为上注入该标志。
  const win32HoldAllowed = (prevState.win32Capable ?? true) && win32InputMode;
  const isRecordPrefix = (value: string): boolean =>
    !inPaste &&
    WIN32_INPUT_PREFIX_RE.test(value) &&
    (WIN32_INPUT_BODY_PREFIX_RE.test(value) || win32HoldAllowed);
  // 证据是实时查询生命周期，而不是近期窗口：宿主
  // 注入仍在等待应答的查询的响应类型，并且
  // 只有当回复的形态能完成为……之一时才认领它
  // 它们。此处只读，且每次调用都重新读取，因此已定型的查询
  // （匹配到回复、哨兵排空、释放）会立即停止授权。
  const expectedResponseTypes = new Set(prevState.terminalExpectedResponseTypes ?? []);
  const hasQueryEvidence = expectedResponseTypes.size > 0;
  // 已经明确属于回复的缓冲区（TERMINAL_RESPONSE_PREFIX_RE）
  // 有资格为其延续保持打开——但仅在
  // 主机注入的在途查询证据（D1）且形状/类型匹配（D2）。
  // 先判断记录帧定界（D6）：记录中的每个数字 CSI 前缀
  // 分支可以定帧的内容属于它，且此谓词从不重新标注。
  // 没有证据则不保持任何内容，因此从不注入的直调方
  // 它保持门控前的行为（D7 / AC-3）。粘贴负载保持字面，
  // 与上面的记录分支完全相同。
  const isResponsePrefix = (value: string): boolean =>
    !isRecordPrefix(value) && !inPaste && TERMINAL_RESPONSE_PREFIX_RE.test(value);

  if (win32InputStartedAt !== undefined && now - win32InputStartedAt >= WIN32_INPUT_GRACE_MS) {
    tokenizer.reset();
    win32InputStartedAt = undefined;
  }
  if (win32EscFlushedAt !== undefined && now - win32EscFlushedAt >= WIN32_INPUT_GRACE_MS) {
    win32EscFlushedAt = undefined;
  }
  // 跟踪下方的 win32 ESC 刷新恢复：重建的 `ESC` 字节
  // 不是单次读取 `ESC[` 主张的传输证据（F-2）——ESC
  // 来自更早读取的刷新，即恰好是该两击输入
  // P2 关卡存在的目的。
  let win32EscPrepended = false;
  // 对回复前缀保持采用同样的截止纪律：仅首次捕获，
  // 每次调用都检查（不只是在 flush 时，因此持续输入不能
  // 使其饥饿），并通过重置 tokenizer 释放——字节被丢弃，
  // 与 win32 记录保持同等规格，绝不泄漏到提示中。
  let terminalResponseHoldAt = prevState.terminalResponseHoldAt;
  if (
    terminalResponseHoldAt !== undefined &&
    now - terminalResponseHoldAt >= TERMINAL_RESPONSE_TAIL_GRACE_MS
  ) {
    if (isResponsePrefix(tokenizer.buffer())) tokenizer.reset();
    terminalResponseHoldAt = undefined;
  }
  if (inputString && win32EscFlushedAt !== undefined) {
    // 只有真正 ESC 刷新的直接延续才能获得
    // 缺失引导符的情况。绝不捕获以 '[' 开头的任意用户文本。
    if (
      prevState.mode !== 'IN_PASTE' &&
      tokenizer.buffer() === '' &&
      /^\[(?:[\d;]|$)/.test(inputString) &&
      (WIN32_INPUT_BODY_PREFIX_RE.test('\x1b' + inputString) || win32HoldAllowed)
    ) {
      inputString = '\x1b' + inputString;
      win32EscPrepended = true;
    }
    win32EscFlushedAt = undefined;
  }

  const pending = tokenizer.buffer();
  if (isRecordPrefix(pending) && inputString) {
    const continuation = /^[\d;]*/.exec(inputString)![0];
    const final = inputString[continuation.length];
    const code = final?.charCodeAt(0);
    // 数字前缀不能证明 Win32 帧格式：即使四个或更多
    // 参数可能属于另一个 CSI。让分词器消费有效的
    // 参数/中间/最终字节；只有无效的延续才能
    // 放弃旧帧。因此一个裸 ASCII 字母可能结束该 CSI，
    // 而不是开始用户文本。原生 Win32 输入会提供一条新的 ESC 记录。
    if (code !== undefined && !isCSIParam(code) && !isCSIIntermediate(code) && !isCSIFinal(code)) {
      tokenizer.reset();
      win32InputStartedAt = undefined;
      if (final === '\x1b') inputString = inputString.slice(continuation.length);
    }
  }

  // 在 flush 期间保留 tokenizer 缓冲区的两个独立原因：
  // #1142 记录帧（win32），以及未完成的回复前缀（当
  // 主机报告有在途查询（D1 × D2）。各自保留自己的界限（D6）；
  // 超限缓冲区会被丢弃，就像 #1142 丢弃过大的
  // 记录帧。
  const recordPrefix = isRecordPrefix(tokenizer.buffer());
  // 每次调用都会重新读取证据，绝不锁存：一旦宿主停止
  // 报告进行中的查询——或者缓冲区形状不再
  // 完成为它期望的响应类型——认领即结束。一次捕获的
  // 持有随后被下方释放分支丢弃，而不是被
  // 刷新进正文（无证据，不认领）。
  const claimsResponsePrefix =
    hasQueryEvidence &&
    isResponsePrefix(tokenizer.buffer()) &&
    expectsResponseType(tokenizer.buffer(), expectedResponseTypes);
  let deferFlush = isFlush && (recordPrefix || claimsResponsePrefix);
  if (
    deferFlush &&
    tokenizer.buffer().length >
      (recordPrefix ? WIN32_INPUT_MAX_LENGTH : TERMINAL_RESPONSE_MAX_LENGTH)
  ) {
    tokenizer.reset();
    deferFlush = false;
  }
  // 进入此次调用的分词器缓冲区——在 feed 之前捕获，以便
  // 下方的单次读取 `ESC[` 证据不能授予这样的头部：其 ESC
  // 或 `[` 已被先前的调用缓冲。
  const pendingBeforeFeed = tokenizer.buffer();
  // 仅首次捕获：后续刷新（App 会重新设置其定时器，同时
  // 设置了 `incomplete`）不得续期截止时间。
  if (deferFlush && claimsResponsePrefix) terminalResponseHoldAt ??= now;
  // 已捕获的保持可能在刷新前失去授权：宿主
  // 每次调用都重新注入待定集合，因此已定型的查询（或
  // 超出预期类型演化的形状）会让 claimsResponsePrefix
  // 为 false。在那里回退到 tokenizer.flush() 会把缓冲的
  // 回复前缀作为按键/字面文本交给 parseKeypress()。像
  // 改为走过期路径并结束该保持。捕获的时间戳和
  // 回复形状是必需的：从未持有的字节保持
  // 预检查释放语义（AC-3）。
  const releaseResponseHold =
    isFlush &&
    terminalResponseHoldAt !== undefined &&
    isResponsePrefix(tokenizer.buffer()) &&
    !claimsResponsePrefix;
  if (releaseResponseHold) {
    tokenizer.reset();
    terminalResponseHoldAt = undefined;
  }
  const tokens = isFlush
    ? deferFlush || releaseResponseHold
      ? []
      : tokenizer.flush()
    : tokenizer.feed(inputString);
  // ADR-0007 D4 附录（F-2）：授予有歧义的 `ESC[` 头部仅 P1 的认领
  // 当两个字节都在从空缓冲区开始的这一次非刷新读取中被缓存时
  // 缓冲区。在此设置，由发出它的 flush 调用消费，然后清除
  // （flush 不喂入任何内容）。跨读取累积会使其保持未设置 → P2。
  const mouseHeadSingleRead =
    !isFlush && !win32EscPrepended && pendingBeforeFeed === '' && tokenizer.buffer() === '\x1b['
      ? '\x1b['
      : undefined;
  if (isFlush && !inPaste && tokens.some((token) => token.value === '\x1b')) {
    win32EscFlushedAt = now;
  }

  // 将 token 转换为解析后的按键，处理粘贴模式
  const keys: ParsedInput[] = [];
  let pasteBuffer = prevState.pasteBuffer;
  // win32-input-mode 记录的代理对暂存。通过一个
  // 局部对象，因此 prevState 永不被修改——调用方可为解析器播种
  // 与共享的 INITIAL_STATE 单例一起，以及一个待处理的高代理项
  // 泄漏进去会存活到新的解析器实例中。
  const win32Ctx: { high?: number; altHigh?: number } = {
    high: prevState.win32HighSurrogate,
    altHigh: prevState.win32AltHighSurrogate,
  };
  // 分解粘贴匹配器状态依附在一个共享可变对象上，跨越
  // 调用（如 _tokenizer）。新实例从不触碰 INITIAL_STATE——
  // 该字段在那里保持 undefined，对象按需创建。
  const win32Paste: Win32PasteState = prevState.win32Paste ?? {
    active: false,
    matched: 0,
    held: [],
    buffer: '',
    lastWasCarriageReturn: false,
    carriageReturnBreaks: [],
  };
  const win32Protocol: Win32ProtocolState = prevState.win32Protocol ?? {
    held: [],
    sequence: '',
  };
  // 待处理的碎片化 SGR 鼠标前缀（见 KeyParseState.mouseTailHold）。
  let mouseTailHold: string | undefined = prevState.mouseTailHold;
  // 当前保持的首次捕获时间戳——丢弃是基于时间的
  // （MOUSE_TAIL_HOLD_GRACE_MS），而非每次调用：保持哨兵会重新武装
  // App 的 50ms 刷新定时器，因此每次调用的标志仍会让第二次
  // 静默刷新会杀死间隔 >~100ms 的按压（在 SSH 上观察到）。
  let mouseTailHoldAt: number | undefined = prevState.mouseTailHoldAt;
  const terminalResponseTailAfterEscFlushAt = prevState.terminalResponseTailAfterEscFlushAt;
  // 回复的片段，其引导 ESC 已作为按键被刷出，
  // 跨调用保持，直到其余形状到达（见
  // KeyParseState.terminalResponseReattachTail）。
  let terminalResponseReattachTail: string | undefined = prevState.terminalResponseReattachTail;
  // 重新附加（D3b，由 #796 移交）：一个孤立的 Escape 确实
  // 被刷新，因此窗口内的文本 token 可能是回复的剩余部分
  // 它丢失了引导符。仅在有限窗口内并且……时才认领它
  // 有在途查询，且该形状仍可完成成其预期响应类型
  // 补全成 — CodeRabbit 在 #796 上指出的缺失门控。
  // parseTerminalResponse() 仍是完整性权威；其
  // 形状不匹配任何预期类型的保持字面，且没有注入的
  // 证据表明此分支从不触发（AC-3）。
  // 以时间而非“下一次调用”为界：一次突发可能穿插一个块
  // 在刷新与尾部之间（另一个回复响应更早的查询，
  // 或一次按键），而真实 ConPTY 试运行在该情况下泄漏了尾部
  // 块提前关闭了窗口。
  const mayRecoverTerminalResponseTail =
    hasQueryEvidence &&
    terminalResponseTailAfterEscFlushAt !== undefined &&
    Date.now() - terminalResponseTailAfterEscFlushAt <= TERMINAL_RESPONSE_TAIL_GRACE_MS;
  // 在仍在窗口内时以同样的纪律携带该时间戳，
  // 并在其过期（或证据消失）后丢弃，确保没有过期窗口
  // 保留——上方的 #1142 记录窗口也以同样方式携带自己的时间戳。
  const carryTailAfterEscFlush = mayRecoverTerminalResponseTail
    ? terminalResponseTailAfterEscFlushAt
    : undefined;
  // 关闭的窗口也会丢弃它持有的片段：那些字节
  // 不再能拼接到回复中，而协议形态的字节
  // 被丢弃而不是显示。
  if (carryTailAfterEscFlush === undefined) terminalResponseReattachTail = undefined;

  // 当前保持的认领来源（见 KeyParseState 文档）：true =
  // 受控（过期/溢出时 RELEASE），false = 旧式静默丢弃，
  // undefined = 无按住。
  let mouseTailHoldReleasable: boolean | undefined = prevState.mouseTailHoldReleasable;
  let lastMouseReportAt = prevState.lastMouseReportAt;
  const clearMouseTailHold = (): void => {
    mouseTailHold = undefined;
    mouseTailHoldAt = undefined;
    mouseTailHoldReleasable = undefined;
  };

  // SGR 头族的证据闸门（ADR-0007 D2/D4）。App 注入
  // 在每次 processInput 时传入 mouseReportingActive；缺失则保持直接调用方处于
  // 门控前的 `[<`+数字保持，显式 `false` 不声明任何内容，显式
  // `true` 也允许有歧义的 `[`/`[<` 头部——其中 `[`/`ESC[` 需要
  // MOUSE_REPORT_ACTIVITY_MS 内的真实报告（P2 证据）。
  const mouseClaim =
    prevState.mouseReportingActive === true
      ? 'gated'
      : prevState.mouseReportingActive === false
        ? 'closed'
        : 'legacy';
  const mouseReportActivityLive = (): boolean =>
    lastMouseReportAt !== undefined && now - lastMouseReportAt <= MOUSE_REPORT_ACTIVITY_MS;
  /**
   * 判定 `body`（剥离任何前导 ESC 后的 token）是否为解析器可保持的 SGR 报告头。
   * `undefined` = 普通输入（不认领）；否则 `releasable` 表示失效时是释放字节
   * （门控认领）还是静默丢弃它们（旧版形态特定认领）。
   * `singleReadHead` = `ESC[` 正文在单次读取内形成（传输证据，ADR-0007 D4 附录），
   * 因此算作 P1 证据。
   */
  const claimSgrHead = (
    body: string,
    singleReadHead = false,
  ): { releasable: boolean } | undefined => {
    if (mouseClaim === 'closed') return undefined;
    if (SGR_MOUSE_PREFIX_RE.test(body)) return { releasable: mouseClaim === 'gated' };
    // 有歧义的 1/2 字节头部只存在于门控家族；旧式
    // 调用方保留门控前行为（纯文本）。
    if (mouseClaim !== 'gated') return undefined;
    if (body === '[<') return { releasable: true };
    // `[`/`ESC[`（D4）：没有最近的真实报告时它保持普通文本
    // （修复前的 Esc+`[` 行为），除非两个字节在同一次读取中到达——
    // 人类两键输入无法做到（F-2）。
    if (body === '[')
      return mouseReportActivityLive() || singleReadHead ? { releasable: true } : undefined;
    return undefined;
  };

  /**
   * 单一失效/RELEASE 入口（F-6）：门控保持按到达顺序
   * 作为普通按键重放（ADR-0007 D5）；旧式保持保留
   * 门控前的静默丢弃。每次失效（包括无关的
   * 协议边界）都汇集到这里；只有被保持报告成功完成
   * 才在不重放的情况下清除它。
   */
  const releaseHeldMouseHead = (): void => {
    if (mouseTailHold === undefined) return;
    if (mouseTailHoldReleasable === true) keys.push(parseKeypress(mouseTailHold));
    clearMouseTailHold();
  };
  /** 硬性截止时间 + 门控大小上限，在每次调用开头检查。 */
  const shouldReleaseHold = (): boolean =>
    mouseTailHold !== undefined &&
    (now - (mouseTailHoldAt ?? 0) > MOUSE_TAIL_HOLD_GRACE_MS ||
      (mouseTailHoldReleasable === true && mouseTailHold.length > MOUSE_HEAD_HOLD_MAX_LENGTH));

  // 硬截止时间 + 大小上限，在每次调用顶部检查——不仅是在
  // 刷新。持续输入会不断取消并重新启动 App 的 50ms 刷新
  // 定时器，因此仅刷新检查在用户输入时可能被饿死：超过
  // 其宽限期随后仍会把迟到的 `;34M`（或纯数字）合并进
  // 幻影报告。门控保持会改为将字节作为普通按键释放
  // 而不是丢弃它们（ADR-0007 D5）；传统保持保留门控前的丢弃。
  if (shouldReleaseHold()) releaseHeldMouseHead();

  // 可变 token 队列：一个以……完成开头的文本 token
  // 当前保持但携带尾随字节的记录会就地拆分——
  // 完成尾部现在被消费，后缀被推回以供
  // 下一次迭代（它本身可能是另一个协议前缀、一个 win32
  // 尾部，或普通键入）。这避免了重新喂给分词器
  // 带已分词字节且存在过期持有预展开缺陷
  // （同一批次中较早的响应/CSI/粘贴可能已清除
  // 在到达尾部形状的文本 token 前保持）。
  const tokenQueue: Array<{ type: 'sequence' | 'text'; value: string }> = [...tokens];

  for (let qi = 0; qi < tokenQueue.length; qi++) {
    const token = tokenQueue[qi]!;
    if (token.type === 'sequence') {
      // 一旦 DCS 引入符 ESC 超时，分词器会发出
      // XTVERSION 尾部作为文本，但其 ST/BEL 终止符作为序列。拼接
      // 该终止符，再将其视为无关按键。单独的 ST
      // 引入符 ESC 本身可能在尾随反斜杠之前超时。
      const heldTail = terminalResponseReattachTail;
      if (
        heldTail !== undefined &&
        heldTail.startsWith('P>|') &&
        mayRecoverTerminalResponseTail &&
        expectedResponseTypes.has('xtversion')
      ) {
        if (token.value === '\x1b' && heldTail.length + 3 <= TERMINAL_RESPONSE_MAX_LENGTH) {
          terminalResponseReattachTail = heldTail + '\x1b';
          win32EscFlushedAt = undefined;
          continue;
        }
        if (token.value === '\x1b\\' || token.value === '\x07') {
          const sequence = '\x1b' + heldTail + token.value;
          const response =
            sequence.length <= TERMINAL_RESPONSE_MAX_LENGTH
              ? parseTerminalResponse(sequence)
              : null;
          if (response?.type === 'xtversion') {
            terminalResponseReattachTail = undefined;
            keys.push({ kind: 'response', sequence, response });
            continue;
          }
        }
      }
      // 持有的片段与其终止符之间的无关序列
      // 证明应答已终止；不要将其与后续输入合并。
      terminalResponseReattachTail = undefined;
      if (token.value === PASTE_START) {
        inPaste = true;
        pasteBuffer = '';
        // 括号粘贴是终端控制的模式：报告字节是
        // 在传输中连续，因此保持的 SGR 前缀的报告已死
        // 一旦粘贴开始。释放它——在……之后到达的迟到 `;34M`
        // 粘贴不能合并成幽灵按下。
        releaseHeldMouseHead();
      } else if (token.value === PASTE_END) {
        // 始终发出粘贴键，即使空粘贴也如此。这允许
        // 供下游处理程序检测空粘贴（例如用于剪贴板
        // macOS 上的图像处理）。粘贴内容可能是空字符串。
        keys.push(createPasteKey(pasteBuffer));
        inPaste = false;
        pasteBuffer = '';
        // 粘贴结束也是终端协议边界——持有的 SGR 前缀
        // 粘贴之前的无法再完成。
        releaseHeldMouseHead();
      } else if (inPaste) {
        // 粘贴内的序列被视为字面文本
        pasteBuffer += token.value;
      } else {
        const win32 = parseWin32KeyEvent(token.value, win32Ctx);
        if (win32 !== undefined) {
          win32InputMode = true;
          // 新的协议记录证明被保留的 SGR 前缀对应报告已失效：
          // 报告字节在线上是连续的，因此任何内容都不得
          // 在报告的各片段之间交错。
          releaseHeldMouseHead();
          // win32-input-mode 记录。null 表示被吞掉的事件（keyup、
          // 单独修饰键、孤立代理项）— 该序列被消费
          // 无论如何，且绝不会到达 VT 按键解析器。
          if (win32 !== null) {
            // 按键通过分解粘贴匹配器：在经典
            // conhost，括号粘贴标记本身会作为按键
            // 记录，且必须在分发前重组。
            for (let i = 0; i < win32.repeat; i++) {
              keys.push(...feedWin32Input(win32Paste, win32Protocol, win32.key));
            }
          }
        } else {
          // 单个完整 token 的固定决策顺序（D6）—— 参见
          // claimProtocolSequence：OSC 8 丢弃（#1178）→ 终端回复
          // (#1177) → 鼠标（SGR 1006 优先，X10 作为遗留的 1000/1002
          // 回退）。此解析器的 SGR 头部片段声明族
          // （#1160/#1120）位于鼠标步骤内部，在完整
          // 认领，且绝不抢先于 OSC 8 或回复。滚轮落
          // 传递给 parseKeypress，后者会将其转换为带有……的滚轮按键
          // 用于基于位置路由的指针坐标。
          const claimed = claimProtocolSequence(token.value);
          if (claimed !== null) {
            // 任何认领 — 丢弃、终端回复或完整鼠标报告 — 都是
            // 协议边界：保持的前缀属于一个更早的、已死的
            // 报告。在它能把下一片段合并到……之前释放它
            // 一个幻影事件。完整报告还会点亮 P2 证据
            // 歧义 `[`/`ESC[` 头部的窗口。
            if (claimed.kind === 'mouse') lastMouseReportAt = now;
            releaseHeldMouseHead();
            keys.push(claimed);
          } else {
            const head = token.value.replace(/^\x1b/, '');
            // F-2 传输证据：`ESC[` 在单次读取中缓冲（参见
            // KeyParseState.mouseHeadSingleRead）授予仅 P1 的认领。
            const singleReadHead =
              token.value === '\x1b[' && prevState.mouseHeadSingleRead === token.value;
            const claim = claimSgrHead(head, singleReadHead);
            if (
              claim !== undefined &&
              (!claim.releasable || head.length <= MOUSE_HEAD_HOLD_MAX_LENGTH)
            ) {
              // 刷新截断的 SGR 头：tokenizer 的刷新发出了
              // 缓冲的头（仍附带 ESC）作为序列 token。它
              // 是报告中途的协议字节，不是按键 —— 剥离 ESC，
              // 保持以等待续接（下方的 text-token 分支
              // 完成它），且绝不使其落入
              // parseKeypress，否则它会泄漏到提示符中。
              // 新头会替换任何过期保持，而不是追加：
              // 新报告的到达证明旧报告的尾部从未
              // 来的（`[<0;18` + `[<64;…` 拼接会解析为垃圾）。
              // F-1：先释放受门控的旧保持，使其字节
              // 既不丢弃，也不排在新头的字节之后。
              releaseHeldMouseHead();
              mouseTailHold = head;
              mouseTailHoldAt = now;
              mouseTailHoldReleasable = claim.releasable;
            } else if (claim !== undefined && claim.releasable) {
              // 超过受门控的 64B 上限：立即释放 — 绝不保持，
              // 绝不丢弃（ADR-0007 D5）。
              releaseHeldMouseHead();
              keys.push(parseKeypress(head));
            } else {
              // 普通按键序列（方向键、功能键、…）— 仍是一个
              // ESC 协议开始，因此被保持的头部报告已失效。F-1：
              // 受门控的保持先按到达顺序释放。
              releaseHeldMouseHead();
              keys.push(parseKeypress(token.value));
            }
          }
        }
      }
    } else if (token.type === 'text') {
      if (inPaste) {
        pasteBuffer += token.value;
      } else if (WIN32_INPUT_TAILS_RE.test(token.value)) {
        // 协议字节——实时 SGR 鼠标报告不能包含它们，因此
        // 保持的前缀的报告已死。在恢复前释放。
        releaseHeldMouseHead();
        terminalResponseReattachTail = undefined;
        // 延迟的 win32-input-mode 续段可能在 App 的……之后到达
        // 转义定时器已刷新其 ESC 前缀。恢复完整的
        // 记录尾部，使其协议字节不泄漏进提示符。
        for (const tail of token.value.match(WIN32_INPUT_TAIL_RE) ?? []) {
          const win32 = parseWin32KeyEvent('\x1b' + tail, win32Ctx);
          if (win32 !== undefined) win32InputMode = true;
          if (win32 !== undefined && win32 !== null) {
            for (let i = 0; i < win32.repeat; i++) {
              keys.push(...feedWin32Input(win32Paste, win32Protocol, win32.key));
            }
          }
        }
      } else if (
        SGR_MOUSE_TAIL_RE.test(token.value) ||
        /^\[M[\x60-\x7f][\x20-\uffff]{2}$/.test(token.value)
      ) {
        // 独立的完整孤儿 SGR/X10 鼠标尾部（仅全屏——
        // 否则鼠标跟踪是关闭的）。繁重的渲染阻塞了事件
        // 循环超过 App 的 50ms 刷新定时器，因此缓冲的 ESC 被刷新
        // 作为单独的 Escape，而延续 `[<btn;col;rowM` 作为
        // 文本到达。用 ESC 前缀重新合成，使滚动事件仍
        // 会触发，而不是泄漏到 prompt 中。虚假的 Escape 是
        // 消失；App.tsx 的 readableLength 检查阻止它。X10 Cb 槽位
        // 被收窄到滚轮范围 [\x60-\x7f]（0x40|modifiers + 32）——
        // 完整的 [\x20-] 范围会匹配像 `[MAX]` 这样批量的键入输入
        // 合并为一次读取并静默将其作为幽灵点击丢弃。
        // 任何更早的保持属于另一个已死的报告：一个完整的
        // 报告的到来证明其尾部从未到达。释放过期的
        // 保持并干净地重新合成此尾部 — 将它们拼接
        // （`ESC + hold + complete tail`）会被解析为垃圾并泄漏
        // 将协议字节作为普通按键写入提示符。
        releaseHeldMouseHead();
        terminalResponseReattachTail = undefined;
        const resynthesized = '\x1b' + token.value;
        const mouse = parseMouseEvent(resynthesized);
        // 真实报告会为歧义头部点亮 P2 证据窗口。
        if (mouse) lastMouseReportAt = now;
        keys.push(mouse ?? parseKeypress(resynthesized));
      } else if (
        mouseTailHold !== undefined &&
        SGR_MOUSE_TAIL_PREFIX_RE.test(mouseTailHold + token.value)
      ) {
        // 保持的前缀完成：被分割报告的尾部最终
        // 到达（SSH 抖动、渲染停滞读取）。重新合成并清除。
        // 如果 token 携带超出完成位置的尾随字节（例如
        // `;34Mabc`——终端将尾部和后续按键批量发送
        // 合并为一次读取），将后缀拆分出来并推回
        // 下一次迭代的 token 队列 — 它本身可能是另一个
        // 协议前缀、win32 尾部或普通输入。前缀
        // 正则（无 $ 锚点）匹配头部的报告；后缀
        // 是其后跟随的内容。
        terminalResponseReattachTail = undefined;
        const combined = mouseTailHold + token.value;
        const m = combined.match(SGR_MOUSE_TAIL_PREFIX_RE)!;
        const reportEnd = m[0].length;
        if (reportEnd < combined.length) {
          const suffix = combined.slice(reportEnd);
          tokenQueue.splice(qi + 1, 0, { type: 'text', value: suffix });
        }
        const resynthesized = '\x1b' + combined.slice(0, reportEnd);
        clearMouseTailHold();
        const mouse = parseMouseEvent(resynthesized);
        // 真实报告会为歧义头部点亮 P2 证据窗口。
        if (mouse) lastMouseReportAt = now;
        keys.push(mouse ?? parseKeypress(resynthesized));
      } else {
        // #1177 终端回复重新附加先运行（决策顺序 D6：
        // 回复先于鼠标）：引导符 ESC 可能已经被
        // 已刷新，因此此文本 token——与任何持有片段拼接——可能
        // 是应答的剩余部分。唯一形状权威
        // （`claimExpectedResponseHead`）决定完整性，而一次声明
        // 既需要匹配预期类型的待处理查询，也需要一个
        // 仍能补全成该类型的形状；其他任何情况都保持
        // token 字面量（AC-3）并丢弃过期片段，而不是
        // 泄漏协议字节。
        const replyCandidate = (terminalResponseReattachTail ?? '') + token.value;
        const claimedResponse = mayRecoverTerminalResponseTail
          ? claimExpectedResponseHead(replyCandidate, expectedResponseTypes)
          : undefined;
        if (claimedResponse) {
          terminalResponseReattachTail = undefined;
          // 完成的回复是一个协议边界：保持的 SGR 头的
          // 报告已失效（与序列 token 回复路径同等标准）。
          releaseHeldMouseHead();
          keys.push({
            kind: 'response',
            sequence: '\x1b' + replyCandidate.slice(0, claimedResponse.consumed),
            response: claimedResponse.response,
          });
          // 完成回复之外的尾随字节是普通输入
          // （终端将尾部与下一次按键批量发送）。
          const suffix = replyCandidate.slice(claimedResponse.consumed);
          if (suffix) tokenQueue.splice(qi + 1, 0, { type: 'text', value: suffix });
        } else {
          const replyStillOpen =
            mayRecoverTerminalResponseTail &&
            replyCandidate.length <= TERMINAL_RESPONSE_MAX_LENGTH &&
            expectsResponseType('\x1b' + replyCandidate, expectedResponseTypes);
          const freshReplyPrefix =
            mayRecoverTerminalResponseTail &&
            token.value.length <= TERMINAL_RESPONSE_MAX_LENGTH &&
            expectsResponseType('\x1b' + token.value, expectedResponseTypes);
          if (replyStillOpen) {
            // 仍是打开的预期回复前缀 — 保持它到下一次
            // 调用。回复的形状证明任何保持的鼠标报告已死，因此
            // 在认领应答前释放旧的鼠标保持。
            releaseHeldMouseHead();
            terminalResponseReattachTail = replyCandidate;
          } else if (freshReplyPrefix) {
            // 保持的片段（若有）无法补全；丢弃它并
            // 让新字节有机会自行开启回复前缀。
            // 再次，应答认领会释放任何旧的鼠标保持。
            releaseHeldMouseHead();
            terminalResponseReattachTail = token.value;
          } else {
            // SGR 头族：认领新的头、扩展活动保持，或
            // 让普通文本通过。`claimSgrHead` 将形状与
            // 证据；只有当 `hold + token` 仍是……时保持才存活
            // 合法头部前缀（SGR_MOUSE_HEAD_PREFIX_RE，语法锁定到
            // SGR_MOUSE_RE），因此无法继续它的文本证明所保持的
            // 报告已终止。
            terminalResponseReattachTail = undefined;
            const combined = (mouseTailHold ?? '') + token.value;
            const claim = claimSgrHead(token.value);
            const canExtend =
              mouseTailHold !== undefined && SGR_MOUSE_HEAD_PREFIX_RE.test(combined);
            if (
              canExtend &&
              (mouseTailHoldReleasable !== true || combined.length <= MOUSE_HEAD_HOLD_MAX_LENGTH)
            ) {
              // 延续（裸 `[` 后的 `<`，……后的数字/分号
              // `[<`）：保留首次捕获的截止时间 —— 刷新不得
              // 续期它。
              mouseTailHold = combined;
            } else if (
              claim !== undefined &&
              (!claim.releasable || token.value.length <= MOUSE_HEAD_HOLD_MAX_LENGTH)
            ) {
              // 作为文本 token 到达的不完整 SGR 头（ConPTY/SSH
              // 在序列中途拆分报告，而刷新定时器已
              // 释放了缓冲的 ESC 前缀）：将其保持到下一个
              // 块，而不是将协议字节泄漏到提示中。一个
              // 新头会替换任何陈旧保持 —— 两个报告绝不
              // 拼接 —— 因此截止时间从此捕获重新开始。
              // F-1：先释放受门控的旧保持，使其字节
              // 按到达顺序重放，而非丢弃。
              releaseHeldMouseHead();
              mouseTailHold = token.value;
              mouseTailHoldAt = now;
              mouseTailHoldReleasable = claim.releasable;
            } else {
              // 打开的报告中止（无法继续它的文本）或
              // 超过受门控的 64B 上限：受门控的保持会释放其
              // 按到达顺序排列字节（ADR-0007 D5），确保没有用户输入被
              // 丢弃；旧式保持保留门控前的静默丢弃。
              // 此 token 随后作为普通输入透传。
              releaseHeldMouseHead();
              keys.push(parseKeypress(token.value));
            }
          }
        }
      }
    }
  }

  // 在处理 token 之后检查尾部缓冲区：本次读取可能
  // 进入了字面粘贴，或解码了第一条 win32 记录。发出
  // token 结束了旧序列，因此新前缀获得自己的截止时间。
  if (tokens.length > 0) win32InputStartedAt = undefined;
  if (isRecordPrefix(tokenizer.buffer())) {
    if (tokenizer.buffer().length > WIN32_INPUT_MAX_LENGTH) {
      tokenizer.reset();
      win32InputStartedAt = undefined;
    } else {
      win32InputStartedAt ??= now;
    }
  } else {
    win32InputStartedAt = undefined;
  }

  // 若正在刷新且仍处于粘贴模式，输出已有内容
  if (isFlush && inPaste && pasteBuffer) {
    keys.push(createPasteKey(pasteBuffer));
    inPaste = false;
    pasteBuffer = '';
  }

  // 分解式 win32 粘贴的刷新处理：粘贴中途（激活）时
  // 静默超时意味着粘贴流已结束——用已收集的内容收尾
  // （与上方 VT IN_PASTE 刷新对应；截断的结尾
  // 标记不得使匹配器搁浅并吞掉之后所有输入）。在外部
  // 粘贴，释放所有持有的标记前缀键（例如单独的 Escape）。
  // 延迟的记录刷新不得拆分这些更高层的匹配器。
  if (isFlush && !deferFlush && win32Paste.active) {
    let content = win32Paste.buffer;
    for (const k of win32Paste.held) content += win32RecordChar(k) ?? '';
    // 像结束标记路径一样由按键记录组装，因此负载
    // 解码器获得相同的来源信息。
    keys.push(createPasteKey(content, true, win32Paste.carriageReturnBreaks));
    win32Paste.active = false;
    win32Paste.buffer = '';
    win32Paste.held = [];
    win32Paste.matched = 0;
    win32Paste.lastWasCarriageReturn = false;
    win32Paste.carriageReturnBreaks = [];
  } else if (isFlush && !deferFlush && win32Paste.held.length > 0) {
    keys.push(...win32Paste.held);
    win32Paste.held = [];
    win32Paste.matched = 0;
    win32Paste.lastWasCarriageReturn = false;
    win32Paste.carriageReturnBreaks = [];
  }

  // 静默超时会结束合成的协议候选。不完整的鼠标
  // 报告是终端输入，绝不能变成提示文本；其他保留的
  // 输入（单独的 Escape 或未知的 CSI 序列）仍是普通按键。
  if (isFlush && !deferFlush && win32Protocol.held.length > 0) {
    const isMouseCandidate =
      win32Protocol.sequence.startsWith('\x1b[<') || win32Protocol.sequence.startsWith('\x1b[M');
    if (!isMouseCandidate) keys.push(...win32Protocol.held);
    win32Protocol.held = [];
    win32Protocol.sequence = '';
  }

  // 从未完成的被保持 SGR 鼠标头会在截止检查中过期
  // 在此次调用顶部 — 刷新时和普通输入时都一样
  // （持续输入会饿死仅刷新检查）。受门控的保持会在
  // 那里的普通按键（ADR-0007 D5：延迟但绝不丢弃）；旧式
  // 特定形状的保持保留门控前的静默丢弃。不尝试部分恢复
  // 坐标——使用猜测终止符的鼠标事件
  // 会分发幽灵点击。

  // 回复前缀保持仅在分词器仍保留……时存在
  // 回复形态前缀：完成、释放或重置都会结束它，因此
  // 下一个保持捕获其自身的首次捕获截止时间。
  if (terminalResponseHoldAt !== undefined && !isResponsePrefix(tokenizer.buffer())) {
    terminalResponseHoldAt = undefined;
  }

  // 真正的孤立 Escape 刷新——作为独立按键发出的 Escape，而非 ESC
  // 缓冲序列的引导符。只有它能开启 #796 的重新附加
  // 窗口；仅有窗口不是证据（D1），而直接调用方若
  // 从不注入来源则保持变更前行为。
  const escapeFlushedNow =
    isFlush &&
    keys.some((key) => key.kind === 'key' && key.name === 'escape' && key.sequence === '\x1b');
  // 一次新的单独 Escape 刷新会开启一个新窗口：针对……保持的片段
  // 旧的那个不能成为其引导符刚到来的回复的一部分。
  if (escapeFlushedNow) terminalResponseReattachTail = undefined;

  // 构建新状态
  const newState: KeyParseState = {
    mode: inPaste ? 'IN_PASTE' : 'NORMAL',
    // App.tsx 在 `incomplete` 非空时武装其刷新定时器。该
    // 分词器在那里只报告原始字节，因此粘贴匹配器持有（一个
    // 标记前缀正在进行，或粘贴处于活动状态）设置哨兵以获取
    // 同样的 50ms 释放——单独的 Escape 保持与 VT 模式一样灵敏。
    // 被保留的鼠标前缀走同一机制，因此其宽限窗口
    // 实际打开。
    incomplete:
      tokenizer.buffer() ||
      (win32Paste.held.length > 0 ||
      win32Paste.active ||
      win32Protocol.held.length > 0 ||
      mouseTailHold !== undefined
        ? '\x1b'
        : ''),
    pasteBuffer,
    // 宿主门控随之携带：App 在……时用此对象替换其状态
    // 每次读取，且在整个会话期间必须保持关闭。
    win32Capable: prevState.win32Capable,
    // 查询证据也采用相同的主机注入契约：此处只读，
    // 由 App 在每次输入调用时重新注入，因此永不过期。
    terminalExpectedResponseTypes: prevState.terminalExpectedResponseTypes,
    win32InputMode,
    win32InputStartedAt,
    win32EscFlushedAt,
    win32HighSurrogate: win32Ctx.high,
    win32AltHighSurrogate: win32Ctx.altHigh,
    win32Paste,
    win32Protocol,
    // 宿主闸门也随行：App 用此……替换其状态
    // 对象在每次读取时，并在每次调用时重新注入最新证据。
    mouseReportingActive: prevState.mouseReportingActive,
    lastMouseReportAt,
    mouseTailHold,
    mouseTailHoldAt,
    mouseTailHoldReleasable,
    // 解析器内部的传输证据：由缓冲了该……的读取设置
    // 头部，由下一次调用消费（发出 `ESC[` 的刷新），然后
    // 被清除，因为该调用不提供任何输入。
    mouseHeadSingleRead,
    terminalResponseHoldAt,
    terminalResponseReattachTail,
    // 新的孤立 Escape 刷新会重新武装窗口；否则携带的
    // 戳记保持其打开（参见上方的 carryTailAfterEscFlush）。
    terminalResponseTailAfterEscFlushAt: escapeFlushedNow ? Date.now() : carryTailAfterEscFlush,
    _tokenizer: tokenizer,
  };

  return [keys, newState];
}

const keyName: Record<string, string> = {
  /* xterm/gnome ESC O letter */
  OP: 'f1',
  OQ: 'f2',
  OR: 'f3',
  OS: 'f4',
  /* 应用小键盘模式（小键盘数字 0-9） */
  Op: '0',
  Oq: '1',
  Or: '2',
  Os: '3',
  Ot: '4',
  Ou: '5',
  Ov: '6',
  Ow: '7',
  Ox: '8',
  Oy: '9',
  /* 应用小键盘模式（小键盘运算符） */
  Oj: '*',
  Ok: '+',
  Ol: ',',
  Om: '-',
  On: '.',
  Oo: '/',
  OM: 'return',
  /* xterm/rxvt ESC [ number ~ */
  '[11~': 'f1',
  '[12~': 'f2',
  '[13~': 'f3',
  '[14~': 'f4',
  /* 来自 Cygwin，用于 libuv */
  '[[A': 'f1',
  '[[B': 'f2',
  '[[C': 'f3',
  '[[D': 'f4',
  '[[E': 'f5',
  /* 通用 */
  '[15~': 'f5',
  '[17~': 'f6',
  '[18~': 'f7',
  '[19~': 'f8',
  '[20~': 'f9',
  '[21~': 'f10',
  '[23~': 'f11',
  '[24~': 'f12',
  /* xterm ESC [ letter */
  '[A': 'up',
  '[B': 'down',
  '[C': 'right',
  '[D': 'left',
  '[E': 'clear',
  '[F': 'end',
  '[H': 'home',
  /* xterm/gnome ESC O letter */
  OA: 'up',
  OB: 'down',
  OC: 'right',
  OD: 'left',
  OE: 'clear',
  OF: 'end',
  OH: 'home',
  /* xterm/rxvt ESC [ number ~ */
  '[1~': 'home',
  '[2~': 'insert',
  '[3~': 'delete',
  '[4~': 'end',
  '[5~': 'pageup',
  '[6~': 'pagedown',
  /* putty */
  '[[5~': 'pageup',
  '[[6~': 'pagedown',
  /* rxvt */
  '[7~': 'home',
  '[8~': 'end',
  /* 带修饰键的 rxvt 按键 */
  '[a': 'up',
  '[b': 'down',
  '[c': 'right',
  '[d': 'left',
  '[e': 'clear',

  '[2$': 'insert',
  '[3$': 'delete',
  '[5$': 'pageup',
  '[6$': 'pagedown',
  '[7$': 'home',
  '[8$': 'end',

  Oa: 'up',
  Ob: 'down',
  Oc: 'right',
  Od: 'left',
  Oe: 'clear',

  '[2^': 'insert',
  '[3^': 'delete',
  '[5^': 'pageup',
  '[6^': 'pagedown',
  '[7^': 'home',
  '[8^': 'end',
  /* 杂项 */
  '[Z': 'tab',
};

/**
 * 永不产生可打印输入的键名（功能键、导航键、
 * 修饰键、鼠标），用于过滤解析后的按键。
 */
export const nonAlphanumericKeys = [
  // 过滤掉单字符值（数字、小键盘运算符），因为
  // 那些是应产生输入的可打印字符
  ...Object.values(keyName).filter((v) => v.length > 1),
  // escape 和 backspace 在 parseKeypress 中直接赋值（不通过
  // keyName 映射），因此上面的展开会漏掉它们。没有这些，ctrl+escape
  // 通过 Kitty/modifyOtherKeys 会把字面词 "escape" 泄漏为输入文本
  // （input-event.ts:58 在设置 ctrl 时赋值 keypress.name）。
  'escape',
  'backspace',
  'wheelup',
  'wheeldown',
  'wheelleft',
  'wheelright',
  'mouse',
];

const isShiftKey = (code: string): boolean => {
  return ['[a', '[b', '[c', '[d', '[e', '[2$', '[3$', '[5$', '[6$', '[7$', '[8$', '[Z'].includes(
    code,
  );
};

const isCtrlKey = (code: string): boolean => {
  return ['Oa', 'Ob', 'Oc', 'Od', 'Oe', '[2^', '[3^', '[5^', '[6^', '[7^', '[8^'].includes(code);
};

/**
 * 将 XTerm 风格的修饰键值解码为各个标志。
 * 修饰键编码：1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0) + (super ? 8 : 0)
 *
 * 注意：这里的 `meta` 表示 Alt/Option（第 2 位）。`super` 是独立的
 * 修饰键（第 8 位，即 macOS 上的 Cmd / Win 键）。大多数旧式终端
 * 序列无法表达 super——它只能通过 kitty 键盘
 * 协议（CSI u）或 xterm modifyOtherKeys 到达。
 */
function decodeModifier(modifier: number): {
  shift: boolean;
  meta: boolean;
  ctrl: boolean;
  super: boolean;
} {
  const m = modifier - 1;
  return {
    shift: !!(m & 1),
    meta: !!(m & 2),
    ctrl: !!(m & 4),
    super: !!(m & 8),
  };
}

/**
 * 将 keycode 映射为 modifyOtherKeys/CSI u 序列的键名。
 * 同时处理 ASCII keycode 与 Kitty 键盘协议功能键。
 *
 * 小键盘码点来自 Unicode 私用区，定义见：
 * https://sw.kovidgoyal.net/kitty/keyboard-protocol/#functional-key-definitions
 */
function keycodeToName(keycode: number): string | undefined {
  switch (keycode) {
    case 9:
      return 'tab';
    case 13:
      return 'return';
    case 27:
      return 'escape';
    case 32:
      return 'space';
    case 127:
      return 'backspace';
    // Kitty 键盘协议小键盘按键（KP_0 到 KP_9）
    case 57399:
      return '0';
    case 57400:
      return '1';
    case 57401:
      return '2';
    case 57402:
      return '3';
    case 57403:
      return '4';
    case 57404:
      return '5';
    case 57405:
      return '6';
    case 57406:
      return '7';
    case 57407:
      return '8';
    case 57408:
      return '9';
    case 57409: // KP_DECIMAL
      return '.';
    case 57410: // KP_DIVIDE
      return '/';
    case 57411: // KP_MULTIPLY
      return '*';
    case 57412: // KP_SUBTRACT
      return '-';
    case 57413: // KP_ADD
      return '+';
    case 57414: // KP_ENTER
      return 'return';
    case 57415: // KP_EQUAL
      return '=';
    case 57416: // KP_SEPARATOR
      return ',';
    // Kitty 键盘协议小键盘导航。没有这些，启用
    // 协议会把小键盘的方向/home/end 键区变成未定义的名称
    // 没有任何按键绑定（也没有滚动或列表导航）可以匹配。
    case 57417: // KP_LEFT
      return 'left';
    case 57418: // KP_RIGHT
      return 'right';
    case 57419: // KP_UP
      return 'up';
    case 57420: // KP_DOWN
      return 'down';
    case 57421: // KP_PAGE_UP
      return 'pageup';
    case 57422: // KP_PAGE_DOWN
      return 'pagedown';
    case 57423: // KP_HOME
      return 'home';
    case 57424: // KP_END
      return 'end';
    case 57425: // KP_INSERT
      return 'insert';
    case 57426: // KP_DELETE
      return 'delete';
    default:
      // 可打印 ASCII 字符
      if (keycode >= 32 && keycode <= 126) {
        return String.fromCharCode(keycode).toLowerCase();
      }
      return undefined;
  }
}

/**
 * 解析后的用户按键或粘贴：键名、修饰键标志、原始
 * 转义序列，以及输入是否经由 bracketed paste 到达。
 */
export type ParsedKey = {
  kind: 'key';
  fn: boolean;
  name: string | undefined;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  option: boolean;
  super: boolean;
  sequence: string | undefined;
  raw: string | undefined;
  code?: string;
  isPasted: boolean;
  /**
   * 滚轮键的指针列（0 起始）——SGR/X10 滚轮序列
   * 携带滚轮事件发生的位置。非滚轮键
   * 为 undefined。
   */
  mouseCol?: number;
  /** 滚轮按键的指针行（0 索引）。参见 mouseCol。 */
  mouseRow?: number;
  /** 用于滚轮修饰键和方向的原始 SGR/X10 按钮字节。 */
  mouseButton?: number;
};

/** 从输入流中解析出的终端响应序列（DECRPM、DA1、OSC 回复等）。
 *  不是用户输入——使用方应将其分发
 *  给响应处理程序。 */
type ParsedResponse = {
  kind: 'response';
  /** 原始转义序列字节，用于调试/日志 */
  sequence: string;
  response: TerminalResponse;
};

/** 带坐标的 SGR 鼠标事件。为点击、拖动和释放而发出
 *  （滚轮事件仍为 ParsedKey）。col/row 从终端序列起 1 索引
 *  （CSI < btn;col;row M/m）。 */
export type ParsedMouse = {
  kind: 'mouse';
  /** 原始 SGR 按钮码。低 2 位 = 按钮（0=左，1=中，2=右），
   *  第 5 位（0x20）= 拖拽/移动，第 6 位（0x40）= 滚轮。 */
  button: number;
  /** M 终止符为 'press'，m 终止符为 'release' */
  action: 'press' | 'release';
  /** 从 1 开始索引的列（来自终端） */
  col: number;
  /** 从 1 开始索引的行（来自终端） */
  row: number;
  sequence: string;
};

/** 输入解析器可能产生的一切：用户按键/粘贴、
 *  鼠标点击/拖拽事件，或对我们所发查询的终端响应。 */
export type ParsedInput = ParsedKey | ParsedMouse | ParsedResponse;

/**
 * 将 SGR 鼠标事件序列解析为 ParsedMouse；若不是
 * 鼠标事件或为滚轮事件则返回 null（滚轮保留为 ParsedKey 供
 * 键绑定系统使用）。按钮位 0x40 = 滚轮，位 0x20 = 拖动/移动。
 */
function parseMouseEvent(s: string): ParsedMouse | null {
  const match = SGR_MOUSE_RE.exec(s);
  if (!match) return null;
  const button = parseInt(match[1]!, 10);
  // 滚轮事件（第 6 位置位，低位 0/1 表示上/下）保持为 ParsedKey
  // 以便键位绑定系统可以将它们路由到滚动处理器。
  if ((button & 0x40) !== 0) return null;
  return {
    kind: 'mouse',
    button,
    action: match[4] === 'M' ? 'press' : 'release',
    col: parseInt(match[2]!, 10),
    row: parseInt(match[3]!, 10),
    sequence: s,
  };
}

/**
 * 解析 X10 鼠标序列（CSI M + Cb/Cx/Cy 原始字节，各 +32）为
 * ParsedMouse，其他内容返回 null。服务于遵守
 * DECSET 1000/1002 但忽略 1006（SGR）的终端：点击和按键拖拽
 * 成为真正的 ParsedMouse 事件，因此文本选择在那里也能工作。
 *
 * 经典 X10 以相同的 `M` 帧格式、Cb 低位 3 报告释放；
 * 它无法识别释放的是哪个按钮，但 App 可将其与其
 * 活动的左键选择/拖拽会话配对。无按键悬停无法表示，
 * 因此悬停仅支持 SGR。滚轮返回 null（parseKeypress 的滚轮分支
 * 会将其转为带坐标的按键）。
 */
function parseX10MouseEvent(s: string): ParsedMouse | null {
  if (s.length !== 6 || !s.startsWith('\x1b[M')) return null;
  const button = s.charCodeAt(3) - 32;
  // 滚轮（第 6 位）→ 按键路径。低 3 位无移动是经典的
  // X10 释放码（按钮身份不可用，配对在 App 中进行）。
  if ((button & 0x40) !== 0) return null;
  const release = (button & 0x03) === 3 && (button & 0x20) === 0;
  return {
    kind: 'mouse',
    button,
    action: release ? 'release' : 'press',
    // X10 坐标与 SGR 一样从 1 开始索引（charCode - 32）。
    col: s.charCodeAt(4) - 32,
    row: s.charCodeAt(5) - 32,
    sequence: s,
  };
}

function parseKeypress(s: string = ''): ParsedKey {
  let parts;

  const key: ParsedKey = {
    kind: 'key',
    name: '',
    fn: false,
    ctrl: false,
    meta: false,
    shift: false,
    option: false,
    super: false,
    sequence: s,
    raw: s,
    isPasted: false,
  };

  key.sequence = key.sequence || s || key.name;

  // 处理 CSI u（kitty 键盘协议）：ESC [ codepoint [; modifier] u
  // 示例：ESC[13;2u = Shift+Enter，ESC[27u = Escape（无修饰键）
  let match: RegExpExecArray | null;
  if ((match = CSI_U_RE.exec(s))) {
    const codepoint = parseInt(match[1]!, 10);
    // 缺少 Modifier 时默认为 1（无修饰键）
    const modifier = match[2] ? parseInt(match[2], 10) : 1;
    const mods = decodeModifier(modifier);
    const name = keycodeToName(codepoint);
    return {
      kind: 'key',
      name,
      fn: false,
      ctrl: mods.ctrl,
      meta: mods.meta,
      shift: mods.shift,
      option: false,
      super: mods.super,
      sequence: s,
      raw: s,
      isPasted: false,
    };
  }

  // 处理 xterm modifyOtherKeys：ESC [ 27 ; modifier ; keycode ~
  // 必须在 FN_KEY_RE 之前运行——FN_KEY_RE 在 ~ 之前只允许 2 个参数，而
  // 若部分匹配，会把尾部留作垃圾。
  if ((match = MODIFY_OTHER_KEYS_RE.exec(s))) {
    const mods = decodeModifier(parseInt(match[1]!, 10));
    const name = keycodeToName(parseInt(match[2]!, 10));
    return {
      kind: 'key',
      name,
      fn: false,
      ctrl: mods.ctrl,
      meta: mods.meta,
      shift: mods.shift,
      option: false,
      super: mods.super,
      sequence: s,
      raw: s,
      isPasted: false,
    };
  }

  // SGR 鼠标滚轮事件。点击/拖动/释放事件由
  // 早先由 parseMouseEvent 处理并作为 ParsedMouse 发出，因此它们
  // 永不到达这里。用 0x43（位 6+1+0）掩码检查滚轮标志
  // + 方向，同时忽略修饰键位（Shift=0x04、Meta=0x08、
  // Ctrl=0x10）——带修饰键的滚轮事件（例如 Ctrl+scroll、button=80）
  // 仍应识别为 wheelup/wheeldown。
  //
  // SGR 序列携带指针位置（CSI < btn;col;row M）——
  // 保留在 ParsedKey 上（mouseCol/mouseRow，0 索引），以便滚轮
  // 路由可以命中测试指针下的 ScrollBox，而不是
  // 滚动硬编码目标。按钮 66/67 是水平滚轮
  // （wheelleft/wheelright）；保留为带坐标的按键供未来消费者使用。
  if ((match = SGR_MOUSE_RE.exec(s))) {
    const button = parseInt(match[1]!, 10);
    const col = parseInt(match[2]!, 10) - 1;
    const row = parseInt(match[3]!, 10) - 1;
    const dir = button & 0x43;
    if (dir === 0x40) return createWheelKey(s, 'wheelup', col, row, button);
    if (dir === 0x41) return createWheelKey(s, 'wheeldown', col, row, button);
    if (dir === 0x42) return createWheelKey(s, 'wheelleft', col, row, button);
    if (dir === 0x43) return createWheelKey(s, 'wheelright', col, row, button);
    // 不应到达这里（parseMouseEvent 会捕获非滚轮），但稳妥起见
    return createNavKey(s, 'mouse', false);
  }

  // X10 鼠标：CSI M + 3 个原始字节（Cb+32, Cx+32, Cy+32）。那些终端
  // 忽略 DECSET 1006（SGR）但遵循 1000/1002 的终端会发出这种传统编码。
  // 按钮位与 SGR 一致：0x40 = 滚轮，低位 = 方向，0x20 = 拖拽。
  // 滚轮事件变成滚轮按键（带坐标，与 SGR 相同）；点击和
  // 拖动以及通用的低 3 位释放变成 ParsedMouse，因此仅 X10
  // 终端获得选择和点击/拖动完成支持。
  if (s.length === 6 && s.startsWith('\x1b[M')) {
    const button = s.charCodeAt(3) - 32;
    const col = s.charCodeAt(4) - 32 - 1;
    const row = s.charCodeAt(5) - 32 - 1;
    const dir = button & 0x43;
    if (dir === 0x40) return createWheelKey(s, 'wheelup', col, row, button);
    if (dir === 0x41) return createWheelKey(s, 'wheeldown', col, row, button);
    if (dir === 0x42) return createWheelKey(s, 'wheelleft', col, row, button);
    if (dir === 0x43) return createWheelKey(s, 'wheelright', col, row, button);
    // 非滚轮的 X10 点击/拖拽由 parseX10MouseEvent 在……中拦截
    // 在运行此函数前由 parseMultipleKeypresses 处理；到达这里意味着
    // 某条刷新路径绕过了它（无按键移动且没有拖动位——X10
    // 悬停，不支持）。像以前一样吞掉。
    return createNavKey(s, 'mouse', false);
  }

  if (s === '\r') {
    key.raw = undefined;
    key.name = 'return';
  } else if (s === '\x1b\r' || s === '\x1b\n') {
    // 在不支持扩展按键报告的终端上的 Option+Enter（Terminal.app、
    // 默认 macOS 终端）在开启 "Use Option as Meta" 时会发送 ESC CR——
    // 分词器会将 CR 作为文本透传，因为它不是 ESC 终止
    // 字节，因此这对内容作为一个块到达此处（issue #110）。
    key.raw = undefined;
    key.name = 'return';
    key.meta = true;
  } else if (s === '\n') {
    key.name = 'enter';
  } else if (s === '\t') {
    key.name = 'tab';
  } else if (s === '\b' || s === '\x1b\b') {
    key.name = 'backspace';
    key.meta = s.charAt(0) === '\x1b';
  } else if (s === '\x7f' || s === '\x1b\x7f') {
    key.name = 'backspace';
    key.meta = s.charAt(0) === '\x1b';
  } else if (s === '\x1b' || s === '\x1b\x1b') {
    key.name = 'escape';
    key.meta = s.length === 2;
  } else if (s === ' ' || s === '\x1b ') {
    key.name = 'space';
    key.meta = s.length === 2;
  } else if (s === '\x1f') {
    key.name = '_';
    key.ctrl = true;
  } else if (s <= '\x1a' && s.length === 1) {
    key.name = String.fromCharCode(s.charCodeAt(0) + 'a'.charCodeAt(0) - 1);
    key.ctrl = true;
  } else if (s.length === 1 && s >= '0' && s <= '9') {
    key.name = 'number';
  } else if (s.length === 1 && s >= 'a' && s <= 'z') {
    key.name = s;
  } else if (s.length === 1 && s >= 'A' && s <= 'Z') {
    key.name = s.toLowerCase();
    key.shift = true;
  } else if ((parts = META_KEY_CODE_RE.exec(s))) {
    key.meta = true;
    key.shift = /^[A-Z]$/.test(parts[1]!);
  } else if ((parts = FN_KEY_RE.exec(s))) {
    const segs = [...s];

    if (segs[0] === '\u001b' && segs[1] === '\u001b') {
      key.option = true;
    }

    const code = [parts[1], parts[2], parts[4], parts[6]].filter(Boolean).join('');

    const modifier = ((parts[3] || parts[5] || 1) as number) - 1;

    key.ctrl = !!(modifier & 4);
    key.meta = !!(modifier & 2);
    key.super = !!(modifier & 8);
    key.shift = !!(modifier & 1);
    key.code = code;

    key.name = keyName[code];
    key.shift = isShiftKey(code) || key.shift;
    key.ctrl = isCtrlKey(code) || key.ctrl;
  }

  // 处于自然文本编辑模式的 iTerm
  if (key.raw === '\x1Bb') {
    key.meta = true;
    key.name = 'left';
  } else if (key.raw === '\x1Bf') {
    key.meta = true;
    key.name = 'right';
  }

  switch (s) {
    case '\u001b[1~':
      return createNavKey(s, 'home', false);
    case '\u001b[4~':
      return createNavKey(s, 'end', false);
    case '\u001b[5~':
      return createNavKey(s, 'pageup', false);
    case '\u001b[6~':
      return createNavKey(s, 'pagedown', false);
    case '\u001b[1;5D':
      return createNavKey(s, 'left', true);
    case '\u001b[1;5C':
      return createNavKey(s, 'right', true);
  }

  if (!key.name && !key.code && COMPLETE_CSI_RE.test(s)) {
    key.code = s.slice(1);
  }

  return key;
}

function createNavKey(s: string, name: string, ctrl: boolean): ParsedKey {
  return {
    kind: 'key',
    name,
    ctrl,
    meta: false,
    shift: false,
    option: false,
    super: false,
    fn: false,
    sequence: s,
    raw: s,
    isPasted: false,
  };
}

/**
 * 构建滚轮 ParsedKey，保留来自协议按钮字节的指针位置和
 * 修饰位（Shift=0x04、Meta/Alt=0x08、
 * Ctrl=0x10——与 decodeModifier 文档中的位布局相同）。
 */
function createWheelKey(
  s: string,
  name: string,
  col: number,
  row: number,
  button: number,
): ParsedKey {
  return {
    kind: 'key',
    name,
    ctrl: (button & 0x10) !== 0,
    meta: (button & 0x08) !== 0,
    shift: (button & 0x04) !== 0,
    option: false,
    super: false,
    fn: false,
    sequence: s,
    raw: s,
    isPasted: false,
    mouseCol: col,
    mouseRow: row,
    mouseButton: button,
  };
}
