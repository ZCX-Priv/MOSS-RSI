// src/modules/context/budgeter/calibration.ts
// token 校准：从真实 usage 反推「视图估算 → 真实 token」的比例。
// 旧实现用 promptTokens / 发送字符数（chars），分母缺失 tools schema / 图片 token 等
// 固定开销 → 长会话系统性高估并触发过早压缩。现改为：
//   ratio = promptTokens / viewEstimateTokens
// 其中 viewEstimateTokens 是 prepareRequest 构建的发送视图估算（含 tools 预留）。
// 按模型（provider/model）分键；有效域 (0.2, 5)；无样本时返回 null（调用方用原始估算）。

/** 校准比率有效域（provider 返回异常 usage 时防污染） */
const RATIO_MIN = 0.2;
const RATIO_MAX = 5.0;
/** 未指定模型键时的兜底键 */
const DEFAULT_KEY = '__default__';

export class TokenCalibrator {
  private readonly ratios = new Map<string, number>();
  private readonly samples = new Map<string, number>();

  /**
   * 用一轮真实请求校准指定模型：promptTokens / viewEstimateTokens。
   * @param viewEstimateTokens 该轮发送视图的估算 token（含 tools schema 预留）
   */
  calibrate(modelKey: string, promptTokens: number, viewEstimateTokens: number): void {
    if (promptTokens <= 0 || viewEstimateTokens <= 0) return;
    const r = promptTokens / viewEstimateTokens;
    if (r > RATIO_MIN && r < RATIO_MAX) {
      const key = modelKey || DEFAULT_KEY;
      this.ratios.set(key, r);
      this.samples.set(key, (this.samples.get(key) ?? 0) + 1);
    }
  }

  /** 当前模型的校准比率（未校准返回 null） */
  getRatio(modelKey: string): number | null {
    return this.ratios.get(modelKey || DEFAULT_KEY) ?? null;
  }

  /** 把视图估算换算成真实口径（未校准时返回 null，调用方回退原始估算） */
  scale(modelKey: string, estimateTokens: number): number | null {
    if (!Number.isFinite(estimateTokens) || estimateTokens <= 0) return null;
    const r = this.getRatio(modelKey);
    if (r === null) return null;
    return Math.max(0, Math.round(estimateTokens * r));
  }

  /** 指定模型是否已获得校准 */
  isCalibrated(modelKey: string): boolean {
    return this.ratios.has(modelKey || DEFAULT_KEY);
  }

  /** 指定模型的校准样本数 */
  getSamples(modelKey: string): number {
    return this.samples.get(modelKey || DEFAULT_KEY) ?? 0;
  }

  /** 清空指定模型校准（换模型/换窗口/压缩后重新锚定） */
  reset(modelKey?: string): void {
    if (modelKey === undefined) {
      this.ratios.clear();
      this.samples.clear();
      return;
    }
    const key = modelKey || DEFAULT_KEY;
    this.ratios.delete(key);
    this.samples.delete(key);
  }

  /** 已校准过的模型键（调试/面板用） */
  listCalibratedModels(): string[] {
    return [...this.ratios.keys()];
  }
}
