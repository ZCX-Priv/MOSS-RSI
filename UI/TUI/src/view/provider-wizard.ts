// UI/TUI/src/view/provider-wizard.ts
// Provider 向导：MOSS 的 Provider 由 REST 管理（/api/providers），TUI 侧
// 通过设置中心调用；这里保留 Chat 需要的类型与空实现。
export type ProviderWizardOutcome =
  'added' | 'updated' | 'deleted' | 'signed-out' | 'cancelled' | 'failed';

type RunProviderWizardFn = (...args: unknown[]) => Promise<ProviderWizardOutcome>;
type RunOAuthLoginFn = (...args: unknown[]) => Promise<ProviderWizardOutcome>;

/** MOSS 不使用 OAuth 向导：直接返回 cancelled。 */
export const runProviderWizard: RunProviderWizardFn = async () => 'cancelled';
export const runOAuthLogin: RunOAuthLoginFn = async () => 'cancelled';
