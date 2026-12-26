// UI/TUI/src/ink/termio/tokenize.ts
/**
 * 输入分词器 - 转义序列边界检测
 *
 * 将终端输入拆分为 token：文本块与原始转义序列。
 * 与在语义上解释序列的 Parser 不同，这里只识别边界，供键盘输入解析使用。
 */

import { C0, ESC_TYPE, isC0, isEscFinal } from './ansi';
import { isCSIFinal, isCSIIntermediate, isCSIParam } from './csi';

/** 一块终端输入：纯文本或原始转义序列。 */
export type Token = { type: 'text'; value: string } | { type: 'sequence'; value: string };

type State = 'ground' | 'escape' | 'escapeIntermediate' | 'csi' | 'ss3' | 'osc' | 'dcs' | 'apc';

/** 终端输入的流式分词器，缓存不完整的序列。 */
export type Tokenizer = {
  /** 输入数据并获取生成的 token */
  feed(input: string): Token[];
  /** 刷新所有已缓冲的不完整序列 */
  flush(): Token[];
  /** 重置分词器状态 */
  reset(): void;
  /** 获取已缓冲的不完整序列 */
  buffer(): string;
};

type TokenizerOptions = {
  /**
   * 将 `CSI M` 视为 X10 鼠标事件前缀并消费 3 个载荷字节。
   * 仅对 stdin 输入启用——`\x1b[M` 在输出流中也是 CSI DL（删除行），
   * 在那里启用会吞掉显示文本。默认 false。
   */
  x10Mouse?: boolean;
  /**
   * 将独立的 C0/DEL 输入控制字符作为序列 token 发出，而不是与相邻文本合并。
   * 用于 stdin 按键解析；输出解析器保持禁用此选项，使 BEL 和 Tab 等控制字符仍作为文本。
   */
  splitInputControls?: boolean;
};

/**
 * 为终端输入创建流式分词器。
 *
 * 用法：
 * ```typescript
 * const tokenizer = createTokenizer()
 * const tokens1 = tokenizer.feed('hello\x1b[')
 * const tokens2 = tokenizer.feed('A')  // completes the escape sequence
 * const remaining = tokenizer.flush()  // force output incomplete sequences
 * ```
 * @param options - 分词器选项；省略时应用所有默认值。
 * @returns 分词器实例。
 */
export function createTokenizer(options?: TokenizerOptions): Tokenizer {
  let currentState: State = 'ground';
  let currentBuffer = '';
  const x10Mouse = options?.x10Mouse ?? false;
  const splitInputControls = options?.splitInputControls ?? false;

  return {
    feed(input: string): Token[] {
      const result = tokenize(
        input,
        currentState,
        currentBuffer,
        false,
        x10Mouse,
        splitInputControls,
      );
      currentState = result.state.state;
      currentBuffer = result.state.buffer;
      return result.tokens;
    },

    flush(): Token[] {
      const result = tokenize('', currentState, currentBuffer, true, x10Mouse, splitInputControls);
      currentState = result.state.state;
      currentBuffer = result.state.buffer;
      return result.tokens;
    },

    reset(): void {
      currentState = 'ground';
      currentBuffer = '';
    },

    buffer(): string {
      return currentBuffer;
    },
  };
}

type InternalState = {
  state: State;
  buffer: string;
};

function tokenize(
  input: string,
  initialState: State,
  initialBuffer: string,
  flush: boolean,
  x10Mouse: boolean,
  splitInputControls: boolean,
): { tokens: Token[]; state: InternalState } {
  const tokens: Token[] = [];
  const result: InternalState = {
    state: initialState,
    buffer: '',
  };

  const data = initialBuffer + input;
  let i = 0;
  let textStart = 0;
  let seqStart = 0;

  const flushText = (): void => {
    if (i > textStart) {
      const text = data.slice(textStart, i);
      if (text) {
        tokens.push({ type: 'text', value: text });
      }
    }
    textStart = i;
  };

  const emitSequence = (seq: string): void => {
    if (seq) {
      tokens.push({ type: 'sequence', value: seq });
    }
    result.state = 'ground';
    textStart = i;
  };

  while (i < data.length) {
    const code = data.charCodeAt(i);

    switch (result.state) {
      case 'ground':
        if (code === C0.ESC) {
          flushText();
          seqStart = i;
          result.state = 'escape';
          i++;
        } else if (splitInputControls && isC0(code) && code !== C0.CR && code !== C0.LF) {
          // stdin.read() 可能合并可打印文本和交互控制
          // 键合并到一个 chunk。将 Backspace、Tab、Ctrl+C 等保留为其
          // 自己的 token，以便 parseKeypress 可以暴露相应的按键
          // 标志，而不是将控制字节泄漏到提示文本中。
          // CR/LF 保留在文本块中，用于 Windows 管道行回退。
          flushText();
          i++;
          emitSequence(data.slice(i - 1, i));
        } else {
          i++;
        }
        break;

      case 'escape':
        if (code === ESC_TYPE.CSI) {
          result.state = 'csi';
          i++;
        } else if (code === ESC_TYPE.OSC) {
          result.state = 'osc';
          i++;
        } else if (code === ESC_TYPE.DCS) {
          result.state = 'dcs';
          i++;
        } else if (code === ESC_TYPE.APC) {
          result.state = 'apc';
          i++;
        } else if (code === 0x4f) {
          // 'O' - SS3
          result.state = 'ss3';
          i++;
        } else if (isCSIIntermediate(code)) {
          // 中间字节（例如用于字符集的 ESC (）——继续缓冲
          result.state = 'escapeIntermediate';
          i++;
        } else if (isEscFinal(code)) {
          // 双字符转义序列
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (code === C0.CR || code === C0.LF || code === C0.BS || code === C0.DEL) {
          // Option 作为 Meta 会在 Enter 和 Backspace 前加 ESC。这些
          // 控制字符不是 ESC 终止字节；保持每一对完整，以便它
          // 不会变成裸 Escape 后跟编辑键（#110、
          // #1448），包括 stdin 将这对内容拆分到多次读取的情况。
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (code === C0.ESC) {
          // 双转义 —— 先发出，再开始新的
          emitSequence(data.slice(seqStart, i));
          seqStart = i;
          result.state = 'escape';
          i++;
        } else {
          // 无效 —— 将 ESC 视为文本
          result.state = 'ground';
          textStart = seqStart;
        }
        break;

      case 'escapeIntermediate':
        // 中间字节之后，等待终止字节
        if (isCSIIntermediate(code)) {
          // 更多中间字节
          i++;
        } else if (isEscFinal(code)) {
          // 终止字节 —— 完成该序列
          i++;
          emitSequence(data.slice(seqStart, i));
        } else {
          // 无效 —— 按文本处理
          result.state = 'ground';
          textStart = seqStart;
        }
        break;

      case 'csi':
        // X10 鼠标：CSI M + 3 个原始载荷字节（Cb+32, Cx+32, Cy+32）。
        // [ 后紧跟 M（偏移 2）表示无参数 — SGR 鼠标
        // （CSI < … M）首先有一个 `<` 参数字节，并在偏移 > 2 处到达 M。
        // 忽略 DECSET 1006 但支持 1000/1002 的终端会发出这种
        // 遗留编码；没有此分支，3 个载荷字节会泄漏
        // 作为文本透传（提示符中出现 `` `rK `` / `arK` 乱码）。
        //
        // 以 x10Mouse 为门控 — `\x1b[M` 也是 CSI DL（删除行）且
        // 盲目消费 3 个字符会破坏输出渲染（Parser/Ansi）
        // 并碎片化括号粘贴的 PASTE_END。只有 stdin 启用此功能。
        // 对每个 payload 槽的 ≥0x20 检查是双保险：X10
        // 保证 Cb≥32、Cx≥33、Cy≥33，因此控制字节（ESC=0x1B）在
        // 任何槽位意味着这是紧邻另一个序列的 CSI DL，而不是
        // 鼠标事件。检查全部三个槽位可防止 PASTE_END 的 ESC
        // 以免在粘贴内容以 `\x1b[M`+0-2 字符结尾时被消费。
        //
        // 已知限制：这计算的是 JS 字符串字符，但 X10 是字节
        // 定向且 stdin 使用 utf8 编码（App.tsx）。在列 162-191 ×
        // 第 96-159 行，两个坐标字节（0xC2-0xDF、0x80-0xBF）构成有效的
        // UTF-8 2 字节序列并折叠为一个字符——长度检查
        // 失败，事件会缓冲直到下一次按键吸收它。
        // 修复此问题需要 latin1 stdin；X10 的 223 坐标上限正是
        // SGR 被发明的原因，而在 162+ 列的无 SGR 终端很罕见。
        if (
          x10Mouse &&
          code === 0x4d /* M */ &&
          i - seqStart === 2 &&
          (i + 1 >= data.length || data.charCodeAt(i + 1) >= 0x20) &&
          (i + 2 >= data.length || data.charCodeAt(i + 2) >= 0x20) &&
          (i + 3 >= data.length || data.charCodeAt(i + 3) >= 0x20)
        ) {
          if (i + 4 <= data.length) {
            i += 4;
            emitSequence(data.slice(seqStart, i));
          } else {
            // 不完整 — 退出循环；输入结束时从 seqStart 缓冲。
            // 重新进入会通过无效 CSI 直落从 ground 状态重新分词。
            i = data.length;
          }
          break;
        }
        if (isCSIFinal(code)) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (isCSIParam(code) || isCSIIntermediate(code)) {
          i++;
        } else {
          // 无效 CSI —— 中止，按文本处理
          result.state = 'ground';
          textStart = seqStart;
        }
        break;

      case 'ss3':
        // SS3 序列：ESC O 后跟单个终止字节
        if (code >= 0x40 && code <= 0x7e) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else {
          // 无效 —— 按文本处理
          result.state = 'ground';
          textStart = seqStart;
        }
        break;

      case 'osc':
        if (code === C0.BEL) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (
          code === C0.ESC &&
          i + 1 < data.length &&
          data.charCodeAt(i + 1) === ESC_TYPE.ST
        ) {
          i += 2;
          emitSequence(data.slice(seqStart, i));
        } else {
          i++;
        }
        break;

      case 'dcs':
      case 'apc':
        if (code === C0.BEL) {
          i++;
          emitSequence(data.slice(seqStart, i));
        } else if (
          code === C0.ESC &&
          i + 1 < data.length &&
          data.charCodeAt(i + 1) === ESC_TYPE.ST
        ) {
          i += 2;
          emitSequence(data.slice(seqStart, i));
        } else {
          i++;
        }
        break;
    }
  }

  // 处理输入结束
  if (result.state === 'ground') {
    flushText();
  } else if (flush) {
    // 强制输出不完整序列
    const remaining = data.slice(seqStart);
    if (remaining) tokens.push({ type: 'sequence', value: remaining });
    result.state = 'ground';
  } else {
    // 缓冲不完整序列供下次调用
    result.buffer = data.slice(seqStart);
  }

  return { tokens, state: result };
}
