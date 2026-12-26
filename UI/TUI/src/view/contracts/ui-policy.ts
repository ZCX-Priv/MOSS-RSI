// UI/TUI/src/view/contracts/ui-policy.ts
/** 显式的进程内 UI 方法清单；绝不是线上协议。
 * 预热缓存或发布通知的查询仍具有副作用。
 */
import type { TuiRuntime } from './channel-ui';
export type { TuiRuntime } from './channel-ui';

type MethodKeys<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T];

const CHANNEL_UI_PROPERTIES = [
  'version',
  'ready',
  'startupFailure',
  'rows',
  'status',
  'sessionTitle',
  'sessionColor',
  'agentId',
  'sessionId',
  'agentBindingGeneration',
  'sessionRef',
  'backendCapabilities',
  'costReport',
  'rateLimit',
  'olderHistory',
  'autoRecapOnOpen',
  'settingsNamespace',
  'model',
  'provider',
  'configuredProvider',
  'configuredModel',
  'configuredPreset',
  'configuredActivityFrames',
  'configuredLang',
  'tokens',
  'mainCost',
  'subagentCost',
  'cwd',
  'displayCwd',
  'workingDirectory',
  'gitBranch',
  'working',
  'compaction',
  'cancelPending',
  'spinnerMode',
  'responseChars',
  'activeToolCount',
  'turnStart',
  'lastUserText',
  'notifications',
  'contextWindow',
  'reasoningEffort',
  'effortLevels',
  'lastUsage',
  'turnUsage',
  'turnOutcome',
  'liveTurnEnds',
  'contextOccupancy',
  'contextBreakdown',
  'team',
  'timeline',
  'executionHost',
  'tps',
  'tpsSamples',
  'activityFrames',
  'diffLayout',
  'thinkingFold',
  'jobGroupFold',
  'toolBackground',
  'scrollGutter',
  'pageMargin',
  'foldTerminalCommand',
  'turnUsageRow',
  'promptSessionLabel',
  'expandEditor',
  'smoothStreaming',
  'statusBar',
  'splashFont',
  'brand',
  'minimalUi',
  // 重命名前 minimalUi 的已弃用别名（见该 port 的文档注释）。
  'minimal',
  'activityEnabled',
  'contextBarEnabled',
  'goal',
  'todos',
  'loadedContext',
  'pending',
  'commandList',
  'pluginScene',
  'contextSegments',
  'subagents',
  'subagentControl',
  'backgroundJobs',
  'jobControl',
  'mode',
  'modeIndex',
  'modelDisplay',
  'agentPreset',
  'selection',
  'attachedContexts',
  'panelData',
] as const satisfies readonly (keyof TuiRuntime)[];

// 两个清单都是穷尽的：新增公共属性会导致编译错误
// 直到其运行时读取投影被有意分类。
type PropertyKeys = Exclude<keyof TuiRuntime, MethodKeys<TuiRuntime>>;
const allProperties: Exclude<PropertyKeys, (typeof CHANNEL_UI_PROPERTIES)[number]> extends never
  ? true
  : never = true;
void allProperties;
