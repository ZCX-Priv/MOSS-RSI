// UI/TUI/src/components/JobsPanel.tsx
import React from 'react';

import { t } from '../i18n';
import { isPlainReturnInput } from '../lib/modifiers';
import { isMinimalUiMode } from '../minimal-ui-mode';
import {
  type BackgroundJobState,
  type BackgroundJobStatus,
  formatJobDuration,
  JOBS_MAX_OUTPUT_LINES,
  type JobTimelineEvent,
} from '../view/jobs';
import type { Theme } from '../theme';
import {
  Box,
  ScrollBox,
  type ScrollBoxHandle,
  Text,
  useAnimationFrame,
  useInput,
  useTerminalSize,
} from '../ui';
import { jobCommandRows, JobProgress, JobSection } from './chat/JobCard';
import { Divider } from './design-system/Divider';
import { Markdown } from './Markdown';
import type { PanelKeyHandler } from './side-panel/types';
import { usePanelInput } from './side-panel/usePanelInput';
import { ExitButton } from './SubagentDashboard';

/**
 * 名册行的纯宽度→列分配（保持无副作用，以便
 * 回归测试能直接断言表格）。此名册中没有 pid 列。
 * 在侧面板中，命令在 id 与状态标题下方获得一个换行行；
 * 全屏则保留灵活的内联标签列。
 */
interface JobsRowColumns {
  readonly showProgress: boolean;
  readonly showDuration: boolean;
  readonly showStatus: boolean;
  readonly idWidth: number;
  readonly statusWidth: number;
  /** 全屏时标签保留在标题中；面板行将其放在下方。 */
  readonly labelWrap: boolean;
}

function resolveJobsRowColumns(width: number): JobsRowColumns {
  if (width >= 52)
    return {
      showProgress: true,
      showDuration: true,
      showStatus: true,
      idWidth: 9,
      statusWidth: 9,
      labelWrap: false,
    };
  if (width >= 44)
    return {
      showProgress: false,
      showDuration: true,
      showStatus: true,
      idWidth: 9,
      statusWidth: 9,
      labelWrap: false,
    };
  if (width >= 34)
    return {
      showProgress: false,
      showDuration: true,
      showStatus: true,
      idWidth: 8,
      statusWidth: 6,
      labelWrap: false,
    };
  return {
    showProgress: false,
    showDuration: false,
    showStatus: true,
    idWidth: 7,
    statusWidth: 6,
    labelWrap: false,
  };
}

interface JobsPanelProps {
  jobs: readonly BackgroundJobState[];
  /** 打开时聚焦此任务（点击记录卡片会打开面板并定位到其
   *  任务）；id 缺省或未知时回退到名单首项。 */
  initialFocusId?: string;
  /** 面板变体的聚焦通道：意图与 initialFocusId 相同但可重复触发
   *  （每次请求递增 nonce，因此两次点击同一卡片都会重新聚焦）。
   *  默认（全屏）变体忽略此项。 */
  focusRequest?: { readonly id: string | null; readonly nonce: number } | null;
  onClose?: () => void;
  /** 终止聚焦的活跃任务（以会话权限调用 `job_kill`）。 */
  onKill: (id: string) => void;
  /** 在面板显示聚焦任务的输出期间保持其尾部新鲜
   *  （针对按需读取输出的后端）；返回取消监视函数。 */
  onWatchOutput?: (id: string) => () => void;
  /** 将聚焦的任务附加到下一条提交的消息。仅面板模式。 */
  onSendToChat?: (job: BackgroundJobState) => void;
  /** 'panel' 挂载在侧边栏宿主内（无外部内边距、宿主拥有
   *  外框、键盘输入经由 usePanelInput）。默认值逐字节保持全屏
   *  行为。 */
  variant?: 'default' | 'panel';
  /** 面板变体：宿主报告焦点/可见性；非活动面板保留
   *  其状态但不接收按键并暂停时钟。 */
  focused?: boolean;
  visible?: boolean;
}

function statusInfo(status: BackgroundJobStatus): {
  glyph: string;
  label: string;
  color: keyof Theme | undefined;
} {
  const minimalUi = isMinimalUiMode();
  switch (status) {
    case 'completed':
      return {
        glyph: minimalUi ? '+' : '*',
        label: t('jobs-status-completed'),
        color: minimalUi ? undefined : 'success',
      };
    case 'failed':
      return {
        glyph: minimalUi ? 'x' : '*',
        label: t('jobs-status-failed'),
        color: minimalUi ? undefined : 'error',
      };
    case 'killed':
      return {
        glyph: minimalUi ? 'x' : '*',
        label: t('jobs-status-killed'),
        color: minimalUi ? undefined : 'error',
      };
    case 'stopping':
      return {
        glyph: minimalUi ? '|' : '*',
        label: t('jobs-status-stopping'),
        color: minimalUi ? undefined : 'warning',
      };
    default:
      return {
        glyph: minimalUi ? '|' : '*',
        label: t('jobs-status-running'),
        color: minimalUi ? undefined : 'warning',
      };
  }
}

function isTerminalStatus(status: BackgroundJobStatus): boolean {
  return status === 'completed' || status === 'killed' || status === 'failed';
}

/** 12.3 KB / 1.4 MB —— 详情块的字节计数器。 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 将一个作业的镜像输出尾部按渲染运行分组：连续 stdout
 * 行成为一个 markdown 文档（子代理作业的报告渲染为
 * 散文；纯 shell 日志走 markdown 快速文本路径），而 stderr
 * 行保持红色单行，日志行保持暗淡斜体叙述，
 * `gapBefore` 标记成为运行之间的独立横幅。
 */
type OutputRun =
  | { kind: 'gap' }
  | { kind: 'markdown'; text: string }
  | { kind: 'stderr'; text: string }
  | { kind: 'log'; text: string };

function renderOutputRuns(job: BackgroundJobState): OutputRun[] {
  const runs: OutputRun[] = [];
  let markdown: string[] = [];
  const flush = (): void => {
    if (markdown.length === 0) return;
    runs.push({ kind: 'markdown', text: markdown.join('\n') });
    markdown = [];
  };
  for (const line of job.outputLines ?? []) {
    if (line.gapBefore === true) {
      flush();
      runs.push({ kind: 'gap' });
    }
    if (line.channel === 'stderr') {
      flush();
      runs.push({ kind: 'stderr', text: line.text });
    } else if (line.channel === 'log') {
      flush();
      runs.push({ kind: 'log', text: line.text });
    } else {
      markdown.push(line.text);
    }
  }
  flush();
  return runs;
}

function JobRowLine({
  job,
  focused,
  armed,
  columns,
  onFocus,
  expanded,
  onToggle,
  width,
}: {
  job: BackgroundJobState;
  focused: boolean;
  armed?: boolean;
  /** 列分配（见 resolveJobsRowColumns）；progress 标志
   *  会在每一行上预留该列，使网格在某个实时任务
   *  报告进度后仍保持对齐。 */
  columns: JobsRowColumns;
  onFocus?: () => void;
  expanded: boolean;
  onToggle: () => void;
  width: number;
}): React.ReactNode {
  const info = statusInfo(job.status);
  const duration = formatJobDuration(job);
  const live = !isTerminalStatus(job.status);
  const progress =
    live && job.progress !== undefined && job.progress !== '' ? job.progress : undefined;
  const labelRows = jobCommandRows(job.label, width - 2, expanded);
  const command = job.command !== undefined && job.command !== '' ? job.command : job.label;
  const commandRows = focused ? jobCommandRows(command, width - 2, expanded) : [];
  return (
    <Box flexDirection="column" onClick={onFocus}>
      {/* Fixed columns leave the label the remaining header width. */}
      <Box flexDirection="row" gap={1}>
        {/* Marker and status glyph share one 2-cell cell: as two siblings the
         * row gap collapsed between them and the marker touched the glyph. */}
        <Box width={2} flexShrink={0}>
          <Text color={focused ? 'accent' : undefined}>{focused ? '*' : ' '}</Text>
          <Text color={info.color}>{info.glyph}</Text>
        </Box>
        <Box width={columns.idWidth} flexShrink={0}>
          <Text bold={focused} color={focused ? 'accent' : undefined} wrap="truncate-end">
            {job.id}
          </Text>
        </Box>
        {/* Full-screen keeps the command in its flexible header column. */}
        <Box flexGrow={1} flexShrink={1}>
          <Text bold={focused} wrap={columns.labelWrap && expanded ? 'wrap' : 'truncate-end'}>
            {job.label}
          </Text>
        </Box>
        {columns.showProgress && (
          <Box width={11} flexShrink={0} justifyContent="flex-end">
            {progress !== undefined ? <JobProgress progress={progress} /> : <Text> </Text>}
          </Box>
        )}
        {armed === true ? (
          // 确认原地替换持续时间+状态：追加它
          // 会在按键的瞬间将行加宽超出网格。
          <Text bold color="error" wrap="truncate-end">
            {t('jobs-kill-armed')}
          </Text>
        ) : (
          <>
            {columns.showDuration && (
              <Box width={6} flexShrink={0} justifyContent="flex-end">
                <Text dimColor>{duration}</Text>
              </Box>
            )}
            {/* Right-aligned too: a 4-cell status ("失败") next to a 6-cell one
             * ("已完成") left the row's right edge ragged. */}
            {columns.showStatus && (
              <Box width={columns.statusWidth} flexShrink={0} justifyContent="flex-end">
                <Text color={info.color} wrap="truncate-end">
                  {info.label}
                </Text>
              </Box>
            )}
          </>
        )}
      </Box>
      {(!columns.labelWrap || focused) && (
        <JobSection rows={focused ? commandRows : labelRows} color="accent" onToggle={onToggle} />
      )}
      {focused && (
        // 详情块从聚焦任务行下方开始。
        <Box flexDirection="column" paddingLeft={4}>
          <Box flexDirection="row" gap={1}>
            <Box width={7} flexShrink={0}>
              <Text dimColor>{t('jobs-panel-started')}</Text>
            </Box>
            <Text dimColor>
              {timeOf(job.startedAt) +
                (job.finishedAt !== undefined
                  ? ` | ${t('jobs-panel-finished')} ${timeOf(job.finishedAt)}`
                  : '') +
                (job.lastOutputAt !== undefined
                  ? ` | ${t('jobs-panel-output-at')} ${timeOf(job.lastOutputAt)}`
                  : '')}
            </Text>
          </Box>
          {(job.outputTotalBytes !== undefined ||
            job.outputDropped === true ||
            (job.outputLines?.length ?? 0) >= JOBS_MAX_OUTPUT_LINES) && (
            <Box flexDirection="row" gap={1}>
              <Box width={7} flexShrink={0}>
                <Text dimColor>{t('jobs-panel-output')}</Text>
              </Box>
              <Text dimColor>
                {(job.outputTotalBytes !== undefined ? formatBytes(job.outputTotalBytes) : '') +
                  (job.outputDropped === true
                    ? `${job.outputTotalBytes !== undefined ? ' | ' : ''}${t('jobs-output-dropped')}`
                    : '') +
                  // 在保留上限时，可见尾部可证明是不完整的：
                  // 如此说明，而不是让它读起来像整个流。
                  ((job.outputLines?.length ?? 0) >= JOBS_MAX_OUTPUT_LINES
                    ? `${job.outputTotalBytes !== undefined || job.outputDropped === true ? ' | ' : ''}${t('jobs-output-retained-tail', { n: job.outputLines?.length ?? 0 })}`
                    : '')}
              </Text>
            </Box>
          )}
          {job.lastProgress !== undefined && (
            // 生产者的最后一条进度行比实时胶囊存活更久：
            // 注册表在稳定时清除 `progress`，详情保留最后一个
            // 行，附带其观察时间与生产者类型。
            <Box flexDirection="row" gap={1}>
              <Box width={7} flexShrink={0}>
                <Text dimColor>{t('jobs-progress-latest')}</Text>
              </Box>
              <Text dimColor>
                {job.lastProgress}
                {job.lastProgressAt !== undefined
                  ? ` | ${t('jobs-progress-updated-at', { time: timeOf(job.lastProgressAt) })}`
                  : ''}
                {` | ${t('jobs-progress-source', { source: job.kind })}`}
              </Text>
            </Box>
          )}
          {job.spillPaths !== undefined && job.spillPaths.length > 0 && (
            <Box paddingLeft={8}>
              <Text dimColor>
                {t('jobs-output-spill', { path: job.spillPaths[job.spillPaths.length - 1] ?? '' })}
              </Text>
            </Box>
          )}
          {(job.outputLines?.length ?? 0) > 0 ? (
            <JobSection rows={[]} color="success">
              <Box flexDirection="row">
                <Box width={2} flexShrink={0}>
                  <Text dimColor>= </Text>
                </Box>
                <Box flexDirection="column" flexGrow={1}>
                  {renderOutputRuns(job).map((run, runIndex) => (
                    <Box
                      key={`${job.id}-run-${runIndex}`}
                      flexDirection="column"
                      marginTop={runIndex === 0 ? 0 : 1}
                    >
                      {run.kind === 'gap' && (
                        <Text dimColor italic>
                          {t('jobs-output-gap')}
                        </Text>
                      )}
                      {run.kind === 'markdown' && (
                        // stdout 散文（子代理任务的报告、agent 的
                        // 叙述计划）通过共享的 markdown 渲染
                        // 管道；普通 shell 日志走其快速文本路径。
                        <Markdown cacheTokens>{run.text}</Markdown>
                      )}
                      {run.kind === 'stderr' && <Text dimColor>{run.text}</Text>}
                      {run.kind === 'log' && (
                        <Text dimColor italic>
                          {run.text}
                        </Text>
                      )}
                    </Box>
                  ))}
                </Box>
              </Box>
            </JobSection>
          ) : (
            <Text dimColor>{t('jobs-panel-no-output-yet')}</Text>
          )}
          {/* Bounded observation timeline: started, progress changes, output
              drains, gaps and the settle, in arrival order. A job whose
              history predates this process (resumed roster) says the
              timeline is unavailable instead of showing it empty. */}
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor bold>
              {t('jobs-timeline')}
            </Text>
            {(job.timeline?.length ?? 0) === 0 ? (
              <Text dimColor italic>
                {t('jobs-timeline-events-unavailable')}
              </Text>
            ) : (
              <>
                {(job.gapCount ?? 0) > 0 && (
                  <Text dimColor italic>
                    {t('jobs-timeline-gap-count', { n: job.gapCount ?? 0 })}
                  </Text>
                )}
                {(job.timeline?.length ?? 0) > JOBS_TIMELINE_DISPLAY && (
                  <Text
                    dimColor
                  >{`... +${(job.timeline?.length ?? 0) - JOBS_TIMELINE_DISPLAY}`}</Text>
                )}
                {(job.timeline ?? []).slice(-JOBS_TIMELINE_DISPLAY).map((event, index) => (
                  <Text key={index} dimColor>
                    {timelineLine(event)}
                  </Text>
                ))}
              </>
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
}

/** 纪元毫秒值的 HH:MM:SS 挂钟时间（与区域设置无关）。 */
function timeOf(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 单条时间线观察的渲染形式：`HH:MM:SS <what>`。
 * 进度原样保留生产者自己的行（绝不重新解析为百分比）；当内核标注了
 * 通道时，输出排空会写出其字节推进量与通道。 */
function timelineLine(event: JobTimelineEvent): string {
  const time = timeOf(event.at);
  switch (event.kind) {
    case 'started':
      return `${time} ${t('jobs-timeline-started')}`;
    case 'progress':
      return `${time} ${t('jobs-timeline-progress')} ${event.text ?? ''}`;
    case 'output':
      return `${time} ${event.channel === 'stderr' ? 'stderr' : event.channel === 'log' ? 'log' : t('jobs-timeline-output')}${event.bytes === undefined ? '' : ` +${formatBytes(event.bytes)}`}`;
    case 'gap':
      return `${time} ${t('jobs-timeline-gap')}`;
    case 'stopping':
      return `${time} ${t('jobs-status-stopping')}`;
    case 'settled':
      return `${time} ${t('jobs-timeline-settled')}${event.text === undefined || event.text === '' ? '' : ` | ${event.text}`}`;
  }
}

/** 聚焦详情中显示的最新时间线片段：足以看出任务的
 *  近期形态，又不会让该块吞掉整个面板。 */
const JOBS_TIMELINE_DISPLAY = 8;

/**
 * `/jobs` 覆盖层面板——当前会话的每个后台作业，包含
 * 实时状态、已用/总时长和终端详情（退出码）。
 * 键盘：↑/↓ 移动，k 终止聚焦的实时作业，Esc 关闭；聚焦行
 * 会展开详情块（完整标签、开始/结束时间、镜像的
 * 输出尾部）。该面板是转录作业卡片背后的深度视图。
 */
export function JobsPanel({
  jobs,
  onClose,
  onKill,
  onSendToChat,
  initialFocusId,
  focusRequest,
  variant = 'default',
  focused = true,
  visible = true,
  onWatchOutput,
}: JobsPanelProps): React.ReactNode {
  const panelMode = variant === 'panel';
  const [expandedJobs, setExpandedJobs] = React.useState<ReadonlySet<string>>(new Set());
  const toggleDetails = (id: string): void => {
    setExpandedJobs((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const [focusIndex, setFocusIndex] = React.useState(() => {
    if (initialFocusId === undefined) return 0;
    const found = jobs.findIndex((job) => job.id === initialFocusId);
    return found >= 0 ? found : 0;
  });
  // 卡片点击可能与名册竞争：id 可能在面板打开后才到达
  // （延迟的内核推送），因此首次可找到时重新应用一次。
  const initialFocusApplied = React.useRef(initialFocusId === undefined);
  React.useEffect(() => {
    if (initialFocusApplied.current || initialFocusId === undefined) return;
    const found = jobs.findIndex((job) => job.id === initialFocusId);
    if (found < 0) return;
    initialFocusApplied.current = true;
    setFocusIndex(found);
    scrollRef.current?.scrollTo(Math.max(0, found - 2));
  }, [jobs, initialFocusId]);
  // 面板变体焦点泳道：同样的“打开到该任务”意图，但每个
  // 请求携带 nonce，因此再次点击同一张卡片会重新聚焦。该
  // nonce 只有在 id 与名册解析匹配后才会被消费（
  // 来自 initialFocusId 的晚内核推送竞态在此也适用）。
  const focusRequestNonceRef = React.useRef(-1);
  React.useEffect(() => {
    if (panelMode === false || focusRequest === undefined || focusRequest === null) return;
    if (focusRequestNonceRef.current === focusRequest.nonce) return;
    if (focusRequest.id === null) {
      focusRequestNonceRef.current = focusRequest.nonce;
      return;
    }
    const found = jobs.findIndex((job) => job.id === focusRequest.id);
    if (found < 0) return;
    focusRequestNonceRef.current = focusRequest.nonce;
    initialFocusApplied.current = true;
    setFocusIndex(found);
    scrollRef.current?.scrollTo(Math.max(0, found - 2));
  }, [jobs, focusRequest, panelMode]);
  /** 预备终止：第一次 `k` 预备，窗口内第二次确认；
   *  任何导航或其他按键解除。对应 Web 端的两次按键停止。 */
  const [killArmed, setKillArmed] = React.useState<string | undefined>(undefined);
  const scrollRef = React.useRef<ScrollBoxHandle | null>(null);
  // PanelHost 将终端尺寸上下文覆盖为面板自身的
  // 列/行，因此同一 hook 在面板模式下报告面板几何。
  const { columns: terminalColumns, rows } = useTerminalSize();
  // 面板打开时 1s tick 让实时时长持续计时（隐藏的
  // 面板变体会暂停时钟——不可见时零订阅）。
  const [clockRef] = useAnimationFrame(panelMode ? (visible ? 1000 : null) : 1000);

  // 挂载时把初始深层焦点带入视野（每行约 1 行；
  // 上方留出两行余量比紧贴顶部边缘观感更好）。
  React.useEffect(() => {
    if (initialFocusId === undefined || initialFocusApplied.current === false) return;
    if (initialFocusId !== undefined && jobs.findIndex((job) => job.id === initialFocusId) > 2) {
      scrollRef.current?.scrollTo(
        Math.max(0, jobs.findIndex((job) => job.id === initialFocusId) - 2),
      );
    }
    // 仅在挂载时的滚动定位
  }, []);

  const focus = Math.min(focusIndex, Math.max(0, jobs.length - 1));
  // 聚焦任务的详情显示其输出：在……期间保持该尾部新鲜
  // 面板打开且可见（隐藏的侧边面板实例保持其
  // 状态但不读取任何内容；已结算的任务会再读取一次，然后被
  // 单独）。
  const focusedId = jobs[focus]?.id;
  React.useEffect(
    () =>
      focusedId === undefined || onWatchOutput === undefined || !visible
        ? undefined
        : onWatchOutput(focusedId),
    [focusedId, onWatchOutput, visible],
  );

  // 待命确认在 4s 后衰减，这样之后误按的 `k` 绝不会终止任务。
  React.useEffect(() => {
    if (killArmed === undefined) return;
    const timer = setTimeout(() => setKillArmed(undefined), 4000);
    return () => clearTimeout(timer);
  }, [killArmed]);

  // 当面板调度器拥有按键时，全屏输入保持注册但不活动。
  useInput(
    (input, key, event) => {
      if (panelMode) return;
      if (key.escape || (key.ctrl && input === 'c')) {
        event.stopImmediatePropagation();
        onClose?.();
        return;
      }
      if (key.upArrow) {
        event.stopImmediatePropagation();
        setKillArmed(undefined);
        setFocusIndex((i) => Math.max(0, i - 1));
        scrollRef.current?.scrollBy(-1);
        return;
      }
      if (key.downArrow) {
        event.stopImmediatePropagation();
        setKillArmed(undefined);
        setFocusIndex((i) => Math.min(jobs.length - 1, i + 1));
        scrollRef.current?.scrollBy(1);
        return;
      }
      if (input === 'k') {
        const selected = jobs[focus];
        if (
          selected !== undefined &&
          (selected.status === 'running' || selected.status === 'stopping')
        ) {
          event.stopImmediatePropagation();
          if (killArmed === selected.id) {
            setKillArmed(undefined);
            onKill(selected.id);
          } else {
            setKillArmed(selected.id);
          }
        }
        return;
      }
      if (input === 'e' && !key.ctrl && !key.meta) {
        event.stopImmediatePropagation();
        setKillArmed(undefined);
        if (focusedId !== undefined) toggleDetails(focusedId);
        return;
      }
      // 在活动任务上按 Enter 不会做额外的事（卡片/面板就是视图）；
      // 面板独占键盘时保持该按键被消费。
      if (isPlainReturnInput(input, key)) {
        event.stopImmediatePropagation();
        return;
      }
      event.stopImmediatePropagation();
    },
    { isActive: !panelMode },
  );

  // 面板形态：相同的业务按键经由宿主调度器分发。Esc/Ctrl+C
  // 返回 false——宿主回退随后会把焦点移回聊天（该
  // 面板从不自行关闭侧边栏）；所有未消费的内容也会
  // 返回 false，使 [/]/z/+/-/数字 继续工作。
  const panelKeyHandler: PanelKeyHandler = (input, key) => {
    if (key.escape === true || (key.ctrl === true && input === 'c')) return false;
    if (key.upArrow === true) {
      setKillArmed(undefined);
      setFocusIndex((i) => Math.max(0, i - 1));
      scrollRef.current?.scrollBy(-1);
      return true;
    }
    if (key.downArrow === true) {
      setKillArmed(undefined);
      setFocusIndex((i) => Math.min(jobs.length - 1, i + 1));
      scrollRef.current?.scrollBy(1);
      return true;
    }
    if (input === 'k') {
      const selected = jobs[focus];
      if (
        selected !== undefined &&
        (selected.status === 'running' || selected.status === 'stopping')
      ) {
        if (killArmed === selected.id) {
          setKillArmed(undefined);
          onKill(selected.id);
        } else {
          setKillArmed(selected.id);
        }
      }
      return true;
    }
    if (input === 'e' && !key.ctrl && !key.meta) {
      setKillArmed(undefined);
      if (focusedId !== undefined) toggleDetails(focusedId);
      return true;
    }
    // 's' = Send to Chat：焦点任务附为下一次提交的上下文（chip 在输入框
    // 上方，Esc 可撤）。未接通道时让出。
    if (input === 's') {
      if (onSendToChat === undefined) return false;
      const selected = jobs[focus];
      if (selected === undefined) return true;
      onSendToChat(selected);
      return true;
    }
    // Enter 保持相同的“面板拥有键盘”语义（没有额外
    // 针对活动任务的操作 —— 该行本身就是视图）。
    if (key.return_ === true) return true;
    return false;
  };
  usePanelInput(panelKeyHandler, { active: panelMode && focused && visible });

  const running = jobs.filter(
    (job) => job.status === 'running' || job.status === 'stopping',
  ).length;
  // 一个带进度行的活跃任务会在每行预留该列，因此
  // 右侧网格在任务开始和结束时不会移动。
  const progressEligible = jobs.some(
    (job) =>
      (job.status === 'running' || job.status === 'stopping') &&
      job.progress !== undefined &&
      job.progress !== '',
  );
  // 列分配：全屏形式保留历史布局
  // （是否可显示进度按计算结果判定，时长和状态始终显示）；
  // 面板形式的一切都由面板宽度推导。
  const rowColumns: JobsRowColumns = panelMode
    ? resolveJobsRowColumns(terminalColumns)
    : {
        showProgress: progressEligible,
        showDuration: true,
        showStatus: true,
        idWidth: 9,
        statusWidth: 9,
        labelWrap: true,
      };
  const completed = jobs.filter((job) => job.status === 'completed').length;
  const failed = jobs.filter((job) => job.status === 'failed' || job.status === 'killed').length;

  if (panelMode) {
    // 面板布局与 TodoPanelAdapter 对齐：除……外没有外边距
    // 一个左/右单元格，无标题分隔线 / 退出按钮 / 提示页脚
    // （PanelBar + 宿主提示行已经携带该装饰），摘要
    // 保留该行但为窄宽度收紧。
    return (
      <Box
        flexDirection="column"
        paddingLeft={1}
        paddingRight={1}
        paddingTop={0}
        flexGrow={1}
        ref={clockRef}
      >
        <Box flexDirection="row" gap={1} marginTop={0} marginBottom={1}>
          <Text>
            <Text color="accent">{running}</Text>
            <Text dimColor> {t('jobs-panel-count-running')}</Text>
          </Text>
          {(terminalColumns >= 34 || failed > 0) && (
            <Text>
              <Text color={failed > 0 ? 'error' : 'success'}>
                {failed > 0 ? failed : completed}
              </Text>
              <Text dimColor>
                {' '}
                {failed > 0 ? t('jobs-panel-count-failed') : t('jobs-panel-count-completed')}
              </Text>
            </Text>
          )}
        </Box>
        <Box flexDirection="column" maxHeight={Math.max(6, rows - 4)} marginTop={0}>
          <ScrollBox ref={scrollRef} flexDirection="column" flexGrow={1}>
            {jobs.length === 0 ? (
              <Box flexDirection="column" alignItems="center" marginTop={2}>
                <Text dimColor>{'o'}</Text>
                <Text dimColor>{t('jobs-panel-empty')}</Text>
              </Box>
            ) : (
              jobs.map((job, index) => (
                <JobRowLine
                  key={job.id}
                  job={job}
                  focused={index === focus}
                  armed={killArmed === job.id}
                  columns={rowColumns}
                  expanded={expandedJobs.has(job.id)}
                  width={terminalColumns - (panelMode ? 2 : 4)}
                  onToggle={() => {
                    setKillArmed(undefined);
                    setFocusIndex(index);
                    toggleDetails(job.id);
                  }}
                  onFocus={() => {
                    setKillArmed(undefined);
                    setFocusIndex(index);
                  }}
                />
              ))
            )}
          </ScrollBox>
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" paddingX={2} paddingY={1} ref={clockRef}>
      <Divider color="accent" title={t('jobs-panel-title')} />

      <Box flexDirection="row" gap={3} marginTop={1} marginBottom={1}>
        <Text>
          <Text color="accent">{running}</Text>
          <Text dimColor> {t('jobs-panel-count-running')}</Text>
        </Text>
        <Text>
          <Text color="success">{completed}</Text>
          <Text dimColor> {t('jobs-panel-count-completed')}</Text>
        </Text>
        {failed > 0 && (
          <Text>
            <Text color="error">{failed}</Text>
            <Text dimColor> {t('jobs-panel-count-failed')}</Text>
          </Text>
        )}
        <Box flexGrow={1} />
        <ExitButton onClick={() => onClose?.()} />
      </Box>

      <Box flexDirection="column" maxHeight={Math.max(10, rows - 10)} marginTop={1}>
        <ScrollBox ref={scrollRef} flexDirection="column" flexGrow={1}>
          {jobs.length === 0 ? (
            <Box
              flexDirection="column"
              alignItems="center"
              marginTop={Math.max(2, Math.floor((rows - 16) / 3))}
            >
              <Text dimColor>{'o'}</Text>
              <Text dimColor>{t('jobs-panel-empty')}</Text>
              <Box marginTop={1}>
                <Text dimColor>{t('jobs-panel-empty-hint')}</Text>
              </Box>
            </Box>
          ) : (
            jobs.map((job, index) => (
              <JobRowLine
                key={job.id}
                job={job}
                focused={index === focus}
                armed={killArmed === job.id}
                columns={rowColumns}
                expanded={expandedJobs.has(job.id)}
                width={terminalColumns - (panelMode ? 2 : 4)}
                onToggle={() => {
                  setKillArmed(undefined);
                  setFocusIndex(index);
                  toggleDetails(job.id);
                }}
                onFocus={() => {
                  setKillArmed(undefined);
                  setFocusIndex(index);
                }}
              />
            ))
          )}
        </ScrollBox>
      </Box>

      <Divider color="subtle" title="" />
      <Box marginTop={0}>
        <Text dimColor>{t('jobs-panel-hint')}</Text>
      </Box>
    </Box>
  );
}
