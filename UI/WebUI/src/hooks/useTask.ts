// UI/WebUI/src/hooks/useTask.ts
// 任务 action hook：提供 sendMessage / abort / replyAsk。
// 事件流处理在 useWebSocket 中完成，本 hook 只负责发送动作。
//
// sendMessage 流程：
// 1. 确定 taskId：优先 opts.taskId > activeTaskId
// 2. 若 task 不存在（新任务），先 api.createTask 获取 task.id（= sessionId）
// 3. 若该 session 正在生成，立即中断旧流：task.abort + 清理 pending + finalizeStreamingMessages
// 4. 生成 runId（用于隔离不同 run 的事件）
// 5. 写入用户消息到 store
// 6. wsClient.send({type:'task.stream', sessionId, payload:{message,model,cwd,runId}})
//
// command/skill 一次性注入：TaskInput 在发送前已完成模板渲染（$ARGUMENTS 替换），
// 本 hook 收到的 text 即最终文本，直接透传。

import { useCallback } from 'react';

import { api } from '../api/http';
import { wsClient } from '../api/ws';
import { buildMentionLookups, stripMentionTokens } from '../components/shared/mention-data';
import { i18n } from '../i18n';
import { stripAttachmentBlock } from '../lib/attachment-block';
import { stripInjectBlock } from '../lib/inject-block';
import { pendingAssistant, pendingGuideRunIds, pendingRunId } from '../lib/pending-assistant';
import { flushPending, resetStreamBuffer } from '../lib/stream-buffer';
import { resolveWorkingDirectoryName } from '../lib/utils';
import { fileNameOf } from '../render/file/detector';
import { useStore } from '../store';
import type { AskOutcome, TaskGroup, TaskItem, TaskMessage } from '../types/api';

function genId(): string {
  return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function genRunId(): string {
  return `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 目录→分组名：按当前工作目录派生（文件夹名 / 本机模式 → "本机"组）。
 * 分组的查/建由后端 createTask(deriveGroupName) 一次完成（前端免 2 次串行往返）。
 */
function deriveGroupName(workingDirectory: string): string {
  return resolveWorkingDirectoryName(workingDirectory) ?? i18n.t('directoryPicker.system');
}

/**
 * 新建任务（同 id 幂等）：最多 3 次退避重试。
 * 必须**先**拿到服务端权威分组再开跑，否则乐观任务会先挂到 default，随后才被移走。
 */
async function createTaskWithRetry(
  title: string,
  groupName: string,
  id: string,
): Promise<{ task: TaskItem; group?: TaskGroup } | null> {
  const delays = [0, 150, 450];
  for (const ms of delays) {
    if (ms > 0) await new Promise<void>((r) => setTimeout(r, ms));
    try {
      return await api.createTask(title, undefined, groupName, id);
    } catch {
      /* 网络/引擎未就绪：退避后重试 */
    }
  }
  return null;
}

export function useTask() {
  const addMessage = useStore((s) => s.addMessage);
  const setActiveSession = useStore((s) => s.setActiveSession);
  const setActiveTaskId = useStore((s) => s.setActiveTaskId);
  const beginRun = useStore((s) => s.beginRun);
  const setSending = useStore((s) => s.setSending);
  const setStopping = useStore((s) => s.setStopping);
  const touchTask = useStore((s) => s.touchTask);
  const removePendingAsk = useStore((s) => s.removePendingAsk);
  const removePendingConfirm = useStore((s) => s.removePendingConfirm);
  const markPendingAuto = useStore((s) => s.markPendingAuto);

  const sendMessage = useCallback(
    async (
      text: string,
      opts?: {
        taskId?: string;
        sessionId?: string;
        attachments?: string[];
        /** 新建会话时就绪回调（同步触发）：调用方据此立即导航，实现「点发送即刻进入任务页」 */
        onSessionReady?: (sessionId: string) => void;
        /**
         * 是否把该会话置为全局活跃会话（默认 true；主对话发送）。
         * 侧边对话发送传 false：不修改 activeSessionId / activeTaskId，避免抢占主对话全局指针。
         */
        activate?: boolean;
      },
    ): Promise<string | undefined> => {
      if (!text.trim()) return undefined;
      // command/skill 的一次性注入渲染在 TaskInput 已完成，此处收到的即为最终文本
      const content = text.trim();
      // 附件绝对路径（纯路径引用）：随消息透传到后端结构化字段，供前端渲染附件卡片
      const attachments = opts?.attachments;

      const state = useStore.getState();

      // 1. 确定 taskId / sessionId
      let taskId = opts?.taskId !== undefined ? opts.taskId : (state.activeTaskId ?? '');
      let sessionId = opts?.sessionId ?? '';
      // 是否本次新建了会话（空白页首条消息）：决定是否在写入消息后触发即时导航回调
      let createdNew = false;
      // 新建任务的待落库信息：拿到服务端权威分组后才发送 task.stream
      let pendingNewTask: { id: string; title: string; groupName: string } | null = null;

      // 2. 若无 sessionId，尝试从已有 task 获取或创建新 task
      if (!sessionId) {
        if (taskId) {
          // 已有 task：task.id 即 sessionId（简化模型）
          const existingTask = state.tasks.find((t) => t.id === taskId);
          sessionId = existingTask?.sessionId ?? existingTask?.id ?? taskId;
        } else {
          // 新任务：前端预分配会话 id（task.id 即 sessionId），同步完成「乐观任务」写入后，
          // 由调用方（onSessionReady）立即导航 —— 实现「点发送即刻进入任务页」，无任何中间过渡帧。
          // 分组派生交给后端（deriveGroupName 一次往返内完成「查组/建组/归类」）。
          // 标题取「剥离附件块 + 命令注入块 + 内联 token 后的正文」（只发附件/只引文件时不显示路径）；
          // 用户正文为空（如只发 /命令）时回退：附件文件名 → 模板正文 → 可见文本（永不回退到含哨兵的原文）
          const localId =
            (crypto as { randomUUID?: () => string }).randomUUID?.() ??
            `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          sessionId = localId;
          taskId = localId;
          createdNew = true;
          const lookups = buildMentionLookups(
            state.commands,
            state.skills,
            state.agents,
            state.workspaces,
          );
          const visible = stripInjectBlock(stripAttachmentBlock(content));
          const derivedTitle = (
            stripMentionTokens(visible, lookups) ||
            (attachments?.[0] ? fileNameOf(attachments[0]) : '') ||
            stripMentionTokens(stripInjectBlock(content), lookups) ||
            visible
          ).slice(0, 50);
          // 自动生成标题开启时，新任务先统一命名为「新任务」，实际标题由后端按首条问题即时生成
          const autoTitleEnabled = state.appConfig?.general?.autoTitle?.enabled === true;
          const title = autoTitleEnabled ? i18n.t('sidebar.newTask') : derivedTitle;
          const groupName = deriveGroupName(state.workingDirectory);
          // 不在此处乐观插入 default：先由后端（deriveGroupName）解析/创建分组，
          // 拿到权威条目后再写入 store —— 新会话第一次出现就在正确分组里。
          pendingNewTask = { id: localId, title, groupName };
        }
      }

      // 活跃置顶：已有任务发送消息时乐观置顶（新建任务落库时已置顶；后端 touchTask 持久化）
      if (taskId) touchTask(taskId);

      // 3. 若该 session 正在生成，根据跟进行为决定处理方式
      if (state.generatingBySession[sessionId]) {
        const behavior = state.followUpBehavior;

        if (behavior === 'queue') {
          // 排队模式：消息加入队列，不中断当前任务
          setSending(sessionId, true);
          try {
            const queuedMsg = {
              id: genId(),
              content,
              timestamp: new Date().toISOString(),
              ...(attachments ? { attachments } : {}),
            };
            useStore.getState().addToMessageQueue(sessionId, queuedMsg);
            return taskId;
          } finally {
            // 入队即视为本次发送完成（转圈结束，随后仍显示停止按钮）
            setSending(sessionId, false);
          }
        }

        // 引导模式：发送 task.guide，后端在工具调用完成后中止旧 run 并启动新 run
        setSending(sessionId, true);
        try {
          const guideRunId = genRunId();
          // 关键：不提前 terminateRun / beginRun。引导消息要等后端「当前工具调用完成」才生效，
          // 这段窗口内必须继续显示旧 run 的流；提前切 runId 会让旧 run 的全部分片被 runId 过滤
          // 丢弃（前端只剩「响应中」、内容整轮缺失）。guideRunId 进入待生效队列，
          // 后端续跑时随 task.done.nextRunId 返回，本地再无缝承接。
          pendingGuideRunIds.enqueue(sessionId, guideRunId);

          // clientMessageId：本地乐观消息与服务端持久化副本同身份（尾部补齐时按 id 去重）
          const guideClientMessageId = genId();
          const userMsg: TaskMessage = {
            id: guideClientMessageId,
            clientMessageId: guideClientMessageId,
            role: 'user',
            content,
            ...(attachments ? { attachments } : {}),
            timestamp: new Date().toISOString(),
          };
          addMessage(sessionId, userMsg);

          wsClient.send({
            type: 'task.guide',
            sessionId,
            payload: {
              message: content,
              runId: guideRunId,
              attachments,
              clientMessageId: guideClientMessageId,
            },
          });
          return taskId;
        } finally {
          setSending(sessionId, false);
        }
      }

      // 4. 生成 runId（前端生成，后端原样注入事件，用于 run 级别隔离）
      // 发送态覆盖「导航 → 新会话落任务 → WS 下发」全过程；finally 保证结束必清除
      setSending(sessionId, true);
      try {
        const runId = genRunId();
        pendingRunId.set(sessionId, runId);

        // 自动模式：已有会话读会话状态；新建会话（createdNew）读空白页草稿开关。
        // 必须在 setActiveSession 之前落下「自动意图待确认」：新会话在首次选模结果广播前
        // 没有会话级 autoModel，选择器会先回退显示默认/上次手动选择的模型名。
        const sessionAutoState = state.autoModelBySession[sessionId];
        const autoMode = sessionAutoState
          ? sessionAutoState.enabled === true
          : createdNew
            ? state.draftAutoModel
            : false;
        if (autoMode && sessionAutoState?.enabled !== true) {
          markPendingAuto(sessionId);
        }

        if (opts?.activate !== false) {
          setActiveSession(sessionId);
          if (taskId) setActiveTaskId(taskId);
        }

        // 5. 写入用户消息
        // clientMessageId：本地乐观消息与服务端持久化副本同身份，
        // 一轮结束后尾部补齐时按 id 天然去重（避免同一条消息渲染两份）
        const clientMessageId = genId();
        const userMsg: TaskMessage = {
          id: clientMessageId,
          clientMessageId,
          role: 'user',
          content,
          ...(attachments ? { attachments } : {}),
          timestamp: new Date().toISOString(),
        };
        addMessage(sessionId, userMsg);
        // 统一 run 入口：记录 runId/epoch + 点亮生成态 + 清除错误/停止态
        beginRun(sessionId, runId);

        // 新建会话：消息与运行态已写入 store，此刻通知调用方立即导航到任务页
        //（同一同步栈内触发；配合 navigate 的 flushSync 实现零过渡帧）
        if (createdNew && taskId) opts?.onSessionReady?.(taskId);

        // 5.5 新建会话先落任务（同 id 幂等 + 重试），拿到服务端权威分组后再开跑。
        // 这是「首次执行被归到 default、过一会儿才移到正确分组」的根治点：
        // 侧边栏条目从出现的第一帧起就在正确分组里，不存在中间态。
        if (pendingNewTask) {
          const created = await createTaskWithRetry(
            pendingNewTask.title,
            pendingNewTask.groupName,
            pendingNewTask.id,
          );
          const st = useStore.getState();
          if (created) {
            if (created.group && !st.taskGroups.some((g) => g.id === created.group!.id)) {
              // 新分组展开：新建任务必须立即可见
              st.addTaskGroup({ ...created.group, expanded: true });
            }
            if (st.tasks.some((t) => t.id === created.task.id)) {
              st.updateTask(created.task.id, created.task);
            } else {
              st.addTask(created.task);
            }
          } else if (!st.tasks.some((t) => t.id === pendingNewTask!.id)) {
            // 后端不可达：降级为本地占位会话（仍可正常对话），分组按同名分组兜底
            const nowIso = new Date().toISOString();
            const fallbackGroupId =
              st.taskGroups.find((g) => g.name === pendingNewTask!.groupName)?.id ?? 'default';
            // 默认分组不再由后端常驻返回：本地降级时按需补一个分组，避免任务无组可挂
            if (!st.taskGroups.some((g) => g.id === fallbackGroupId)) {
              st.addTaskGroup({
                id: fallbackGroupId,
                name: i18n.t('sidebar.defaultGroup'),
                expanded: true,
              });
            }
            st.addTask({
              id: pendingNewTask.id,
              title: pendingNewTask.title,
              groupId: fallbackGroupId,
              createdAt: nowIso,
              updatedAt: nowIso,
              sessionId: pendingNewTask.id,
              sideChats: [],
            });
          }
        }

        // 6. 通过 WS 发送流式任务请求（带 runId + agentId + 权限模式）
        wsClient.send({
          type: 'task.stream',
          sessionId,
          payload: {
            message: content,
            // 前端消息 id（后端随用户消息持久化，前端据此与本地乐观副本对齐去重）
            clientMessageId,
            // 附件绝对路径（后端结构化字段持久化 + 前端渲染卡片）
            attachments,
            model: autoMode ? 'auto' : state.currentModel || undefined,
            workspaceId: state.currentWorkspaceId || undefined,
            cwd: state.workingDirectory || undefined,
            runId,
            // 权限模式（会话级覆盖优先，缺省回退全局默认；后端 safety 统一决策）
            permissionMode: state.permissionModeBySession[sessionId] ?? state.permissionMode,
          },
        });

        return taskId;
      } finally {
        // 发送流程完成（含新会话落库 + WS 下发）→ 结束转圈，按真实生成态显示发送/停止
        setSending(sessionId, false);
      }
    },
    [
      addMessage,
      setActiveSession,
      setActiveTaskId,
      beginRun,
      setSending,
      touchTask,
      markPendingAuto,
    ],
  );

  const abort = useCallback(
    (sessionIdOverride?: string, opts?: { forSend?: boolean }) => {
      const sid = sessionIdOverride ?? useStore.getState().activeSessionId;
      if (!sid) return;
      const st = useStore.getState();
      const runId = st.activeRunBySession[sid]?.runId ?? pendingRunId.get(sid);

      // 1) 本地立即终止：记入终止集合 + 定稿本轮消息（写入 streamEndedAt 屏障）。
      //    不再删除 pendingRunId —— 删除会让 runId 过滤失效，旧 run 的迟到分片
      //    反而被放行，表现为「点了停止还在输出」。
      st.terminateRun(sid, runId);
      // 手动停止是本地权威决策：立即从分组运行集合移除，不等后端 running:false。
      // 若后端实际仍在跑，随后的 task.updated(running:true) 会重新加回。
      st.clearGroupRunningSession(sid);
      st.touchSessionRuntime(sid);

      // 2) 先冲刷再强制清空流缓冲：缓冲里尚未应用的分片随后会因 streamEndedAt 被丢弃，
      //    force 绕过「生成中跳过清理」的保护（旧实现正是因此留下大量残片）。
      flushPending();
      resetStreamBuffer(sid, { force: true });

      // 3) 流式身份清理（后续新一轮会重新建立）
      pendingAssistant.delete(sid);
      // 4) 尚未生效的引导随停止作废（后端已中止，不会再续跑）
      pendingGuideRunIds.clear(sid);

      // 5) 控制消息：连接断开时只保留最后一条（不随业务消息无限排队）
      wsClient.sendControl({ type: 'task.abort', sessionId: sid });

      if (opts?.forSend) {
        // 中断发送：随后的 sendMessage 立即 beginRun，不显示停止转圈
        setStopping(sid, false);
      } else {
        // 停止转圈最多 3s 自动复位（后端 task.aborted 会提前清除），杜绝「转圈不恢复」
        setStopping(sid, true);
        window.setTimeout(() => {
          const cur = useStore.getState();
          if (cur.stoppingBySession[sid]) cur.setStopping(sid, false);
        }, 3000);
      }
    },
    [setStopping],
  );

  /** 编辑队列消息：移出队列并把内容（含附件）回填到消息发送框，供用户继续编辑后发送 */
  const editQueuedMessage = useCallback((sessionId: string, messageId: string) => {
    const item = useStore.getState().takeFromMessageQueue(sessionId, messageId);
    if (!item) return;
    useStore.getState().injectComposer(item.content, item.attachments, undefined, sessionId);
  }, []);

  /** 中断发送：移出队列 → 中断当前运行 → 立即发送该消息（不等待本轮结束） */
  const sendQueuedNow = useCallback(
    async (sessionId: string, messageId: string) => {
      const item = useStore.getState().takeFromMessageQueue(sessionId, messageId);
      if (!item) return;
      // 先 abort（forSend：同步释放生成态、不显示停止转圈），再发送，避免 sendMessage 再次进入排队分支
      abort(sessionId, { forSend: true });
      await sendMessage(item.content, { taskId: sessionId, attachments: item.attachments });
    },
    [abort, sendMessage],
  );

  const replyAsk = useCallback(
    (sessionId: string, toolCallId: string, outcome: AskOutcome) => {
      const ask = useStore
        .getState()
        .pendingAsks.find((a) => a.sessionId === sessionId && a.toolCallId === toolCallId);
      if (!ask) return;
      wsClient.send({
        type: 'tool.ask.reply',
        sessionId: ask.sessionId,
        payload: { toolCallId, action: outcome.action, answers: outcome.answers },
      });
      removePendingAsk(ask.sessionId, toolCallId);
    },
    [removePendingAsk],
  );

  const replyConfirm = useCallback(
    (
      sessionId: string,
      toolCallId: string,
      ok: boolean,
      remember?: 'session' | 'project' | 'global',
    ) => {
      const cf = useStore
        .getState()
        .pendingConfirms.find((c) => c.sessionId === sessionId && c.toolCallId === toolCallId);
      if (!cf) return;
      wsClient.send({
        type: 'tool.confirm.reply',
        sessionId: cf.sessionId,
        payload: { toolCallId, ok, remember },
      });
      removePendingConfirm(cf.sessionId, toolCallId);
    },
    [removePendingConfirm],
  );

  return { sendMessage, abort, replyAsk, replyConfirm, editQueuedMessage, sendQueuedNow };
}
