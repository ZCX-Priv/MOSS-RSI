// UI/TUI/scripts/render-regress.mjs
// TUI 渲染与流式内容回归夹具（bun 运行，不需要后端/模型）：
//   bun run UI/TUI/scripts/render-regress.mjs
//
// 覆盖：
//   1. 内容管线：会话恢复后新 turn 的流式增量不得命中历史 assistant 行；
//   2. 布局不变量：ink-text 绘制行数不得超过节点高度，兄弟节点不得互相重叠；
//   3. 模型↔终端一致性：流式 + 折叠 + 滚动 + resize 后 ink.frontFrame 与
//      @xterm/headless 实际解析出的屏幕逐行一致；
//   4. StreamingMarkdown 前缀渲染与一次性 Markdown 渲染等价；smoothReveal 单调可达；
//   5. diff 边界字符（CJK/emoji/box-drawing/tab/宽字符贴边）模型↔终端一致。
//
// 退出码：0 全部通过；1 有断言失败。
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import React from 'react';

import { sanitizeToolLine, sanitizeToolText } from '../src/channel/sanitize.ts';
import { ThemeProvider } from '../src/components/design-system/ThemeProvider.tsx';
import { Markdown } from '../src/components/Markdown.tsx';
import { MessageList } from '../src/components/MessageList.tsx';
import { PageMargin } from '../src/components/PageMargin.tsx';
import {
  resetRevealSession,
  revealTextOf,
  scopeRevealKey,
} from '../src/components/smooth-reveal.ts';
import { StreamingMarkdown } from '../src/components/StreamingMarkdown.tsx';
import { instances } from '../src/ink/instances.ts';
import { cellAt, CellWidth, isEmptyCellAt } from '../src/ink/screen.ts';
import { zeroWidthSteps } from '../src/ink/string-width.ts';
import { createTuiRuntime } from '../src/view/runtime.ts';
import { applyPageMargin, normalizePageMargin } from '../src/tui-display-prefs.ts';
import { AlternateScreen, Box, render, ScrollBox, Text } from '../src/ui.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const require = createRequire(join(REPO_ROOT, 'package.json'));
const { Terminal } = require('@xterm/headless');
// Ink 退出清理会用 stdout.fd 直接 writeSync；给假 stdout 一个黑洞 fd，避免
// 夹具结束时把退出序列写到真实终端。
const NUL_FD = fs.openSync(process.platform === 'win32' ? 'NUL' : '/dev/null', 'w');

// 结构与真实长回复一致的固定样本：段落 + 表格 + 长列表 + 行内代码，覆盖换行/宽字符/盒子绘制。
const SAMPLE = `这是示例项目的源码目录（\`package.json\` 里写的是 \`@demo/moss\` v1.2.0，描述为「微内核 + 模块化架构的 AI Agent 应用」）。顶层内容如下：

**文件**

| 名称 | 大小 | 说明 |
|---|---|---|
| \`package.json\` / \`package-lock.json\` | 2.6 KB / 283 KB | 项目配置与依赖锁 |
| \`README.md\` | 24 KB | 项目说明 |
| \`Starter.txt\` | 38 KB | — |
| \`tsconfig.json\` | 1 KB | TypeScript 配置 |
| \`electron-builder.yml\` | 2 KB | Electron 打包配置 |
| \`bunfig.toml\`、\`.npmrc\`、\`.gitignore\`、\`LICENSE\` | 小文件 | 构建/许可证相关 |

**目录**

- \`src/\` — 源码主目录：\`cli\`、\`core\`、\`modules\`、\`types\`、\`utils\`、\`main.ts\`
- \`UI/\` — 四套界面：\`GUI\`、\`ServerUI\`、\`TUI\`、\`WebUI\`
- \`electron/\` — 桌面端：\`main.ts\`、\`preload.ts\`、\`gui\`、\`assets\`
- \`browser-extension/\` — 浏览器扩展（manifest、background、popup 等）
- \`skills/\` — 内置技能：\`code-review\`、\`explain\`、\`plan\`、\`skill-creator\`
- \`mcps/\` — 仅 \`.gitkeep\`，暂无内容
- \`agent/\` — \`documents\`、\`prompt\`、\`workspace\`
- \`config/\` — \`api.json\`、\`config.json\`
- \`docs/\` — \`architecture.md\`、\`frontend-backend-api.md\`、\`web-api.md\`、\`openapi.json\`
- \`scripts/\` — 构建与开发脚本（\`build*.mjs\`、\`dev*.mjs\` 等）
- \`prd/\` — 15 个产品设计文档：内核、Agent 体系、记忆宫殿、生命机制、上下文工程、模型管理、工具与 Skill、插件系统等
- \`研究/\` — 17 个调研笔记目录（编码代理、代理编排、记忆与上下文图等）
- \`build/\` — 图标资源
- \`.moss/\` — 仅有 \`memory/\`
- \`.github/\` — 工作流配置

**被忽略/产物类目录**：\`node_modules/\`、\`dist/\`、\`build/\`、\`release/\`、\`electron-dist/\`、\`tmp/\`、\`.cache/\`、\`.screenshots/\`，以及 \`.codebuddy\`、\`.qoder\`、\`.trae\` 等工具目录。

需要我展开哪个目录看细节吗？`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FakeStdout extends Writable {
  constructor(cols, rows, onData) {
    super();
    this.isTTY = true;
    this.columns = cols;
    this.rows = rows;
    this.onData = onData;
    this.fd = NUL_FD;
  }
  _write(chunk, _enc, cb) {
    if (this.onData) this.onData(chunk.toString());
    cb();
  }
}

function makeTerm(cols, rows) {
  return new Terminal({ cols, rows, allowProposedApi: true, scrollback: 100 });
}

function flushTerm(term) {
  return new Promise((r) => term.write('', r));
}

function modelRow(screen, y) {
  let s = '';
  for (let x = 0; x < screen.width; x++) {
    const c = cellAt(screen, x, y);
    if (!c) {
      s += ' ';
      continue;
    }
    if (c.width === CellWidth.SpacerTail) continue;
    s += c.char === '' ? ' ' : c.char;
  }
  return s.replace(/\s+$/, '');
}

function termRow(term, y) {
  const buf = term.buffer.active;
  const line = buf.getLine(buf.viewportY + y);
  return line ? line.translateToString(true).replace(/\s+$/, '') : '';
}

/** 逐行比对 ink 模型屏幕与 xterm 实际屏幕，返回首个不一致。 */
function compareModelWithTerm(ink, term, rows, cols) {
  const screen = ink.frontFrame.screen;
  const limit = Math.min(rows, term.rows, screen.height);
  for (let y = 0; y < limit; y++) {
    const m = modelRow(screen, y);
    const t = termRow(term, y);
    if (m !== t) return { y, model: m, term: t };
  }
  return null;
}

/** 检查布局不变量：ink-text 绘制行数 <= 保留高度、兄弟矩形不重叠。 */
function layoutIssues(root) {
  const issues = [];
  const walk = (node, path) => {
    if (node.nodeName === '#text') return;
    const y = node.yogaNode;
    if (node.nodeName === 'ink-text' && y) {
      const t = (node.childNodes ?? [])
        .filter((c) => c.nodeName === '#text')
        .map((c) => c.nodeValue)
        .join('');
      const lines = t.split('\n').length;
      const h = y.getComputedHeight();
      if (t.length > 0 && h + 0.01 < lines) {
        issues.push(`SHRUNK ${path} h=${h.toFixed(2)} lines=${lines}`);
      }
    }
    const kids = (node.childNodes ?? []).filter((c) => c.nodeName !== '#text' && c.yogaNode);
    for (let i = 0; i < kids.length; i++) {
      for (let j = i + 1; j < kids.length; j++) {
        const a = kids[i].yogaNode;
        const b = kids[j].yogaNode;
        const at = a.getComputedTop();
        const ah = a.getComputedHeight();
        const bt = b.getComputedTop();
        const bh = b.getComputedHeight();
        const al = a.getComputedLeft();
        const aw = a.getComputedWidth();
        const bl = b.getComputedLeft();
        const bw = b.getComputedWidth();
        if (
          ah > 0 &&
          bh > 0 &&
          at < bt + bh - 0.01 &&
          bt < at + ah - 0.01 &&
          al < bl + bw - 0.01 &&
          bl < al + aw - 0.01
        ) {
          issues.push(
            `OVERLAP ${path}: [${at.toFixed(1)}+${ah.toFixed(1)}] vs [${bt.toFixed(1)}+${bh.toFixed(1)}]`,
          );
        }
      }
    }
    for (const c of node.childNodes ?? []) walk(c, path);
  };
  walk(root, 'root');
  return issues;
}

let failures = 0;
let checks = 0;
function check(name, ok, detail = '') {
  checks += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${detail}`}`);
}

function fakeChannelEnv(history) {
  const calls = [];
  const fakeHttp = {
    async get(url) {
      calls.push(url);
      if (url.startsWith('/api/session/') && url.endsWith('/state')) return { running: false };
      if (url.includes('/api/session/')) return history;
      if (url.startsWith('/api/tasks/')) return { task: { title: '旧会话' } };
      return {};
    },
    async post() {
      return {};
    },
    async patch() {
      return {};
    },
    async delete() {
      return {};
    },
  };
  const fakeWs = {
    send() {},
    connect() {},
    close() {},
  };
  return { fakeHttp, fakeWs };
}

// ---------------------------------------------------------------------------
// 1. 内容管线：会话恢复后的新 turn 不得命中历史 assistant 行
// ---------------------------------------------------------------------------
async function testContentPipeline() {
  const history = {
    messages: [
      { role: 'user', content: '旧问题', timestamp: '2026-12-25T10:00:00Z', clientMessageId: 'u1' },
      {
        role: 'assistant',
        content: '旧回答 AAAAA',
        timestamp: '2026-12-25T10:00:01Z',
        thinking: '',
      },
      {
        role: 'user',
        content: '旧问题2',
        timestamp: '2026-12-25T10:00:02Z',
        clientMessageId: 'u2',
      },
      {
        role: 'assistant',
        content: '旧回答 BBBBB',
        timestamp: '2026-12-25T10:00:03Z',
        thinking: '',
      },
    ],
    session: { lastCwd: '/tmp' },
  };
  const { fakeHttp, fakeWs } = fakeChannelEnv(history);
  const ch = createTuiRuntime({ http: fakeHttp, ws: fakeWs, cwd: '/tmp', sessionId: 'sess-old' });
  await ch.resumeTo('sess-old');
  check(
    'pipeline: resume 历史行完整',
    ch.rows.length === 4 &&
      ch.rows[1].text === '旧回答 AAAAA' &&
      ch.rows[3].text === '旧回答 BBBBB',
    JSON.stringify(ch.rows.map((r) => r.text)),
  );

  // 模拟本地发送：beginTurn + turn.start 投影，再喂两段 live delta
  const start = ch.translator.beginTurn();
  ch.projection.apply([start], { replay: false, wake: 'sync' });
  ch.syncFromProjection();
  ch.handleInbound({
    type: 'assistant-text',
    sessionId: 'sess-old',
    payload: { type: 'assistant-text', text: 'NEW-', messageId: 'm-new' },
  });
  ch.handleInbound({
    type: 'assistant-text',
    sessionId: 'sess-old',
    payload: { type: 'assistant-text', text: 'ANSWER', messageId: 'm-new' },
  });
  const live = ch.rows;
  check(
    'pipeline: 新回复独立成行且旧行未被混写',
    live.length === 5 &&
      live[1].text === '旧回答 AAAAA' &&
      live[3].text === '旧回答 BBBBB' &&
      live[4].text === 'NEW-ANSWER' &&
      live[4].streaming === true,
    JSON.stringify(live.map((r) => ({ id: r.id, text: r.text, streaming: r.streaming }))),
  );

  ch.handleInbound({
    type: 'done',
    sessionId: 'sess-old',
    payload: { type: 'done', finishReason: 'stop' },
  });
  // 重复 done 不得产生重复行
  ch.handleInbound({
    type: 'done',
    sessionId: 'sess-old',
    payload: { type: 'done', finishReason: 'stop' },
  });
  check(
    'pipeline: done 后旧行保留、无重复行',
    ch.rows.length === 5 &&
      ch.rows[1].text === '旧回答 AAAAA' &&
      ch.rows[3].text === '旧回答 BBBBB' &&
      ch.rows[4].text === 'NEW-ANSWER',
    JSON.stringify(ch.rows.map((r) => r.text)),
  );

  // 外部 run：权威空闲后收到迟到流式事件（无活跃 turn）也必须新开行，不得命中历史行
  ch.handleInbound({
    type: 'task.updated',
    sessionId: 'sess-old',
    payload: { taskId: 'sess-old', running: false },
  });
  ch.handleInbound({
    type: 'assistant-thinking',
    sessionId: 'sess-old',
    payload: { type: 'assistant-thinking', text: 'EXT-THINK', messageId: 'm-ext' },
  });
  const afterExternal = ch.rows;
  check(
    'pipeline: 外部流式事件新开 reasoning 行，历史 assistant 行不变',
    afterExternal.length === 6 &&
      afterExternal[1].text === '旧回答 AAAAA' &&
      afterExternal[3].text === '旧回答 BBBBB' &&
      afterExternal[4].text === 'NEW-ANSWER' &&
      afterExternal[5].kind === 'reasoning' &&
      afterExternal[5].text === 'EXT-THINK',
    JSON.stringify(afterExternal.map((r) => ({ kind: r.kind, text: r.text }))),
  );
  ch.handleInbound({
    type: 'done',
    sessionId: 'sess-old',
    payload: { type: 'done', finishReason: 'stop' },
  });

  // 外部 running:true 快照后的 live text 同样不得命中历史行
  ch.handleInbound({
    type: 'task.updated',
    sessionId: 'sess-old',
    payload: { taskId: 'sess-old', running: false },
  });
  ch.handleInbound({
    type: 'session.subscribed',
    sessionId: 'sess-old',
    payload: { running: true, runId: 'r-ext' },
  });
  ch.handleInbound({
    type: 'assistant-text',
    sessionId: 'sess-old',
    payload: { type: 'assistant-text', text: 'EXT-ANSWER', messageId: 'm-ext2' },
  });
  const afterExt2 = ch.rows;
  const last = afterExt2[afterExt2.length - 1];
  check(
    'pipeline: session.subscribed running:true 后的 live text 新开 assistant 行',
    last !== undefined &&
      last.kind === 'assistant' &&
      last.text === 'EXT-ANSWER' &&
      afterExt2[1].text === '旧回答 AAAAA' &&
      afterExt2[3].text === '旧回答 BBBBB',
    JSON.stringify(afterExt2.map((r) => ({ kind: r.kind, text: r.text }))),
  );
  ch.releaseContributions();
}

// ---------------------------------------------------------------------------
// 2. 布局不变量：定高列（P0-2 回归）与宽高矩阵
// ---------------------------------------------------------------------------
async function renderStatic(cols, rows, constrained) {
  applyPageMargin(normalizePageMargin('normal'));
  const stdout = new FakeStdout(cols, rows);
  const handleRef = React.createRef();
  const tree = React.createElement(
    ThemeProvider,
    { theme: 'moss-night' },
    React.createElement(
      AlternateScreen,
      null,
      constrained
        ? React.createElement(
            Box,
            { flexDirection: 'column', width: '100%', height: '100%' },
            React.createElement(
              Box,
              { flexDirection: 'row', width: '100%' },
              React.createElement(
                Box,
                { minWidth: 2 },
                React.createElement(Text, { color: 'text' }, '●'),
              ),
              React.createElement(
                Box,
                { flexDirection: 'column', flexGrow: 1, flexShrink: 1 },
                React.createElement(Markdown, { inlineMathImages: false }, SAMPLE),
              ),
            ),
          )
        : React.createElement(
            PageMargin,
            null,
            React.createElement(
              Box,
              { flexDirection: 'column', flexGrow: 1, width: '100%' },
              React.createElement(
                Box,
                { flexDirection: 'row', flexGrow: 1, flexShrink: 1 },
                React.createElement(
                  ScrollBox,
                  {
                    ref: handleRef,
                    flexDirection: 'column',
                    flexGrow: 1,
                    flexShrink: 1,
                    stickyScroll: true,
                  },
                  React.createElement(MessageList, {
                    rows: [{ id: 1, kind: 'assistant', text: SAMPLE, streaming: false }],
                    expanded: false,
                    expandedRows: new Set(),
                    selectedId: null,
                    onToggleRow: () => {},
                    model: 'moss-model',
                    showAll: true,
                    onToggleAll: () => {},
                    thinkingVisible: true,
                    historyPaintEnabled: false,
                    fullscreen: true,
                    smoothStreaming: false,
                    scrollHandle: handleRef.current ?? undefined,
                  }),
                ),
              ),
            ),
          ),
    ),
  );
  await render(tree, {
    stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await sleep(320);
  const ink = instances.get(stdout);
  const issues = layoutIssues(ink.rootNode);
  // 定高列场景里表格节点必须保留真实高度（15 行）
  let tableHeight = null;
  if (constrained) {
    const find = (node) => {
      if (node.nodeName === 'ink-text' && node.yogaNode) {
        const t = (node.childNodes ?? [])
          .filter((c) => c.nodeName === '#text')
          .map((c) => c.nodeValue)
          .join('');
        if (t.startsWith('┌')) tableHeight = node.yogaNode.getComputedHeight();
      }
      for (const c of node.childNodes ?? []) find(c);
    };
    find(ink.rootNode);
  }
  return { issues, tableHeight };
}

async function testLayoutInvariants() {
  const constrained = await renderStatic(120, 32, true);
  check(
    'layout: 定高列中文本块不再被压扁（表格 h>=15 且无重叠）',
    constrained.issues.length === 0 &&
      constrained.tableHeight !== null &&
      constrained.tableHeight >= 15,
    `tableHeight=${constrained.tableHeight} issues=${constrained.issues.slice(0, 3).join(' | ')}`,
  );
  for (const [cols, rows] of [
    [80, 24],
    [104, 28],
    [120, 32],
    [144, 36],
  ]) {
    const res = await renderStatic(cols, rows, false);
    check(
      `layout: ${cols}x${rows} ScrollBox+MessageList 无压缩/重叠`,
      res.issues.length === 0,
      res.issues.slice(0, 3).join(' | '),
    );
  }
}

// ---------------------------------------------------------------------------
// 3. 模型↔终端一致性：流式 + 折叠 + 滚动 + resize
// ---------------------------------------------------------------------------
async function testModelTerminalConsistency() {
  applyPageMargin(normalizePageMargin('normal'));
  let cols = 120;
  let rows = 32;
  const term = makeTerm(cols, rows);
  const stdout = new FakeStdout(cols, rows, (data) => term.write(data));
  const handleRef = React.createRef();
  const toolRow = {
    id: 3,
    kind: 'tool',
    text: '',
    tool: {
      callId: 'c1',
      name: 'terminal',
      argsText: '{"command":"dir"}',
      status: 'completed',
      resultText: 'Mode   Length Name\n----   ------ ----\nsrc    -      cli, core, modules',
      startedAt: Date.now() - 2000,
      durationMs: 800,
    },
  };
  const reasoningRow = {
    id: 2,
    kind: 'reasoning',
    text: '先列出目录，再整理成表格。检查 package.json 与 README.md，确认项目结构。',
    streaming: true,
    durationMs: 300,
  };
  const assistRow = { id: 4, kind: 'assistant', text: '', streaming: true, fresh: true };
  const rowsModel = [
    { id: 1, kind: 'user', text: '看看有哪些文件' },
    reasoningRow,
    toolRow,
    assistRow,
  ];
  const buildTree = () =>
    React.createElement(
      ThemeProvider,
      { theme: 'moss-night' },
      React.createElement(
        AlternateScreen,
        null,
        React.createElement(
          PageMargin,
          null,
          React.createElement(
            Box,
            { flexDirection: 'column', flexGrow: 1, width: '100%' },
            React.createElement(Box, { height: 2, flexShrink: 0 }),
            React.createElement(
              Box,
              { flexDirection: 'row', flexGrow: 1, flexShrink: 1 },
              React.createElement(
                ScrollBox,
                {
                  ref: handleRef,
                  flexDirection: 'column',
                  flexGrow: 1,
                  flexShrink: 1,
                  stickyScroll: true,
                },
                React.createElement(MessageList, {
                  rows: rowsModel,
                  expanded: false,
                  expandedRows: new Set(),
                  selectedId: null,
                  onToggleRow: () => {},
                  model: 'moss-model',
                  showAll: true,
                  onToggleAll: () => {},
                  thinkingVisible: true,
                  historyPaintEnabled: false,
                  fullscreen: true,
                  smoothStreaming: true,
                  scrollHandle: handleRef.current ?? undefined,
                }),
              ),
            ),
            React.createElement(Box, { height: 5, flexShrink: 0 }),
          ),
        ),
      ),
    );
  const instance = await render(buildTree(), {
    stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const ink = instances.get(stdout);
  const mismatch = { first: null };
  const checkNow = (tag) => {
    const m = compareModelWithTerm(ink, term, rows, cols);
    if (m && mismatch.first === null) mismatch.first = { tag, ...m };
  };
  await sleep(120);
  await flushTerm(term);
  checkNow('start');

  let arrived = 0;
  for (let step = 0; step < 220 && arrived < SAMPLE.length; step++) {
    arrived = Math.min(SAMPLE.length, arrived + 12 + ((step * 41) % 70));
    assistRow.text = SAMPLE.slice(0, arrived);
    if (step === 15) handleRef.current?.scrollBy(-4);
    if (step === 25) handleRef.current?.scrollBy(-6);
    if (step === 40) handleRef.current?.scrollBy(3);
    if (step === 55) handleRef.current?.scrollToBottom();
    if (step === 70) reasoningRow.streaming = false;
    if (step === 85) {
      cols = 100;
      rows = 28;
      stdout.columns = cols;
      stdout.rows = rows;
      term.resize(cols, rows);
      stdout.emit('resize');
      await sleep(200);
    }
    if (step === 110) {
      cols = 120;
      rows = 32;
      stdout.columns = cols;
      stdout.rows = rows;
      term.resize(cols, rows);
      stdout.emit('resize');
      await sleep(200);
    }
    instance.rerender(buildTree());
    await sleep(45);
    await flushTerm(term);
    checkNow(`step${step}`);
    if (mismatch.first) break;
  }
  assistRow.streaming = false;
  instance.rerender(buildTree());
  await sleep(400);
  await flushTerm(term);
  checkNow('settle');
  check(
    'consistency: 流式+折叠+滚动+resize 全程模型与终端逐行一致',
    mismatch.first === null,
    mismatch.first
      ? `${mismatch.first.tag} row ${mismatch.first.y} model=${JSON.stringify(mismatch.first.model)} term=${JSON.stringify(mismatch.first.term)}`
      : '',
  );
}

// ---------------------------------------------------------------------------
// 4. StreamingMarkdown 前缀等价性 + smoothReveal
// ---------------------------------------------------------------------------
async function renderScreenOf(node, cols, rows) {
  const stdout = new FakeStdout(cols, rows);
  const instance = await render(
    React.createElement(
      ThemeProvider,
      { theme: 'moss-night' },
      React.createElement(
        AlternateScreen,
        null,
        React.createElement(Box, { flexDirection: 'column', width: '100%', height: '100%' }, node),
      ),
    ),
    {
      stdout,
      stdin: process.stdin,
      stderr: process.stderr,
      exitOnCtrlC: false,
      patchConsole: false,
    },
  );
  await sleep(400);
  const ink = instances.get(stdout);
  const lines = [];
  const screen = ink.frontFrame.screen;
  for (let y = 0; y < Math.min(screen.height, rows); y++) lines.push(modelRow(screen, y));
  return { instance, lines };
}

async function testStreamingMarkdown() {
  const cols = 100;
  const rows = 90;
  // 一次性 Markdown 渲染基准
  const { lines: expected } = await renderScreenOf(
    React.createElement(
      Box,
      { flexDirection: 'column', flexGrow: 1 },
      React.createElement(Markdown, { inlineMathImages: false }, SAMPLE),
    ),
    cols,
    rows,
  );

  // 流式逐步喂入 StreamingMarkdown
  const stdout = new FakeStdout(cols, rows);
  const build = (text) =>
    React.createElement(
      ThemeProvider,
      { theme: 'moss-night' },
      React.createElement(
        AlternateScreen,
        null,
        React.createElement(
          Box,
          { flexDirection: 'column', width: '100%', height: '100%' },
          React.createElement(
            Box,
            { flexDirection: 'column', flexGrow: 1 },
            React.createElement(StreamingMarkdown, null, text),
          ),
        ),
      ),
    );
  const instance = await render(build(''), {
    stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const stepSize = 17;
  for (let n = stepSize; n < SAMPLE.length + stepSize; n += stepSize) {
    instance.rerender(build(SAMPLE.slice(0, Math.min(SAMPLE.length, n))));
    await sleep(12);
  }
  instance.rerender(build(SAMPLE));
  await sleep(450);
  const ink = instances.get(stdout);
  const actual = [];
  const screen = ink.frontFrame.screen;
  for (let y = 0; y < Math.min(screen.height, rows); y++) actual.push(modelRow(screen, y));
  // 去掉尾随空行再比
  const trim = (list) => {
    let end = list.length;
    while (end > 0 && list[end - 1] === '') end--;
    return list.slice(0, end);
  };
  const a = trim(actual);
  const b = trim(expected);
  let diffRow = -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? '') !== (b[i] ?? '')) {
      diffRow = i;
      break;
    }
  }
  check(
    'stream-md: 前缀流式渲染与一次性 Markdown 全文等价',
    diffRow === -1,
    diffRow === -1
      ? ''
      : `row ${diffRow} streaming=${JSON.stringify(a[diffRow] ?? '')} full=${JSON.stringify(b[diffRow] ?? '')} heights=${a.length}/${b.length}`,
  );

  // smoothReveal：单调递增逐步显示，最终到全文；收缩为真前缀不重打
  resetRevealSession('regress');
  const key = scopeRevealKey('regress', {});
  const text1 = '流式揭示测试一二三四五六七八九十';
  const prefixOnly = text1.slice(0, 6);
  // active 首次创建 cursor（revealed = 0）
  const first = revealTextOf(key, text1, { enabled: true, active: true });
  let monotonic = text1.startsWith(first);
  let last = first;
  for (let i = 0; i < 40; i++) {
    await sleep(40);
    const now = revealTextOf(key, text1, { enabled: true, active: true });
    if (!text1.startsWith(now) || now.length < last.length - 1) monotonic = false;
    last = now;
    if (last.length === text1.length) break;
  }
  check(
    'reveal: 单调前缀推进并最终到全文',
    monotonic && last === text1,
    `first=${JSON.stringify(first)} last=${JSON.stringify(last)}`,
  );
  // 同 key 收缩到真前缀：显示长度被夹住、不报错、不出现非前缀
  const shrunk = revealTextOf(key, prefixOnly, { enabled: true, active: true });
  check(
    'reveal: 收缩为真前缀时返回前缀内内容',
    prefixOnly.startsWith(shrunk),
    `shrunk=${JSON.stringify(shrunk)}`,
  );
  resetRevealSession('regress');
}

// ---------------------------------------------------------------------------
// 5. diff 边界字符（宽字符贴边 / emoji / tab / box drawing）
// ---------------------------------------------------------------------------
async function testDiffEdgeCharacters() {
  const cols = 41;
  const rows = 14;
  const term = makeTerm(cols, rows);
  const stdout = new FakeStdout(cols, rows, (data) => term.write(data));
  // 注：不使用 ZWJ 组合 emoji（👨‍👩‍👧‍👦）与 VS16 emoji（❤️）/歧义宽字符（⚠）：
  // xterm.js 与主流终端对这些字符的宽度表不一致（属跨终端宽度共识差异，非 diff 缺陷），
  // 这里只锁定各方一致的歧义零字符：CJK、全角、盒绘制、单码点 emoji、tab、ANSI。
  const variants = [
    [
      '中文表格 │ 标题 ── 😀 表情\t制表',
      'x'.repeat(cols - 4) + '中',
      '普通 ASCII 行 mixed 混排 12345',
    ],
    [
      '短行',
      '1234567890123456789012345678901234567890中',
      '中文 颜色 ANSI \u001b[31m红\u001b[0m 文本',
    ],
    ['重排后更短', '后面补充的新内容 — 旧字符必须被清掉 全角：ＡＢＣ', '\t缩进\t制表\t测试'],
  ];
  const build = (lines) =>
    React.createElement(
      ThemeProvider,
      { theme: 'moss-night' },
      React.createElement(
        AlternateScreen,
        null,
        React.createElement(
          Box,
          { flexDirection: 'column', width: '100%' },
          React.createElement(
            Box,
            { flexDirection: 'column', width: '100%' },
            ...lines.map((text, i) => React.createElement(Text, { key: i }, text)),
          ),
          React.createElement(Box, { height: 2 }),
          React.createElement(Text, { dimColor: true }, '第 ' + lines[0].length + ' 行长度'),
        ),
      ),
    );
  const instance = await render(build(variants[0]), {
    stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  const ink = instances.get(stdout);
  let firstMismatch = null;
  for (let i = 0; i < 12; i++) {
    const lines = variants[(i * 2 + 1) % variants.length];
    instance.rerender(build(lines));
    await sleep(40);
    await flushTerm(term);
    const m = compareModelWithTerm(ink, term, rows, cols);
    if (m) {
      firstMismatch = { i, ...m };
      break;
    }
  }
  check(
    'edge-chars: 宽字符/emoji/tab/ANSI 切换后模型与终端一致',
    firstMismatch === null,
    firstMismatch
      ? `i=${firstMismatch.i} row=${firstMismatch.y} model=${JSON.stringify(firstMismatch.model)} term=${JSON.stringify(firstMismatch.term)}`
      : '',
  );
}

// ---------------------------------------------------------------------------
// 6. 工具文本清洗（sanitizeToolText / sanitizeToolLine）
// ---------------------------------------------------------------------------
async function testSanitizeToolText() {
  const mojibake = sanitizeToolText('a\uFFFD\u05B7\uFFFD:1 \uFFFD\u05B7b');
  check(
    'sanitize: 删除替换符后的乱码组合符并折叠替换符',
    mojibake === 'a\uFFFD:1 \uFFFDb',
    JSON.stringify(mojibake),
  );
  const ansi = sanitizeToolText('x\x1b[31mred\x1b[0m y\x1b]8;;http://a\x07link\x1b]8;;\x07');
  check('sanitize: 剥离 ANSI/OSC 序列', ansi === 'xred ylink', JSON.stringify(ansi));
  const progress = sanitizeToolText('p 10%\rp 100%\r\nnext');
  check(
    'sanitize: \\r 进度行取最终态并保留换行',
    progress === 'p 100%\nnext',
    JSON.stringify(progress),
  );
  const ctl = sanitizeToolText('a\tb\x00c\x07d\u200Be\uFEFFf\u202Eg');
  check('sanitize: 制表符/控制字符/零宽格式符清理', ctl === 'a    bcdefg', JSON.stringify(ctl));
  const nfd = sanitizeToolText('cafe\u0301');
  check('sanitize: NFD 归一化为 NFC', nfd === 'caf\u00e9', JSON.stringify(nfd));
  const lone = sanitizeToolText('a\uD800b');
  check('sanitize: 孤立代理项替换为 U+FFFD', lone === 'a\uFFFDb', JSON.stringify(lone));
  const normal = '{"name":"目录","n":1}\n第二行';
  check('sanitize: 正常中英文与 JSON 结构保持不变', sanitizeToolText(normal) === normal);
  const line = sanitizeToolLine('a\nb\tc');
  check('sanitize: 单行版折叠换行', line === 'a b    c', JSON.stringify(line));
}

// ---------------------------------------------------------------------------
// 7. 含零宽/组合簇行（risky 行）：模型裁剪 + 整行顺序重绘 + ConPTY 实机回环
// ---------------------------------------------------------------------------
async function testRiskyRows() {
  const cols = 120;
  const rows = 12;
  const all = [];
  const stdout = new FakeStdout(cols, rows, (data) => all.push(data));
  const build = (text) =>
    React.createElement(
      ThemeProvider,
      { theme: 'moss-night' },
      React.createElement(
        AlternateScreen,
        null,
        React.createElement(
          Box,
          { flexDirection: 'column', width: '100%' },
          React.createElement(Text, null, text),
          React.createElement(
            Box,
            { flexDirection: 'row', justifyContent: 'space-between', width: '100%' },
            React.createElement(Text, null, 'row1'),
            React.createElement(Text, null, 'END'),
          ),
          React.createElement(Text, null, 'row2'),
        ),
      ),
    );
  // 120 单元（1 个组合符 + 119 x）：ConPTY 容量 = 120 - 1 = 119，x=119 必须被模型裁剪
  const firstText = 'e\u0301' + 'x'.repeat(119);
  const instance = await render(build(firstText), {
    stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await sleep(350);
  const ink = instances.get(stdout);
  const screen = ink.frontFrame.screen;
  check(
    'risky: zeroWidthSteps 计算',
    zeroWidthSteps('e\u0301') === 1 && zeroWidthSteps('中') === 0 && zeroWidthSteps('a') === 0,
    `${zeroWidthSteps('e\u0301')}/${zeroWidthSteps('中')}/${zeroWidthSteps('a')}`,
  );
  check(
    'risky: 模型裁剪掉容量外右侧单元 (x=119 为空)',
    isEmptyCellAt(screen, 119, 0),
    `cell119=${JSON.stringify(cellAt(screen, 119, 0))}`,
  );
  check(
    'risky: 安全行 row1 的 END 仍在末列',
    [117, 118, 119].map((x) => cellAt(screen, x, 1)?.char ?? '').join('') === 'END',
    JSON.stringify([117, 118, 119].map((x) => cellAt(screen, x, 1)?.char)),
  );
  // 增量重绘：新 risky 行内容必须 2K 整行擦除 + 从第 0 列顺序输出
  const secondText = 'e\u0301' + 'y'.repeat(118);
  const frameStart = all.length;
  instance.rerender(build(secondText));
  await sleep(220);
  const frame = all.slice(frameStart).join('');
  check(
    'risky: 增量帧包含整行擦除 CSI 2K',
    frame.includes('\x1b[2K'),
    JSON.stringify(frame.slice(0, 100)),
  );
  check(
    'risky: 新行内容在帧中顺序连续输出（无行内 cursorMove 拆分）',
    frame.includes('e\u0301' + 'y'.repeat(118)),
    JSON.stringify(frame.slice(0, 160)),
  );
  // 模型↔xterm 一致性（全量字节喂 xterm）
  const term = makeTerm(cols, rows);
  term.write(all.join(''));
  await sleep(60);
  await flushTerm(term);
  const screen2 = instances.get(stdout).frontFrame.screen;
  let localMismatch = null;
  for (let y = 0; y < 3; y++) {
    const m = modelRow(screen2, y);
    const t = termRow(term, y);
    if (m !== t) {
      localMismatch = { y, m, t };
      break;
    }
  }
  check(
    'risky: 整帧字节（含 risky 行）模型与 xterm 一致',
    localMismatch === null,
    localMismatch
      ? `row ${localMismatch.y} model=${JSON.stringify(localMismatch.m)} term=${JSON.stringify(localMismatch.t)}`
      : '',
  );
  // 真 ConPTY 回环（仅 Windows + Bun PTY）：把整帧字节写入子进程 stdout，经 ConPTY
  // 解析重发后喂 xterm，断言 risky 行不换行、下一行内容不位移。
  if (
    process.platform === 'win32' &&
    typeof Bun !== 'undefined' &&
    typeof Bun.spawn === 'function'
  ) {
    const payloadPath = join(os.tmpdir(), `moss-risky-frame-${process.pid}.txt`);
    fs.writeFileSync(payloadPath, all.join(''), 'utf8');
    const ptyTerm = makeTerm(cols, rows);
    Bun.spawn({
      cmd: [
        'node',
        '-e',
        'const fs=require("fs");process.stdout.write(fs.readFileSync(process.argv[1],"utf8"));setTimeout(()=>process.exit(0),300)',
        payloadPath,
      ],
      cwd: REPO_ROOT,
      terminal: {
        cols,
        rows,
        data(_t, data) {
          ptyTerm.write(data);
        },
      },
    });
    await sleep(1300);
    await flushTerm(ptyTerm);
    try {
      fs.unlinkSync(payloadPath);
    } catch {
      // 临时文件清理失败不影响断言
    }
    let conptyMismatch = null;
    for (let y = 0; y < 3; y++) {
      const m = modelRow(screen2, y);
      const t = termRow(ptyTerm, y);
      if (m !== t) {
        conptyMismatch = { y, m, t };
        break;
      }
    }
    const strayRail = [0, 1, 2].some((y) => /^[─v]/.test(termRow(ptyTerm, y)));
    check(
      'risky: ConPTY 回环后 risky 行不换行、后续行不位移',
      conptyMismatch === null && !strayRail,
      conptyMismatch
        ? `row ${conptyMismatch.y} model=${JSON.stringify(conptyMismatch.m)} term=${JSON.stringify(conptyMismatch.t)}`
        : strayRail
          ? '行首出现换行残留字符'
          : '',
    );
  } else {
    console.log('skip risky-conpty: 仅 Windows + Bun PTY 运行');
  }
}

// ---------------------------------------------------------------------------
// 8. 实时工具事件翻译：content 数组与 args 增量
// ---------------------------------------------------------------------------
async function testLiveToolTranslation() {
  const history = {
    messages: [
      { role: 'user', content: '旧问题', timestamp: '2026-12-26T00:00:00Z', clientMessageId: 'u1' },
      { role: 'assistant', content: '旧回答', timestamp: '2026-12-26T00:00:01Z', thinking: '' },
      {
        role: 'user',
        content: '看看有哪些文件',
        timestamp: '2026-12-26T00:00:02Z',
        clientMessageId: 'u2',
      },
    ],
    session: { lastCwd: '/tmp' },
  };
  const { fakeHttp, fakeWs } = fakeChannelEnv(history);
  const sid = 'sess-live-tool';
  const ch = createTuiRuntime({ http: fakeHttp, ws: fakeWs, cwd: '/tmp', sessionId: sid });
  await ch.resumeTo(sid);
  const start = ch.translator.beginTurn();
  ch.projection.apply([start], { replay: false, wake: 'sync' });
  ch.syncFromProjection();
  const feed = (payload) => ch.handleInbound({ type: payload.type, sessionId: sid, payload });
  const argsString = '{"path":"C:\\\\Users\\\\demo\\\\package.json"}';
  const fileText = 'C:\\Users\\demo\\package.json (3 lines)\n 1→{\n 2→  "name": "demo"\n 3→}';
  feed({ type: 'assistant-thinking', text: '先读 package.json', messageId: 'm-live' });
  feed({ type: 'tool-call-start', toolCallId: 'call_read', toolName: 'read', args: '' });
  for (let i = 0; i < argsString.length; i += 7) {
    feed({
      type: 'tool-call-delta',
      toolCallId: 'call_read',
      argumentsDelta: argsString.slice(i, i + 7),
    });
  }
  feed({
    type: 'tool-call-end',
    toolCallId: 'call_read',
    toolName: 'read',
    result: { content: [{ type: 'text', text: fileText }] },
  });
  const toolRow = ch.rows.find((row) => row.kind === 'tool' && row.tool?.callId === 'call_read');
  check(
    'live-tool: args 增量写入卡片（start args 为空串不再变成 ""）',
    toolRow !== undefined &&
      toolRow.tool.argsFull === argsString &&
      toolRow.tool.argsText !== '""' &&
      toolRow.tool.argsText.includes('package.json'),
    toolRow === undefined
      ? 'no tool row'
      : JSON.stringify({ argsText: toolRow.tool.argsText, argsFull: toolRow.tool.argsFull }),
  );
  check(
    'live-tool: content 文本块数组还原为多行正文（无 JSON 转义）',
    toolRow !== undefined &&
      toolRow.tool.resultFull === fileText &&
      toolRow.tool.resultFull.includes('\n 1→{') &&
      !toolRow.tool.resultFull.includes('"type":"text"') &&
      !toolRow.tool.resultFull.includes('\\n') &&
      !toolRow.tool.resultFull.includes('\\"') &&
      toolRow.tool.resultText.startsWith('C:\\Users\\demo\\package.json'),
    toolRow === undefined
      ? 'no tool row'
      : JSON.stringify({
          resultText: toolRow.tool.resultText,
          resultFull: toolRow.tool.resultFull,
        }),
  );
  // 兼容旧形状：content 为纯字符串 / 对象 args / 图片块占位
  feed({
    type: 'tool-call-start',
    toolCallId: 'call_str',
    toolName: 'terminal',
    args: { command: 'echo hi' },
  });
  feed({
    type: 'tool-call-end',
    toolCallId: 'call_str',
    toolName: 'terminal',
    result: { content: 'plain output' },
  });
  feed({ type: 'tool-call-start', toolCallId: 'call_img', toolName: 'screenshot', args: {} });
  feed({
    type: 'tool-call-end',
    toolCallId: 'call_img',
    toolName: 'screenshot',
    result: {
      content: [
        { type: 'text', text: 'captured' },
        { type: 'image', source: { mimeType: 'image/png' } },
      ],
    },
  });
  const strRow = ch.rows.find((row) => row.kind === 'tool' && row.tool?.callId === 'call_str');
  const imgRow = ch.rows.find((row) => row.kind === 'tool' && row.tool?.callId === 'call_img');
  check(
    'live-tool: 字符串 content 与对象 args 保持兼容',
    strRow?.tool?.resultFull === 'plain output' &&
      strRow?.tool?.argsFull === '{"command":"echo hi"}',
    JSON.stringify(strRow?.tool),
  );
  check(
    'live-tool: 图片块转为 [image: mime] 占位',
    imgRow?.tool?.resultFull === 'captured\n[image: image/png]',
    JSON.stringify(imgRow?.tool),
  );
  ch.releaseContributions();
}

// ---------------------------------------------------------------------------
// 9. 帧重置残影：alt-screen 重置帧缓冲后必须整屏擦除再重绘
// ---------------------------------------------------------------------------
async function testResetRepaintGhost() {
  const prevWT = process.env.WT_SESSION;
  // 非 Windows 也走 flushResize 的同尺寸分支（needsSurfaceRepaint）。
  process.env.WT_SESSION = '1';
  try {
    const cols = 80;
    const rows = 12;
    const term = makeTerm(cols, rows);
    const chunks = [];
    const stdout = new FakeStdout(cols, rows, (data) => {
      chunks.push(data);
      term.write(data);
    });
    const build = (text) =>
      React.createElement(
        ThemeProvider,
        { theme: 'moss-night' },
        React.createElement(AlternateScreen, null, React.createElement(Text, null, text)),
      );
    const instance = await render(build('X'.repeat(60)), {
      stdout,
      stdin: process.stdin,
      stderr: process.stderr,
      exitOnCtrlC: false,
      patchConsole: false,
    });
    await sleep(300);
    const ink = instances.get(stdout);
    const before = compareModelWithTerm(ink, term, rows, cols);
    // 同尺寸 resize：flushResize 走 needsSurfaceRepaint → resetFramesForAltScreen
    chunks.length = 0;
    stdout.emit('resize');
    await sleep(350);
    const sameSizeOut = chunks.join('');
    const afterSame = compareModelWithTerm(ink, term, rows, cols);
    check(
      'reset-ghost: 同尺寸 resize 后下一帧先整屏擦除（ERASE_SCREEN）',
      sameSizeOut.includes('\x1b[2J'),
      JSON.stringify(sameSizeOut.slice(0, 120)),
    );
    check(
      'reset-ghost: 同尺寸 resize 后模型与终端逐行一致',
      before === null && afterSame === null,
      afterSame
        ? `row ${afterSame.y} model=${JSON.stringify(afterSame.model)} term=${JSON.stringify(afterSame.term)}`
        : '',
    );
    // 真实 resize：首次重排擦除 + 50ms settle 重绘也必须再次擦除
    chunks.length = 0;
    stdout.columns = 100;
    stdout.rows = 14;
    term.resize(100, 14);
    stdout.emit('resize');
    await sleep(400);
    const realOut = chunks.join('');
    const erases = (realOut.match(/\x1b\[2J/g) ?? []).length;
    const afterReal = compareModelWithTerm(ink, term, 14, 100);
    check(
      'reset-ghost: resize settle 重绘同样整屏擦除（>=2 次 ERASE_SCREEN）',
      erases >= 2,
      `erases=${erases} out=${JSON.stringify(realOut.slice(0, 160))}`,
    );
    check(
      'reset-ghost: 真实 resize 后模型与终端逐行一致',
      afterReal === null,
      afterReal
        ? `row ${afterReal.y} model=${JSON.stringify(afterReal.model)} term=${JSON.stringify(afterReal.term)}`
        : '',
    );
    instance.unmount?.();
  } finally {
    if (prevWT === undefined) delete process.env.WT_SESSION;
    else process.env.WT_SESSION = prevWT;
  }
}

// ---------------------------------------------------------------------------
// 10. 物理屏失配自愈：残字/孤儿列在 invalidatePrevFrame 后必须被整屏擦除重绘清掉
// ---------------------------------------------------------------------------
async function testTerminalDriftSelfHeal() {
  const cols = 80;
  const rows = 12;
  const term = makeTerm(cols, rows);
  const chunks = [];
  const stdout = new FakeStdout(cols, rows, (data) => {
    chunks.push(data);
    term.write(data);
  });
  const build = (text) =>
    React.createElement(
      ThemeProvider,
      { theme: 'moss-night' },
      React.createElement(AlternateScreen, null, React.createElement(Text, null, text)),
    );
  const instance = await render(build('  hello world'), {
    stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await sleep(300);
  await flushTerm(term);
  const ink = instances.get(stdout);
  const before = compareModelWithTerm(ink, term, rows, cols);
  // 物理屏第 0 行第 40 列写入一个模型空白格上的残字（模拟流式失配/reflow 后的孤儿像素）
  term.write('\x1b[1;41H' + '\u6587');
  await flushTerm(term);
  const drifted = compareModelWithTerm(ink, term, rows, cols);
  chunks.length = 0;
  ink.invalidatePrevFrame();
  instance.rerender(build('  hello world'));
  await sleep(350);
  await flushTerm(term);
  const out = chunks.join('');
  const after = compareModelWithTerm(ink, term, rows, cols);
  check(
    'drift-heal: 注入残字后物理屏 ≠ 模型（复现偏离态）',
    before === null && drifted !== null,
    `before=${before ? 'dirty' : 'clean'} drifted=${drifted ? 'dirty' : 'clean'}`,
  );
  check(
    'drift-heal: invalidatePrevFrame 触发整屏擦除重绘（帧内含 ERASE_SCREEN）',
    out.includes('\x1b[2J'),
    JSON.stringify(out.slice(0, 120)),
  );
  check(
    'drift-heal: 下一帧后物理屏收敛回模型（残字被清掉，无残留）',
    after === null,
    after
      ? `row ${after.y} model=${JSON.stringify(after.model)} term=${JSON.stringify(after.term)}`
      : '',
  );
  instance.unmount?.();
}

// ---------------------------------------------------------------------------
// 11. 强制重绘必须从当前树重新生成文本（绘制缓存不得返还旧文本）
// ---------------------------------------------------------------------------
async function testForcedRepaintRebuildsText() {
  const cols = 80;
  const rows = 10;
  const term = makeTerm(cols, rows);
  const stdout = new FakeStdout(cols, rows, (data) => term.write(data));
  const build = (text) =>
    React.createElement(
      ThemeProvider,
      { theme: 'moss-night' },
      React.createElement(AlternateScreen, null, React.createElement(Text, null, text)),
    );
  const instance = await render(build('OLD TEXT 旧文本'), {
    stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await sleep(300);
  await flushTerm(term);
  const ink = instances.get(stdout);
  // 直接改写 DOM 文本节点（绕开 React/markDirty），模拟漏失效的文本变更
  let textNode = null;
  const walk = (node) => {
    if (node.nodeName === '#text') {
      textNode = node;
      return;
    }
    for (const c of node.childNodes ?? []) {
      if (textNode === null) walk(c);
    }
  };
  walk(ink.rootNode);
  if (textNode !== null) textNode.nodeValue = 'NEW TEXT 新文本';
  ink.forceRedraw();
  await sleep(350);
  await flushTerm(term);
  const screen = ink.frontFrame.screen;
  const row0 = modelRow(screen, 0);
  const t0 = termRow(term, 0);
  check(
    'cache-guard: 强制重绘后文本来自当前树（不含旧文本）',
    row0.includes('NEW TEXT 新文本') && !row0.includes('OLD TEXT'),
    JSON.stringify({ row0, t0 }),
  );
  check(
    'cache-guard: 强制重绘后模型与终端一致',
    compareModelWithTerm(ink, term, rows, cols) === null,
    JSON.stringify({ row0, t0 }),
  );
  instance.unmount?.();
}

async function main() {
  await testContentPipeline();
  await testLayoutInvariants();
  await testModelTerminalConsistency();
  await testStreamingMarkdown();
  await testDiffEdgeCharacters();
  await testSanitizeToolText();
  await testRiskyRows();
  await testLiveToolTranslation();
  await testResetRepaintGhost();
  await testTerminalDriftSelfHeal();
  await testForcedRepaintRebuildsText();
  console.log(`\n[render-regress] ${checks - failures}/${checks} checks passed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(
    `[render-regress] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exit(1);
});
