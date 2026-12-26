// UI/TUI/src/ink/termio/osc7501.ts
/**
 * OSC 7501——Program Status Protocol
 *
 * 一种终端转义序列，让程序告诉终端它正在做什么：idle、working、
 * blocked on the user、done 或 failed。终端负责呈现；程序只共享状态。
 *
 * 规范：https://www.superlogical.com/rex/docs/build/program-status
 *
 * 线路格式（主体是以 `:` 分隔的 `key=value` 对）：
 *
 *   ESC ] 7501 ; state=working:app=moss-tui:msg=<base64> ESC \
 *   ESC ] 7501 ; ?                                        ESC \   （检测）
 *
 * 每次报告都会*替换*被寻址的记录，因此必须保留的键
 * 必须在每次报告时重复。不认识该序列的终端会忽略它，
 * 这就是报告盲目发送的原因——没有检测往返。
 *
 * 本模块是纯编码/解析：无 I/O、无 React、无 channel 导入。
 * 值字符集排除 `:` 和 `;`，因此无需转义；自由文本值
 * （`msg`、`title`）是单行、无控制字符 UTF-8 的 base64。
 */

import { Buffer } from 'node:buffer';

import { isEnvTruthy } from '../../lib/env-utils';
import { ESC, ESC_TYPE } from './ansi';
import { OSC } from './osc';

/** 程序状态协议的 OSC 命令编号。 */
const PROGRAM_STATUS = OSC.PROGRAM_STATUS;

/** `ESC ]` —— OSC 引导符。 */
const OSC_PREFIX = ESC + String.fromCharCode(ESC_TYPE.OSC);

/**
 * 协议硬上限。违反任一上限的报告会被终端整体丢弃，
 * 因此编码器拒绝构建它，而不是截断成
 * 只应用了一半的记录。
 */
const PROGRAM_STATUS_LIMITS = {
  /** 完整序列，从 OSC 到 ST。最大的合法报告小于 3300。 */
  sequenceBytes: 4096,
  /** 编码后的 `msg` 字节（最多 2048 字节解码内容的 base64）。 */
  msgEncodedBytes: 2732,
  /** 解码后的 `msg` 字节。 */
  msgDecodedBytes: 2048,
  /** 编码后的 `title` 字节（最多 192 字节解码内容的 base64）。 */
  titleEncodedBytes: 256,
  /** 解码后的 `title` 字节。 */
  titleDecodedBytes: 192,
  /** `app` 字节。 */
  appBytes: 32,
  /** `id` 字节总数。 */
  idBytes: 128,
  /** 每个以 `/` 分隔的段的 `id` 字节数。 */
  idSegmentBytes: 32,
} as const;

/** 报告可携带的状态。`clear` 移除记录而非设置记录。 */
export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'clear';

/** `blocked` 记录所等待的内容。 */
export type ProgramBlockedKind = 'permission' | 'question' | 'auth';

/**
 * 一条 OSC 7501 报告。编码器在每条报告上都包含 `app`，
 * 因为每条报告都会完全替换其记录。
 */
type ProgramStatusRecord = {
  state: ProgramState;
  /**
   * 记录路径，例如 `build/test`。省略时寻址根记录，
   * 这正是单程序 TUI 使用的。
   */
  id?: string;
  /** 稳定的机器可读程序 id，例如 `moss-tui`。 */
  app?: string;
  /** 仅在 `blocked` 时有意义；其他情况下终端会忽略。 */
  kind?: ProgramBlockedKind;
  /** 仅在 `working`/`blocked` 时有意义；0-100，缺失 = 不确定。 */
  progress?: number;
  /** 简短的人类可读标签（线上传输时为 base64）。 */
  title?: string;
  /** 一行人类可读文本（线上传输时为 base64）。 */
  msg?: string;
};

/**
 * 将自由文本折叠为协议要求的单行无控制字符文本。
 * 控制字符（C0/C1、DEL）和换行会被合规终端拒绝，
 * 且可能偷渡序列边界，因此它们被直接丢弃而不是转义——
 * 该格式中没有转义机制。
 * 还会移除双向覆盖符和隔离符，防止不可信标签
 * 改变周围状态文本的方向。
 * @param text - 不可信文本（会话标题、工具命令、模型输出）。
 * @returns 移除控制字符和换行后的文本。
 */
function sanitizeProgramText(text: string): string {
  return text
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 在码点边界上按字节预算截断，使多字节字符绝不会被拆成无效的 UTF-8。
 * @param text - 要限制的文本。
 * @param maxBytes - UTF-8 字节预算。
 * @returns 预算内最长的前缀。
 */
function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (used + size > maxBytes) break;
    out += char;
    used += size;
  }
  return out;
}

/**
 * 经净化、受字节上限约束的 UTF-8 文本的 Base64。
 *
 * 协议对自由文本有两重上限——解码后的字节数和编码后的
 * base64——其中解码上限是约束性上限（2048 字节的 base64
 * 恰为 2732，192 字节恰为 256）。两者都会强制执行，使未来
 * 的上限变更无法静默产生超长值。
 * @param text - 要编码的原始文本。
 * @param decodedMaxBytes - 解码后 UTF-8 的字节预算。
 * @param encodedMaxBytes - 编码后 base64 的字节预算。
 * @returns base64 值；净化后文本为空时返回 `''`。
 */
function encodeText(text: string, decodedMaxBytes: number, encodedMaxBytes: number): string {
  const clean = truncateUtf8(sanitizeProgramText(text), decodedMaxBytes);
  if (clean === '') return '';
  const encoded = Buffer.from(clean, 'utf8').toString('base64');
  return encoded.length > encodedMaxBytes ? '' : encoded;
}

/** `id` 语法：以 `/` 分隔的 `[A-Za-z0-9_.+-]` 段。 */
function isValidRecordId(id: string): boolean {
  if (id.length === 0 || Buffer.byteLength(id, 'utf8') > PROGRAM_STATUS_LIMITS.idBytes)
    return false;
  const segments = id.split('/');
  if (segments.length > 8) return false;
  return segments.every(
    (segment) =>
      segment.length > 0 &&
      Buffer.byteLength(segment, 'utf8') <= PROGRAM_STATUS_LIMITS.idSegmentBytes &&
      /^[A-Za-z0-9_.+-]+$/.test(segment),
  );
}

/** `app` 语法：`[A-Za-z0-9_.+-]{1,32}`。 */
function isValidApp(app: string): boolean {
  return (
    app.length > 0 &&
    Buffer.byteLength(app, 'utf8') <= PROGRAM_STATUS_LIMITS.appBytes &&
    /^[A-Za-z0-9_.+-]+$/.test(app)
  );
}

/**
 * 构建一条 OSC 7501 报告。
 *
 * 当记录无法合法编码时返回 `''`（未知状态、在不允许的状态上携带
 * `kind`/`progress`、`app`/`id` 超出其语法范围，或正文超出
 * 序列上限）——调用方会跳过写入，而不是发送一条
 * 会被终端丢弃的报告。
 *
 * 有意不将该序列包装为 tmux/screen 透传：透传报告会到达
 * 外层终端，而外层终端无法区分不同窗格，也看不到程序退出，
 * 从而破坏协议的记录生命周期。实现了 OSC 7501 的复用器
 * 会直接接收它。
 *
 * @param record - 要编码的报告。
 * @returns 完整的序列；无法编码时返回 `''`。
 */
export function programStatus(record: ProgramStatusRecord): string {
  const { state } = record;
  // 转发 `id`：丢弃它会把定向清除扩大为“移除每个
  // 终端上的记录"，抹掉其他程序拥有的记录。
  if (state === 'clear') return clearProgramStatus(record.id);

  const pairs: string[] = [`state=${state}`];

  if (record.id !== undefined) {
    if (!isValidRecordId(record.id)) return '';
    pairs.push(`id=${record.id}`);
  }

  if (record.kind !== undefined) {
    // `kind` 仅为 `blocked` 定义；其他任何情况都不得携带它。
    if (state !== 'blocked') return '';
    if (record.kind !== 'permission' && record.kind !== 'question' && record.kind !== 'auth')
      return '';
    pairs.push(`kind=${record.kind}`);
  }

  if (record.progress !== undefined) {
    // `progress` 仅对 `working`/`blocked` 定义。
    if (state !== 'working' && state !== 'blocked') return '';
    if (!Number.isInteger(record.progress) || record.progress < 0 || record.progress > 100)
      return '';
    pairs.push(`progress=${record.progress}`);
  }

  if (record.app !== undefined) {
    if (!isValidApp(record.app)) return '';
    pairs.push(`app=${record.app}`);
  }

  if (record.title !== undefined) {
    const encoded = encodeText(
      record.title,
      PROGRAM_STATUS_LIMITS.titleDecodedBytes,
      PROGRAM_STATUS_LIMITS.titleEncodedBytes,
    );
    if (encoded !== '') pairs.push(`title=${encoded}`);
  }

  if (record.msg !== undefined) {
    const encoded = encodeText(
      record.msg,
      PROGRAM_STATUS_LIMITS.msgDecodedBytes,
      PROGRAM_STATUS_LIMITS.msgEncodedBytes,
    );
    if (encoded !== '') pairs.push(`msg=${encoded}`);
  }

  const body = pairs.join(':');
  // 以 ST 终止：规范允许 BEL 或 ST，而 ST 避免 BEL 的副作用
  // （tmux bell-action、终端蜂鸣）在实现此功能的终端上。
  const sequence = `${OSC_PREFIX}${PROGRAM_STATUS};${body}${ESC}\\`;
  if (Buffer.byteLength(sequence, 'utf8') > PROGRAM_STATUS_LIMITS.sequenceBytes) return '';
  return sequence;
}

/**
 * 构建 `clear` 报告。带 `id` 时移除该记录及其下所有记录；不带时移除终端上所有记录。
 *
 * 注意协议已在进程退出或下一个 shell 提示开始时丢弃 `working`/`blocked` 记录，
 * 并特意保留 `done`/`error` 供用户查找——因此正常退出不得清除。
 * @param id - 要移除的记录路径；省略则清除所有记录。
 * @returns 完整序列，id 畸形时为 `''`。
 */
function clearProgramStatus(id?: string): string {
  if (id === undefined) return `${OSC_PREFIX}${PROGRAM_STATUS};state=clear${ESC}\\`;
  if (!isValidRecordId(id)) return '';
  return `${OSC_PREFIX}${PROGRAM_STATUS};state=clear:id=${id}${ESC}\\`;
}

/**
 * 是否报告程序状态。
 *
 * 默认开启：该协议在未实现它的终端上是无操作（未知 OSC 被忽略），
 * 因此唯一的硬性要求是交互式 stdout——管道或重定向的 stdout 没有可报告的终端。
 * `MOSS_TUI_PROGRAM_STATUS` 可用任意假值拼写（`0`、`false`、`no`、`off`）禁用它。
 *
 * @param stdoutIsTTY - stdout 是否为交互式终端。
 * @param env - 读取退出选择的环境。
 * @returns 应发出报告时为 true。
 */
export function supportsProgramStatus(
  stdoutIsTTY: boolean = process.stdout.isTTY === true,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!stdoutIsTTY) return false;
  const flag = env.MOSS_TUI_PROGRAM_STATUS;
  if (flag === undefined || flag === '') return true;
  return isEnvTruthy(flag);
}
