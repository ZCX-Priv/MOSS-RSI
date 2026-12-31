// src/modules/memory/tokenizer.ts
// 中文友好分词器：CJK 字符 bigram + ASCII 词级。
// BM25 检索的输入单元——中文单字区分度低，bigram 在无词典条件下召回效果最佳；
// 英文/数字按词切分并小写化。

/** 判断是否为 CJK 字符（含扩展 A 区与常用汉字区间） */
function isCJK(code: number): boolean {
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

/**
 * 分词：CJK bigram + ASCII 词级（小写化）。
 * 示例："上下文引擎 context" → ["上下","下文","引擎","context"]
 */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let asciiBuf = '';

  const flushAscii = (): void => {
    if (asciiBuf !== '') {
      tokens.push(asciiBuf.toLowerCase());
      asciiBuf = '';
    }
  };

  // 直接按 charCode 扫描：避免 [...text] 逐码点数组分配与每字符正则判断
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isCJK(code)) {
      flushAscii();
      if (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (isCJK(next)) {
          tokens.push(text.slice(i, i + 2));
        } else {
          tokens.push(text[i]);
        }
      } else if (i === 0 || !isCJK(text.charCodeAt(i - 1))) {
        tokens.push(text[i]);
      }
    } else if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95
    ) {
      asciiBuf += text[i];
    } else {
      flushAscii();
    }
  }
  flushAscii();
  return tokens;
}

/** token 集合重合度（Jaccard；合并策略的"语义相近"判定） */
export function tokenOverlap(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const x of setA) {
    if (setB.has(x)) inter++;
  }
  return inter / (setA.size + setB.size - inter);
}
