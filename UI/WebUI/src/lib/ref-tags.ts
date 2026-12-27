// UI/WebUI/src/lib/ref-tags.ts
// 上下文消息引用标签（模型模仿输出的 `[m00001]`）展示层剥离：
// 与后端 src/modules/context/context-refs.ts 的 stripRefTags 同口径，仅作用于 WebUI 展示。

/** ref 标签：m + 1~7 位数字；排除后跟 `(`/`[` 的 markdown 链接文本 */
const REF_TAG_GLOBAL_RE = /\[m\d{1,7}\](?![(\[])[ \t]*/g;

/** 剥离文本中的全部 ref 标签（及其后的水平空白）；无标签时原样返回 */
export function stripRefTags(text: string): string {
  if (!text || !text.includes('[m')) return text;
  return text.replace(REF_TAG_GLOBAL_RE, '');
}
