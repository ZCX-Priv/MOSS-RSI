// UI/TUI/src/channel/transcript.ts
/** 投影器、折叠过程和本地输出路径共享的后端无关
 *  记录限制与文本辅助工具。 */

export const ARGS_PREVIEW_LIMIT = 160;

export const RESULT_PREVIEW_LIMIT = 240;

/** 本地 `!` 命令输出上限（与结果预览限制一致）。 */
export const LOCAL_OUTPUT_LIMIT = 240;

/**
 * 内存中对话记录窗口的上限。超过此数量的较旧行会被折叠：
 * 其全文字段（助手/推理文本、工具参数/结果）会被
 * 丢弃，只保留预览/状态元数据，因此长时间的 merge/deploy
 * 轮次不会让 TUI 的内存无界增长。会话日志仍保留
 * 所有内容（`/export` 读取它，`/resume` 重放它）；被
 * 折叠的行保留其 kind/id，使滚动和选择保持稳定。
 */
const MAX_ROWS = 600;

// 一个短的 V8 切片可能让整个源保持存活，即使输入
// 本已是短视图。只复制显示的 UTF-16 码元，以便
// 在代理对边界处裁剪能精确保留现有文本。
function copyPreview(text: string, limit: number): string {
  const result = text.length <= limit ? text : `${text.slice(0, limit)}...`;
  return Buffer.from(result, 'utf16le').toString('utf16le');
}

export function preview(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return copyPreview(flat, limit);
}

/**
 * 保持形状的一行报告：空行保持为空，前导
 * 缩进得以保留；多余换行仍无法变成第二行。
 */
export function previewIndented(text: string, limit: number): string {
  const line = text.replace(/[\r\n]+/gu, ' ').replace(/\s+$/u, '');
  // 真正空的 Text 节点测量高度为零；一个不换行空格可保持
  // 报告所要求的空白行，而不绘制任何内容。
  if (line === '') return '\u00a0';
  return copyPreview(line, limit);
}

/**
 * 将本地行保持在 transcript 预算内：丢弃最旧的 `local` 块（其标题及其
 * `local-output` 行），直到传入报告放得下。一段无头的 `local-output` 行
 * （没有 `local` 伴随的 `!!` 重放）算作一个块——其内部没有标记边界的内容。
 * 本地行无法从后端历史恢复，因此没有其他东西约束它们——`foldRows` 特意不处理它们。
 * 由 `pushLocal`（通道侧报告）和 projector（后端命令报告）共享。
 */
export function trimLocalRows(rows: { kind: string }[], nextLines: number): void {
  let count = rows.reduce(
    (sum, row) => sum + Number(row.kind === 'local' || row.kind === 'local-output'),
    nextLines,
  );
  for (let i = 0; count > MAX_ROWS && i < rows.length;) {
    if (rows[i]!.kind !== 'local' && rows[i]!.kind !== 'local-output') {
      i++;
      continue;
    }
    let end = i + 1;
    while (rows[end]?.kind === 'local-output') end++;
    count -= end - i;
    rows.splice(i, end - i);
  }
}
