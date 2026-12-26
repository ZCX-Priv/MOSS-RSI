// UI/TUI/src/channel/usage.ts
/**
 * 供共享投影器使用的后端无关 token 计量辅助函数。定价
 * 策略（请求运行在哪个费率窗口、一个 token 值多少）不在这里：
 * 投影器通过注入的 `pricingWindow` 接收窗口，只负责
 * 分桶计数；定价表留在各自后端。
 */
import type { CostTokenBuckets, TokenBucket } from '../view/contracts/channel-view';
import type { UsageDelta } from '../view/contracts/events';

/** 用量归入的费率窗口（`peak`/`idle` 分别计价）。 */
export type PricingWindow = 'peak' | 'idle';

/** 用于单个模型成本累积的空峰值/空闲桶。 */
export function emptyCostBuckets(): CostTokenBuckets {
  return {
    peak: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    idle: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

/** 将一条用量添加到其速率窗口的桶中（原地）。 */
export function addUsageToBucket(bucket: TokenBucket, usage: UsageDelta): void {
  bucket.input += usage.input ?? 0;
  bucket.output += usage.output ?? 0;
  bucket.cacheRead += usage.cacheRead ?? 0;
  bucket.cacheWrite += usage.cacheWrite ?? 0;
}

/*
 * 上下文条形本地 token 估算的按文字系统分类的速率。
 *
 * `text.length / 4` 是英语启发式：BPE 词表大约把
 * 四个 ASCII 字符打包成一个 token，但 CJK 文本约为每 token 1–1.5 个字符
 * （一个表意文字是一到两个 token），因此英语速率把中文/韩文/日文会话低估
 * 了约 3 倍——分段条、其悬停细分以及由这些数字派生的一切都被压在真实占用
 * 读数之下（issue #1170）。
 *
 * 这些是估算，不是计量：不咨询任何分词器，而且该猜测看不到提供方词表、
 * 请求信封（角色标记、工具 JSON、图像块）或下一次请求不会完整重发的缓存
 * 前缀。权威占用率是后端自己的读数（MOSS 的 `contextPressure`
 * 投影，`projectedTokens ?? pressureTokens`，见
 * `view/context-occupancy.ts`）；这些数字只描述分段条由什么组成，
 * 绝不可被累加进那个总量。条形的跨度反而锚定到该占用率
 * （`contextBarColumns`），因此这些估算的作用是为填充段加权：MOSS 自身
 * 的 `contextBreakdown` 在存在时提供系统/信封/消息的拆分，这些数字则拆分
 * 其消息侧，并在不存在时代表整个组成。任何跨度都绝不单独由它们推导。
 */

/** ASCII，包括控制字节和 ANSI 转义：约每 token 4 个字符。 */
const CHARS_PER_TOKEN_ASCII = 4;
/** CJK 表意文字、假名、谚文、注音、彝文、CJK 标点及全角
 *  形式：每 token 约 1.4 个字符（实测 1–1.5 区间的中点）。 */
const CHARS_PER_TOKEN_CJK = 1.4;
/** 其他一切 —— 带重音的拉丁字母、西里尔字母、希腊字母、阿拉伯文、希伯来文、泰文、
 *  天城文、emoji —— 有意保守地按每 token 2 个字符计：
 *  更密集的文字（泰文、天城文）与多 token 的 emoji 簇仍会
 *  偏低，而更稀疏的则宁可高估也不低估。 */
const CHARS_PER_TOKEN_OTHER = 2;

/** 尽可能廉价的“此文本是否需要文字系统分类”测试。 */
const NON_ASCII_RE = /[^\x00-\x7f]/;

/**
 * 一个码点是否属于 BPE 词表大致按每字符一 token 或两 token
 * 打包的文字系统。Emoji 被有意排除（它们归入
 * `OTHER` 费率）：它们不是东亚宽*文本*，且一个 ZWJ 簇是
 * 多个码点，分词器可能为其计多个 token。
 */
function isDenseScript(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x11ff) || // Hangul Jamo
    (codePoint >= 0x2e80 && codePoint <= 0x303f) || // CJK 部首 … CJK 符号与标点
    (codePoint >= 0x3040 && codePoint <= 0x33ff) || // 假名、注音符号、韩文兼容字母、带圈/兼容 CJK
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) || // CJK 统一表意文字扩展 A
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) || // CJK 统一表意文字
    (codePoint >= 0xa000 && codePoint <= 0xa4cf) || // 彝语音节与部首
    (codePoint >= 0xa960 && codePoint <= 0xa97f) || // Hangul Jamo 扩展-A
    (codePoint >= 0xac00 && codePoint <= 0xd7af) || // 谚文音节
    (codePoint >= 0xd7b0 && codePoint <= 0xd7ff) || // Hangul Jamo 扩展-B
    (codePoint >= 0xf900 && codePoint <= 0xfaff) || // CJK 兼容表意文字
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) || // CJK 兼容形式
    (codePoint >= 0xfe50 && codePoint <= 0xfe6f) || // 小形式变体（CJK 标点变体）
    (codePoint >= 0xff00 && codePoint <= 0xff60) || // 全角形式
    (codePoint >= 0xff61 && codePoint <= 0xffdc) || // 半角假名、半角 Hangul、半角 CJK 标点
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) || // 全角符号
    (codePoint >= 0x1f200 && codePoint <= 0x1f2ff) || // 带圈表意文字补充
    (codePoint >= 0x20000 && codePoint <= 0x3fffd) // CJK 扩展 B–G
  );
}

/**
 * 模型可见文本的上下文条 token 估算：按文字类别对每个码点加权计数
 * （见上方的比率），向上取整。
 *
 * 纯函数且确定性：非负，仅空字符串为零，且
 * 单调——追加字符绝不会降低结果。对纯 ASCII 输入的单次调用
 * 恰好是 `ceil(length / 4)`（有一条显式的快速路径）。取整按次进行，
 * 因此对多条消息累加该估算值，与对累加后的字符数一次性取整相比，
 * 每次调用最多相差一个 token（纯 ASCII 求和也一样）。不剥离 ANSI 转义：
 * 它们是 ASCII，而且提供商是对消息字面字节做分词，而非对渲染后的单元格。
 *
 * @param text - 模型可见文本（提示词、assistant 块、工具结果）；
 *   宽度在此无关，这里统计的是字符而非单元格。
 * @returns 估算的 token 数（空输入为 0）。
 */
export function estimateTokens(text: string): number {
  return Math.ceil(estimateTokensFraction(text));
}

/**
 * 与 estimateTokens 相同的按脚本加权估算，但不做逐次调用的舍入：
 * 一个在片段间严格可加的小数 token 计数。实时 tps 路径在流式增量上累加此值，
 * 并在读取时只舍入一次——若按每个增量向上取整，2-3 字符的流式增量流会被
 * 膨胀为每个一 token（ASCII 膨胀 4 倍），而旧的 chars/4 回退对 CJK 低估约 3 倍
 * （一个表意文字约 0.7-1 token，而不是 0.25）。
 * @param text - 任意文本片段（一个流式增量）。
 * @returns 小数 token 估算值（空输入为 0）。
 */
export function estimateTokensFraction(text: string): number {
  const len = text.length;
  if (len === 0) return 0;
  // 快速路径：纯 ASCII 文本正好是旧版速率，而正则扫描
  // 使占绝大多数的英文情形比逐码点遍历更廉价。
  if (!NON_ASCII_RE.test(text)) return len / CHARS_PER_TOKEN_ASCII;
  let ascii = 0;
  let dense = 0;
  let other = 0;
  for (let i = 0; i < len;) {
    const cu = text.charCodeAt(i);
    if (cu < 0x80) {
      ascii += 1;
      i += 1;
      continue;
    }
    // 将代理对解码为一个码点，以便 emoji 和 CJK 扩展 B 及以后
    // 只计一次而非两次，且不分配逐字符字符串。
    let codePoint: number;
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = ((cu - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 2;
      } else {
        codePoint = cu;
        i += 1;
      }
    } else {
      codePoint = cu;
      i += 1;
    }
    if (isDenseScript(codePoint)) dense += 1;
    else other += 1;
  }
  return (
    ascii / CHARS_PER_TOKEN_ASCII + dense / CHARS_PER_TOKEN_CJK + other / CHARS_PER_TOKEN_OTHER
  );
}

/** 可用时报告的输出计数；持久导入可能早于严格校验。 */
export function usageOutputTokens(usage: UsageDelta | undefined): number | undefined {
  const value: unknown = usage?.output;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
