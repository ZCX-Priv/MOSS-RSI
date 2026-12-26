// UI/TUI/src/view/contracts/channel-capabilities.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */

/**
 * 说明某项能力为何缺失的 i18n 键（`src/i18n.ts`）。此联合类型
 * 声明于此，使原因在每个路由位置都受类型系统约束，
 * 同时端口层保持不导入 `src/`。
 */
type CapabilityReasonKey = 'capability-reason-no-compaction' | 'capability-reason-no-plan-command';

/** 单个命令的路由，以及无路由时要报告的原因。 */
type CommandCapability =
  | { readonly route: 'local' }
  | { readonly route: 'registry' }
  | { readonly route: 'none'; readonly reasonKey: CapabilityReasonKey };

/**
 * 当前 agent 的组合实际能做什么，这些是从其自身作用域链所暴露的
 * 实时服务中解析出的事实 —— 绝不来自预设 id 表。
 * 因此，一个重新添加了某项服务的用户预设就能获得完整功能集，
 * 而无需改动 TUI。
 *
 * 每个字段的证据位于 `view/runtime/capabilities.ts`。
 */
export interface AgentCapabilities {
  /** `/compact` 采用的路由（挂载时 TUI 自身的处理优先）。 */
  readonly compact: CommandCapability;
  /** `/plan` 采用的路由（仅注册表：TUI 不实现计划模式）。 */
  readonly plan: CommandCapability;
  /** 为此代理挂载了自动步骤间压缩。 */
  readonly compaction: boolean;
  /** 已为此 agent 的会话挂载工具结果裁剪。 */
  readonly pruner: boolean;
  /** agent 可以停驻在问卷接缝上并向用户提问。 */
  readonly questionTool: boolean;
  /** 为该代理提供服务的技能注册表。 */
  readonly skills: boolean;
}
