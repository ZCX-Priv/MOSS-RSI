// UI/TUI/scripts/pty-smoke.mjs
// TUI 终端回归夹具：在真实 PTY 里启动 TUI，抓屏幕断言「输入框 / 状态栏 /
// resize 自适应 / 退出」，专治只有人肉才能发现的壳体问题。
//
// 为什么需要它：这三类缺陷都只在终端里出现——
//   1. 插件对话框的空实现返回 idle 快照，Chat 判定「对话框接管输入槽」，
//      PromptInput 整行返回 null（没有发送框，但状态栏还在）；
//   2. 入口没有 AlternateScreen，inline 模式每次 resize 都把整帧推进
//      scrollback（拖动放大即卡死）；
//   3. 矮屏（约 32 行）下落地页输入卡片被 Yoga 压成 2 行（输入行消失）。
//
// 断言口径：全屏布局下帧高 = 终端行数、输入簇贴住底边；每次 resize 后
// 断言「进程存活 + 输入框仍在屏 + 帧底贴底 + 无行越界」。注意 ConPTY 会
// 自行消费 alt-screen 切换序列，所以不能靠输出里是否出现 ?1049h 判断，
// 只能看布局结果。
//
// 用法（需要 Bun >= 1.2 的 PTY 与 @xterm/headless）：
//   bun run UI/TUI/scripts/pty-smoke.mjs
//   MOSS_SMOKE_ROWS=40 MOSS_SMOKE_COLS=140 bun run UI/TUI/scripts/pty-smoke.mjs
//   MOSS_SMOKE_SESSION=<会话 id> bun run UI/TUI/scripts/pty-smoke.mjs
//     —— 额外恢复该历史会话，断言「强制整帧重绘前后屏幕一致」（残留单元格回归）。
//
// 字形口径：夹具强制 MOSS_TUI_GLYPHS=ascii，屏幕上不允许出现富字形
// （Windows 字体缺字形的 dingbat/emoji/braille 会画成豆腐块并把整行推歪）。
//
// 退出码：0 全部通过；1 断言失败（附屏幕快照）；2 BLOCKED（后端未运行 /
// 构建产物缺失，属于环境问题，不是被测代码失败）。
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const ENTRY = resolve(REPO_ROOT, 'dist', 'tui', 'index.mjs');

// @xterm/headless 是仓库根依赖（CJS），从本脚本的 ESM 环境里按根 package.json 解析。
const require = createRequire(join(REPO_ROOT, 'package.json'));
const { Terminal } = require('@xterm/headless');

const BOOT_COLS = Number(process.env.MOSS_SMOKE_COLS ?? 120);
const BOOT_ROWS = Number(process.env.MOSS_SMOKE_ROWS ?? 32);
/** 首帧 + 通道就绪（probe：models/skills 已拉取）的等待上限。 */
const BOOT_TIMEOUT_MS = 20_000;

/** 失败计数：所有断言都跑完再统一退出，便于一次看到全部问题。 */
let failures = 0;
let checks = 0;

/**
 * 读 MOSS 数据目录（MOSS_DATA_DIR 覆盖，默认 ~/.moss）。
 * @returns 数据目录绝对路径。
 */
function mossDataDir() {
  const override = process.env.MOSS_DATA_DIR?.trim();
  return override ? override : join(homedir(), '.moss');
}

/**
 * 找到可用的后端地址：moss.pid 的端口优先，其次配置端口 7766。
 * @returns {Promise<string | null>} 健康检查通过的 baseUrl，找不到返回 null。
 */
async function findBackend() {
  const candidates = [];
  try {
    const pid = JSON.parse(readFileSync(join(mossDataDir(), 'moss.pid'), 'utf8'));
    if (Number.isInteger(pid?.port) && pid.port > 0) candidates.push(pid.port);
  } catch {
    // 没有 pid 文件：走配置端口
  }
  candidates.push(7766);
  for (const port of [...new Set(candidates)]) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (response.ok) return `http://127.0.0.1:${port}`;
    } catch {
      // 下一个候选
    }
  }
  return null;
}

/**
 * 一个 PTY 会话：子进程输出同时喂给 headless 终端，读屏即读这个终端。
 * @param {string} api - 后端 baseUrl。
 * @param {readonly string[]} extraArgs - 附加命令行参数。
 * @returns {{ p: any, term: any }}
 */
function spawnTui(api, extraArgs) {
  const term = new Terminal({
    cols: BOOT_COLS,
    rows: BOOT_ROWS,
    allowProposedApi: true,
    scrollback: 2000,
  });
  // 与 bin/moss.js 的启动方式保持一致：用 node 跑构建产物（不是 bun），
  // 否则夹具验证的运行时与用户实际运行的运行时不是同一个。
  const runtime = process.env.MOSS_SMOKE_RUNTIME?.trim() || 'node';
  const p = Bun.spawn({
    cmd: [runtime, ENTRY, '--api', api, ...extraArgs],
    cwd: REPO_ROOT,
    // 强制 ASCII 字形档：夹具断言的就是 Windows 默认档（无豆腐块），
    // 富字形档的回归由 --selftest / 手工核对覆盖。
    env: { ...process.env, TERM: 'xterm-256color', MOSS_TUI_GLYPHS: 'ascii' },
    terminal: {
      cols: BOOT_COLS,
      rows: BOOT_ROWS,
      data(_t, data) {
        term.write(data);
      },
    },
  });
  return { p, term };
}

/**
 * 当前视口的非空屏幕行（去尾部空格）。
 * @param {any} term - headless 终端。
 * @returns {string[]} 与 rows 等长的行数组（空行为 ''）。
 */
function screenLines(term) {
  const buffer = term.buffer.active;
  const lines = [];
  for (let row = 0; row < term.rows; row++) {
    const line = buffer.getLine(buffer.viewportY + row);
    lines.push(line ? line.translateToString(true).replace(/\s+$/, '') : '');
  }
  return lines;
}

/**
 * 打印屏幕快照（断言失败时定位用）。
 * @param {any} term - headless 终端。
 * @param {string} label - 快照标签。
 */
function dumpScreen(term, label) {
  const buffer = term.buffer.active;
  console.log(
    `----- screen snapshot: ${label} (cols=${term.cols} rows=${term.rows} baseY=${buffer.baseY}) -----`,
  );
  for (const [index, line] of screenLines(term).entries()) {
    if (line !== '') console.log(`${String(index).padStart(2, '0')}|${line}`);
  }
  console.log('----- end snapshot -----');
}

/**
 * 轮询直到屏幕满足条件或超时。
 * @param {any} term - headless 终端。
 * @param {(lines: string[]) => boolean} predicate - 屏幕断言。
 * @param {number} timeoutMs - 超时。
 * @returns {Promise<boolean>} 是否在超时内满足。
 */
async function waitForScreen(term, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate(screenLines(term))) return true;
    await Bun.sleep(120);
  }
  return predicate(screenLines(term));
}

/**
 * 一条断言。
 * @param {string} name - 断言名。
 * @param {boolean} ok - 是否通过。
 * @param {string} [detail] - 失败详情。
 */
function check(name, ok, detail = '') {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
}

/**
 * 输入框是否在屏：有提示符行（富字形 `❯` 或 ASCII 档 `>`），且它上下各有一条
 * 圆角边框行。
 * @param {string[]} lines - 屏幕行。
 * @returns {boolean} 输入框可见。
 */
function hasComposer(lines) {
  const promptRow = lines.findIndex((line) => line.includes('❯') || line.includes('> '));
  if (promptRow < 0) return false;
  const hasTopBorder = lines.slice(0, promptRow).some((line) => line.trimStart().startsWith('╭'));
  const hasBottomBorder = lines
    .slice(promptRow + 1)
    .some((line) => line.trimStart().startsWith('╰'));
  return hasTopBorder && hasBottomBorder;
}

/** 富字形集合：ASCII 档屏幕上出现任一字符，说明降级没接上（或被绕过）。 */
const RICH_ONLY_GLYPH = /[❯⚓⌸⛶●•✓✗\u2800-\u28FF]/;

/**
 * 屏幕文本里出现的富字形（去重）。
 * @param {string[]} lines - 屏幕行。
 * @returns {string[]} 命中的字符列表。
 */
function richGlyphsOnScreen(lines) {
  const hits = new Set();
  for (const line of lines) {
    for (const char of line) {
      if (RICH_ONLY_GLYPH.test(char)) hits.add(char);
    }
  }
  return [...hits];
}

/**
 * 最后一行的非空行下标（帧底）。
 *
 * 全屏模式下帧高 = 终端行数，输入簇贴在帧底；inline 模式的帧只有内容
 * 那么高（启动页之前实测约 19 行），输入框会被挤到半空甚至挤掉。
 * 这里用「帧底贴近终端底边」作为全屏布局的间接断言。
 * @param {string[]} lines - 屏幕行。
 * @returns {number} 最后一个非空行下标；全空返回 -1。
 */
function lastContentRow(lines) {
  for (let index = lines.length - 1; index >= 0; index--) {
    if (lines[index].trim() !== '') return index;
  }
  return -1;
}

/**
 * 把 PTY 调整到指定尺寸，并同步 headless 终端的栅格。
 * @param {{ p: any, term: any }} session - PTY 会话。
 * @param {number} cols - 列数。
 * @param {number} rows - 行数。
 * @param {number} settleMs - 等待重排完成。
 */
async function resizeTo(session, cols, rows, settleMs = 1600) {
  session.p.terminal.resize(cols, rows);
  session.term.resize(cols, rows);
  await Bun.sleep(settleMs);
}

/** 聊天页断言组。 */
async function chatFlow(api) {
  const session = spawnTui(api, []);
  const { p, term } = session;
  try {
    const ready = await waitForScreen(
      term,
      (lines) => lines.some((line) => line.includes('MOSS')),
      BOOT_TIMEOUT_MS,
    );
    check('boot: 首帧已渲染', ready);
    if (!ready) {
      dumpScreen(term, 'boot');
      return;
    }
    check('boot: 输入框在屏（提示符 + 上下边框）', hasComposer(screenLines(term)));
    check(
      'boot: 状态栏在屏（模型/工作目录段）',
      screenLines(term).some((line) => line.includes('MOSS') || line.includes('MOSS')),
    );
    // ASCII 字形档：屏幕上不允许残留富字形（豆腐块的直接来源）。
    const richHits = richGlyphsOnScreen(screenLines(term));
    check('boot: 无富字形（ASCII 字形档生效）', richHits.length === 0, richHits.join(' '));
    if (richHits.length > 0) dumpScreen(term, 'rich glyphs');
    // 帧底必须贴住终端底边：这是全屏（alt-screen）布局的标志；inline 的帧
    // 只按内容高度铺，输入簇会停在半空（用户实测「裸的、没有发送框」）。
    check(
      'boot: 帧底贴住终端底边（全屏布局）',
      lastContentRow(screenLines(term)) >= term.rows - 3,
      `last=${lastContentRow(screenLines(term))} rows=${term.rows}`,
    );

    // 键盘必须真的落进输入框（不只是画了边框）。
    p.terminal.write('smoke-ok');
    const typed = await waitForScreen(
      term,
      (lines) => lines.some((line) => line.includes('smoke-ok')),
      4000,
    );
    check('input: 键入内容出现在输入框', typed);
    if (!typed) dumpScreen(term, 'typed');
    for (let index = 0; index < 'smoke-ok'.length; index++) p.terminal.write('\x7f');
    await Bun.sleep(400);

    // 逐级 resize：输入框跟着重排，行不越界。
    for (const [cols, rows] of [
      [160, 44],
      [100, 28],
    ]) {
      await resizeTo(session, cols, rows);
      const lines = screenLines(term);
      check(`resize ${cols}x${rows}: 进程存活`, p.exitCode === null);
      check(`resize ${cols}x${rows}: 输入框仍在屏`, hasComposer(lines));
      check(
        `resize ${cols}x${rows}: 帧底贴住终端底边`,
        lastContentRow(lines) >= term.rows - 3,
        `last=${lastContentRow(lines)} rows=${term.rows}`,
      );
      const overflow = lines.filter((line) => line.length > cols);
      check(
        `resize ${cols}x${rows}: 无行越界`,
        overflow.length === 0,
        overflow[0]?.slice(0, cols + 20) ?? '',
      );
    }

    // 拖拽放大：连续 resize 不能把进程打挂，输入框不能丢。
    // 注意同步 resize headless 终端尺寸：否则应用按新宽度整帧重绘时，固定
    // 120 列的读屏器会把整行折行，误判“输入框不在屏”。
    for (let step = 0; step < 24; step++) {
      const cols = 101 + step * 4;
      const rows = 29 + step * 2;
      p.terminal.resize(cols, rows);
      term.resize(cols, rows);
      await Bun.sleep(35);
    }
    await Bun.sleep(1800);
    check('burst resize: 进程存活', p.exitCode === null);
    check('burst resize: 输入框仍在屏', hasComposer(screenLines(term)));
    if (p.exitCode !== null) {
      dumpScreen(term, 'burst dead');
      return;
    }

    // 退出：Ctrl+C 两次（MOSS 的二次确认语义）。
    p.terminal.write('\x03');
    await Bun.sleep(400);
    p.terminal.write('\x03');
    const exited = await waitForExit(p, 4000);
    check('exit: Ctrl+C 两次后退出', exited, `exitCode=${p.exitCode}`);
    check('exit: 退出码为 0', exited && p.exitCode === 0, `exitCode=${p.exitCode}`);
  } finally {
    if (p.exitCode === null) p.kill();
  }
}

/**
 * 等子进程退出。
 * @param {any} p - Bun 子进程。
 * @param {number} timeoutMs - 超时。
 * @returns {Promise<boolean>} 是否已退出。
 */
async function waitForExit(p, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (p.exitCode !== null) return true;
    await Bun.sleep(120);
  }
  return p.exitCode !== null;
}

/**
 * 历史会话残留断言组（MOSS_SMOKE_SESSION=<id> 时执行）。
 *
 * 口径：增量 blit 跳过的单元格只能在「布局没变但行内容变了」的路径上出现
 * （历史分批挂载 + 自动滚到底）。这类残留的定义性质是「整帧重绘后与残留
 * 帧不同」，所以用 Ctrl+L 前后转录区快照比对判定：相等 = 没有残留。
 * @param {string} api - 后端 baseUrl。
 */
async function sessionResidualFlow(api) {
  const sessionId = process.env.MOSS_SMOKE_SESSION?.trim();
  if (!sessionId) {
    console.log('skip restore: 未设置 MOSS_SMOKE_SESSION，跳过历史残留断言');
    return;
  }
  const session = spawnTui(api, ['--session', sessionId]);
  const { p, term } = session;
  /** 转录区（输入框上方）快照：状态栏时钟、光标闪烁不参与比对。 */
  const transcript = (lines) => {
    const cut = lines.findIndex((line) => line.trimStart().startsWith('╭'));
    return cut < 0 ? lines : lines.slice(0, cut);
  };
  try {
    // 挂载判据：输入框上方转录区出现非空内容（历史尾部会随 sticky 滚到底，
    // 早先的思考行可能已被虚拟化窗口滚出视口，不能仅凭“思考”字样判定）。
    const mounted = await waitForScreen(
      term,
      (lines) => {
        const cut = lines.findIndex((line) => line.trimStart().startsWith('╭'));
        return cut > 2 && lines.slice(0, cut).some((line) => line.trim() !== '');
      },
      30_000,
    );
    check('restore: 历史会话已挂载（转录区有内容）', mounted);
    if (!mounted) {
      dumpScreen(term, 'restore');
      return;
    }
    // 自动滚到底 + 分批挂载收尾。
    await Bun.sleep(2500);
    const before = transcript(screenLines(term));
    p.terminal.write('\x0c'); // Ctrl+L：强制整帧重绘（不靠用户手救）
    await Bun.sleep(1500);
    const after = transcript(screenLines(term));
    const row = before.findIndex((line, index) => line !== after[index]);
    check(
      'restore: 强制重绘前后转录一致（无残留单元格）',
      row < 0 && before.length === after.length,
      row < 0
        ? `rows ${before.length}/${after.length}`
        : `row ${row}: before=${JSON.stringify(before[row])} after=${JSON.stringify(after[row])}`,
    );
    if (row >= 0) dumpScreen(term, 'restore residual');
  } finally {
    if (p.exitCode === null) p.kill();
  }
}

async function main() {
  if (!existsSync(ENTRY)) {
    console.error(`[pty-smoke] 构建产物不存在：${ENTRY}\n先运行 npm run build`);
    process.exit(2);
  }
  if (typeof Bun === 'undefined' || typeof Bun.spawn !== 'function') {
    console.error('[pty-smoke] 需要 Bun（PTY 能力）：bun run UI/TUI/scripts/pty-smoke.mjs');
    process.exit(2);
  }
  const api = await findBackend();
  if (api === null) {
    console.error('[pty-smoke] BLOCKED：没有运行中的 MOSS 后端（先启动后端或 npm run dev:tui）');
    process.exit(2);
  }
  console.log(`[pty-smoke] backend=${api} entry=${ENTRY}`);
  await chatFlow(api);
  await sessionResidualFlow(api);
  console.log(`\n[pty-smoke] ${checks - failures}/${checks} checks passed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(
    `[pty-smoke] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exit(1);
});
