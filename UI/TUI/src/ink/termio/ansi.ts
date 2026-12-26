// UI/TUI/src/ink/termio/ansi.ts
/**
 * ANSI 控制字符与转义序列引导符
 *
 * 基于 ECMA-48 / ANSI X3.64 标准。
 */

/**
 * C0（7 位）控制字符
 */
export const C0 = {
  NUL: 0x00,
  SOH: 0x01,
  STX: 0x02,
  ETX: 0x03,
  EOT: 0x04,
  ENQ: 0x05,
  ACK: 0x06,
  BEL: 0x07,
  BS: 0x08,
  HT: 0x09,
  LF: 0x0a,
  VT: 0x0b,
  FF: 0x0c,
  CR: 0x0d,
  SO: 0x0e,
  SI: 0x0f,
  DLE: 0x10,
  DC1: 0x11,
  DC2: 0x12,
  DC3: 0x13,
  DC4: 0x14,
  NAK: 0x15,
  SYN: 0x16,
  ETB: 0x17,
  CAN: 0x18,
  EM: 0x19,
  SUB: 0x1a,
  ESC: 0x1b,
  FS: 0x1c,
  GS: 0x1d,
  RS: 0x1e,
  US: 0x1f,
  DEL: 0x7f,
} as const;

// 用于输出生成的字符串常量

/** ESC 控制字符 (0x1B)，每个转义序列的引导符。 */
export const ESC = '\x1b';

/** BEL 控制字符（0x07），常见的 OSC 序列终止符。 */
export const BEL = '\x07';

/** CSI 和 OSC 序列内部使用的参数分隔符。 */
export const SEP = ';';

/**
 * 转义序列类型引导符（ESC 后的字节）
 */
export const ESC_TYPE = {
  CSI: 0x5b, // [ —— 控制序列引导符
  OSC: 0x5d, // ] —— 操作系统命令
  DCS: 0x50, // P —— 设备控制字符串
  APC: 0x5f, // _ —— 应用程序命令
  PM: 0x5e, // ^ —— 隐私消息
  SOS: 0x58, // X —— 字符串开始
  ST: 0x5c, // \ - String Terminator
} as const;

/**
 * 检查字节是否为 C0 控制字符。
 * @param byte - 要检查的字节值。
 * @returns 字节位于 C0 范围（0x00-0x1F）或为 DEL（0x7F）时为 true。
 */
export function isC0(byte: number): boolean {
  return byte < 0x20 || byte === 0x7f;
}

/**
 * 检查一个字节是否为 ESC 序列的终止字节（0-9、:、;、<、=、>、?、@ 到 ~）。
 * ESC 序列的终止字节范围比 CSI 更宽。
 * @param byte - 要检查的字节值。
 * @returns 当字节处于终止字节范围（0x30-0x7E）时返回 true。
 */
export function isEscFinal(byte: number): boolean {
  return byte >= 0x30 && byte <= 0x7e;
}
