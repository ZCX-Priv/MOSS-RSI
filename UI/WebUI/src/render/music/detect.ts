// UI/WebUI/src/render/music/detect.ts
// MusicXML 内容识别：纯字符串模块，不依赖 OSMD / DOM，可被首屏主包安全静态引用。
//
// 判定标准：去除 BOM、XML 声明、DOCTYPE、注释后，首个元素必须是 score-partwise 或 score-timewise。
// 只读取前 4096 字符，避免对大 XML 做全量扫描；注释中的同名元素不会误判。

/** 允许做 MusicXML 内容嗅探的围栏语言（'' = 无语言标识） */
export const MUSIC_FENCE_LANGS: ReadonlySet<string> = new Set([
  '',
  'xml',
  'musicxml',
  'music',
  'score',
]);

type MusicXmlRoot = 'score-partwise' | 'score-timewise';

const MUSIC_ROOT_RE = /^<(score-partwise|score-timewise)(?:\s|>|\/)/;

/**
 * 跳过 XML 序言（XML 声明、处理指令、DOCTYPE、注释），返回首个元素起始处。
 * DOCTYPE 可能带内部子集 [...]，其中会出现 '>'，因此需要按括号深度与引号状态扫描。
 */
function skipProlog(input: string): string {
  let text = input.trimStart();
  for (;;) {
    if (text.startsWith('<?')) {
      const end = text.indexOf('?>');
      if (end === -1) return '';
      text = text.slice(end + 2).trimStart();
      continue;
    }
    if (text.startsWith('<!--')) {
      const end = text.indexOf('-->');
      if (end === -1) return '';
      text = text.slice(end + 3).trimStart();
      continue;
    }
    if (/^<!DOCTYPE\b/i.test(text)) {
      let depth = 0;
      let quote = '';
      let i = 0;
      for (; i < text.length; i++) {
        const ch = text[i];
        if (quote !== '') {
          if (ch === quote) quote = '';
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '[') {
          depth++;
        } else if (ch === ']') {
          depth--;
        } else if (ch === '>' && depth <= 0) {
          break;
        }
      }
      if (i >= text.length) return '';
      text = text.slice(i + 1).trimStart();
      continue;
    }
    return text;
  }
}

/** 取 MusicXML 根元素类型；非 MusicXML 返回 null */
export function musicXmlRootOf(text: string): MusicXmlRoot | null {
  if (!text) return null;
  const head = text.slice(0, 4096).replace(/^\uFEFF/, '');
  const match = MUSIC_ROOT_RE.exec(skipProlog(head));
  return match ? (match[1] as MusicXmlRoot) : null;
}

/** 判断文本是否为 MusicXML（根元素为 score-partwise / score-timewise） */
export function isMusicXmlText(text: string): boolean {
  return musicXmlRootOf(text) !== null;
}
