// UI/TUI/src/view/sanitize.ts
// 文本清洗门面：UI 层统一从这里取，实现复用 channel 层的后端中立清洗器。
export {
  cleanRenderText,
  cleanBlockLines,
  cleanCommandReport,
  cleanScalarText,
  cleanStatusFieldText,
  capCells,
  flattenInline,
  flattenPasteInline,
  sanitizeToolText,
  sanitizeToolLine,
  NOTICE_CELLS,
} from '../channel/sanitize';
