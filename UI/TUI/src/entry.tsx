// UI/TUI/src/entry.tsx
// MOSS TUI 进程入口：解析参数 → 发现后端 → 建立 Channel → 渲染 Chat。
//
// 参数：
//   --api <url>        后端地址（缺省读 ~/.moss/moss.pid）
//   --session <id>     直接恢复某个会话
//   --cwd <path>       会话工作目录（缺省 process.cwd）
//   --lang <zh|en>     界面语言（缺省读 ~/.moss/config 的 server.locale）
//   --theme <name>     主题（缺省读 TUI 偏好）
//   --inline           退回主屏（inline）模式；缺省为全屏（alt-screen）
//   --selftest         无头渲染一帧后退出（构建自检）
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import React, { type ReactNode } from 'react';

import { type BackendNotice, ensureBackendTarget } from './api/autostart';
import { MossHttpClient } from './api/http';
import { MossWsClient } from './api/ws';
import { setActiveBrand } from './branding';
import { PermissionStore } from './channel/permissions';
import { QuestionStore } from './channel/questions';
import { BootScreen } from './components/BootScreen';
import { ChatErrorBoundary } from './components/ChatErrorBoundary';
import { ThemeProvider } from './components/design-system/ThemeProvider';
import { MossMark } from './components/MossMark';
import { PageMargin } from './components/PageMargin';
import { isLang, type Lang, setLang, t } from './i18n';
import { setFatalErrorSink } from './ink/update-overflow-guard';
import { appendCrashLog, serializeCrashDetail } from './lib/crash-detail';
import { logError } from './lib/log';
import { readTuiPrefs } from './store/prefs';
import { mossDataDir } from './store/prefs';
import { applyPageMargin, normalizePageMargin } from './tui-display-prefs';
import { render } from './ui';
import { AlternateScreen, Box, Text } from './ui';
import { createTuiRuntime } from './view/runtime';

interface CliArgs {
  api?: string;
  session?: string;
  cwd?: string;
  lang?: Lang;
  theme?: string;
  /** 强制主屏（inline）模式：终端自身滚动条/鼠标保持原生行为。 */
  inline?: boolean;
  /** 强制全屏（alt-screen）模式。 */
  fullscreen?: boolean;
  selftest: boolean;
  /** 连接后端并输出诊断信息后退出（不进入交互界面）。 */
  probe: boolean;
  /** 发送一条消息并等待本轮结束（端到端自检）。 */
  probeSend?: string;
}

/** 解析命令行参数。 */
function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { selftest: false, probe: false };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    const next = (): string | undefined => argv[index + 1];
    if (token === '--api') {
      args.api = next();
      index++;
    } else if (token === '--session') {
      args.session = next();
      index++;
    } else if (token === '--cwd') {
      args.cwd = next();
      index++;
    } else if (token === '--lang') {
      const value = next();
      if (isLang(value)) args.lang = value;
      index++;
    } else if (token === '--theme') {
      args.theme = next();
      index++;
    } else if (token === '--inline') {
      args.inline = true;
    } else if (token === '--fullscreen') {
      args.fullscreen = true;
    } else if (token === '--selftest') {
      args.selftest = true;
    } else if (token === '--probe') {
      args.probe = true;
    } else if (token === '--probe-send') {
      args.probeSend = next();
      index++;
    }
  }
  return args;
}

/** 读取 MOSS 后端配置里的界面语言（缺省 zh）。 */
function readBackendLang(): Lang {
  try {
    const path = join(mossDataDir(), 'config', 'config.json');
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { server?: { locale?: unknown } };
    return isLang(parsed.server?.locale) ? (parsed.server.locale as Lang) : 'zh';
  } catch {
    return 'zh';
  }
}

/**
 * 全屏（alt-screen）决策，优先级：命令行 > 偏好 > 环境变量 > 默认全屏。
 *
 * 全屏是 MOSS 的入口默认（lite-profile 的 `fullscreen: true`）：终端尺寸
 * 变化时整屏原子重绘，不会把每一帧推进 scrollback，鼠标/滚轮/选择也才有宿主。
 * 想保留终端原生滚动条时用 `--inline` 或 `MOSS_TUI_INLINE=1`。
 * @param args - 命令行参数。
 * @param prefs - TUI 本地偏好。
 * @returns 是否使用全屏（alt-screen）模式。
 */
function resolveFullscreen(args: CliArgs, prefs: ReturnType<typeof readTuiPrefs>): boolean {
  if (args.inline === true) return false;
  if (args.fullscreen === true) return true;
  if (prefs.fullscreen !== undefined) return prefs.fullscreen;
  return process.env.MOSS_TUI_INLINE !== '1';
}

/** 无头自检：渲染一帧图标 + 标题后退出。 */
async function runSelftest(): Promise<void> {
  const instance = await render(
    React.createElement(ThemeProvider, {
      theme: 'moss-night',
      children: React.createElement(
        Box,
        { flexDirection: 'column' },
        React.createElement(MossMark, {}),
        React.createElement(Text, { bold: true }, 'MOSS'),
      ),
    }),
    { patchConsole: false },
  );
  await new Promise((resolve) => setTimeout(resolve, 120));
  instance.unmount();
  process.stdout.write('MOSS TUI selftest ok\n');
}

/** 主入口。 */
async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.selftest) {
    await runSelftest();
    return;
  }
  // 无终端且不是诊断模式时先退出：不能为了自举后端在 CI/管道里留下守护进程。
  if (!args.probe && args.probeSend === undefined && !process.stdin.isTTY) {
    process.stderr.write('[moss-tui] 需要交互式终端（TTY）。管道/重定向模式下请改用 --probe。\n');
    process.exit(1);
  }
  const prefs = readTuiPrefs();
  const lang = args.lang ?? prefs.lang ?? readBackendLang();
  setLang(lang);

  const interactive = !args.probe && args.probeSend === undefined;
  const fullscreen = resolveFullscreen(args, prefs);
  const theme = args.theme ?? prefs.theme ?? 'moss-night';
  const rootNode = (content: ReactNode): React.ReactElement =>
    React.createElement(ThemeProvider, {
      theme,
      children: fullscreen ? React.createElement(AlternateScreen, null, content) : content,
    });

  let instanceRef: Awaited<ReturnType<typeof render>> | undefined;
  let bootStatus = t('boot-starting-kernel');
  if (interactive) {
    // PageMargin / 品牌都是模块级 store，PageMargin 组件在 Chat 之上读取它们，
    // 所以必须在首帧之前写入（否则首帧是无页边距的布局，第二帧才跳变）。
    applyPageMargin(normalizePageMargin(prefs.pageMargin ?? 'normal'));
    setActiveBrand('moss');
    // 启动内核步骤：先展示启动画面，等后端可及 + 实时通道就绪后再进入交互界面。
    instanceRef = await render(rootNode(React.createElement(BootScreen, { status: bootStatus })), {
      exitOnCtrlC: false,
      patchConsole: false,
    });
    setFatalErrorSink((error) => {
      const err = error instanceof Error ? error : new Error(String(error));
      if (instanceRef !== undefined) return instanceRef.recoverFromError(err);
      try {
        logError(err);
        appendCrashLog(serializeCrashDetail(err));
      } catch {
        // Diagnostics must never escalate.
      }
      return true;
    });
  }
  const showBootStatus = (status: string): void => {
    if (!interactive || instanceRef === undefined || status === bootStatus) return;
    bootStatus = status;
    instanceRef.rerender(rootNode(React.createElement(BootScreen, { status: bootStatus })));
  };
  const bootStatusOfNotice = (notice: BackendNotice): string => {
    if (notice.kind === 'autostart') return t('boot-auto-starting-kernel');
    if (notice.kind === 'waiting') return t('boot-waiting-kernel');
    return bootStatus;
  };

  // 后端解析：显式 --api → PID 文件 → 自动拉起（见 backend-autostart.ts）。
  let resolution: Awaited<ReturnType<typeof ensureBackendTarget>>;
  try {
    resolution = await ensureBackendTarget(
      args.api,
      interactive
        ? { onNotice: (notice) => showBootStatus(bootStatusOfNotice(notice)) }
        : undefined,
    );
  } catch (error) {
    instanceRef?.unmount();
    throw error;
  }
  if (resolution.target === undefined) {
    instanceRef?.unmount();
    process.stderr.write(`[moss-tui] ${resolution.error ?? '未找到可用的 MOSS 后端。'}\n`);
    process.exit(1);
  }
  const backend = resolution.target;
  const http = new MossHttpClient(backend);

  if (args.probe) {
    const ws = new MossWsClient({ url: `ws://127.0.0.1:${backend.port}/ws`, onMessage: () => {} });
    const probeChannel = createTuiRuntime({
      http,
      ws,
      cwd: args.cwd ?? process.cwd(),
      ...(args.session !== undefined ? { sessionId: args.session } : {}),
    });
    await probeChannel.start();
    const sessions = await probeChannel.listSessions();
    const models = await probeChannel.listModels();
    const skills = await probeChannel.listSkills();
    process.stdout.write(
      `${JSON.stringify(
        {
          backend: backend.baseUrl,
          sessionId: probeChannel.sessionId,
          model: probeChannel.model,
          provider: probeChannel.provider,
          sessions: sessions.length,
          models: models.length,
          skills: skills?.length ?? 0,
          rows: probeChannel.rows.length,
          cwd: probeChannel.cwd,
        },
        null,
        2,
      )}\n`,
    );
    probeChannel.releaseContributions();
    return;
  }

  if (args.probeSend !== undefined) {
    let sendChannel: ReturnType<typeof createTuiRuntime> | undefined;
    const ws = new MossWsClient({
      url: `ws://127.0.0.1:${backend.port}/ws`,
      onMessage: (message) => sendChannel?.handleInbound(message),
    });
    const probeChannel = createTuiRuntime({
      http,
      ws,
      cwd: args.cwd ?? process.cwd(),
      ...(args.session !== undefined ? { sessionId: args.session } : {}),
    });
    sendChannel = probeChannel;
    await probeChannel.start();
    probeChannel.submit(args.probeSend);
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const hasAssistant = probeChannel.rows.some((row) => row.kind === 'assistant');
      if (!probeChannel.working && hasAssistant) break;
    }
    const assistant = [...probeChannel.rows].reverse().find((row) => row.kind === 'assistant');
    process.stdout.write(
      `${JSON.stringify(
        {
          sessionId: probeChannel.sessionId,
          rows: probeChannel.rows.length,
          rowsDetail: probeChannel.rows.map((row) => ({
            kind: row.kind,
            text: String(row.text ?? '').slice(0, 80),
          })),
          working: probeChannel.working,
          status: probeChannel.status,
          assistantText: assistant !== undefined ? String(assistant.text ?? '').slice(0, 400) : '',
          notifications: probeChannel.notifications.map((item) => item.text),
        },
        null,
        2,
      )}\n`,
    );
    probeChannel.releaseContributions();
    return;
  }

  const questionStore = new QuestionStore();
  const permissionStore = new PermissionStore();

  let channelRef: ReturnType<typeof createTuiRuntime> | undefined;
  let ws: MossWsClient;
  const wsClient = new MossWsClient({
    url: `ws://127.0.0.1:${backend.port}/ws${backend.token === '' ? '' : `?token=${encodeURIComponent(backend.token)}`}`,
    onMessage: (message) => channelRef?.handleInbound(message),
    onReconnect: () => {
      const sessionId = channelRef?.sessionId ?? '';
      if (sessionId !== '') ws.send({ type: 'session.subscribe', sessionId });
      channelRef?.handleTransportReconnect();
    },
  });
  ws = wsClient;

  const channel = createTuiRuntime({
    http,
    ws: wsClient,
    ...(args.session !== undefined ? { sessionId: args.session } : {}),
    cwd: args.cwd ?? process.cwd(),
    requestExit: () => {
      void instanceRef?.waitUntilExit().then(() => process.exit(0));
    },
    questionStore: {
      ask: (request, options) => questionStore.ask(request as never, options),
    },
    permissionStore: {
      park: (ask) => permissionStore.park(ask as never),
    },
  });
  channelRef = channel;

  const instance = instanceRef;
  if (instance === undefined) throw new Error('interactive render not initialized');
  showBootStatus(t('boot-connecting-kernel'));

  // channel.start() 已等待 WebSocket OPEN 与初始数据拉取；完成后在同一根节点内
  // 用 Chat 替换 BootScreen（ThemeProvider / AlternateScreen 不卸载，不闪屏）。
  // Chat 及整棵界面树延迟到首帧 BootScreen 之后加载/求值，缩短 TUI 首帧时间。
  await channel.start();
  const { Chat } = await import('./screens/Chat');
  const chatNode = React.createElement(Chat, {
    channel,
    questionStore,
    approvalStore: permissionStore,
    // 全屏 = AlternateScreen（DEC 1049 + SGR 鼠标跟踪）：resize 原子重绘、
    // 滚轮/点击/选择才有宿主；inline 模式保留终端原生滚动条。
    fullscreen,
    onExit: () => {
      channel.releaseContributions();
      process.exit(0);
    },
  } as never);
  // 规范装配顺序：AlternateScreen 在外（按真实终端行数定高），
  // PageMargin 在内（把内容区尺寸收窄后下传）。反了会让页边距自己撑出屏幕。
  // ChatErrorBoundary 位于 AlternateScreen 内侧：聊天子树渲染出错时不卸载
  // AlternateScreen（不会退出全屏/清屏），而是就地显示错误页并保持进程存活。
  const body = React.createElement(
    ChatErrorBoundary,
    {
      onFatal: (error: Error) => {
        channel.releaseContributions();
        process.stderr.write(`[moss-tui] ${error.stack ?? error.message}\n`);
        process.exit(1);
      },
    },
    React.createElement(PageMargin, null, chatNode),
  );
  instance.rerender(rootNode(body));
  await instance.waitUntilExit();
  channel.releaseContributions();
}

main().catch((error: unknown) => {
  process.stderr.write(
    `[moss-tui] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
