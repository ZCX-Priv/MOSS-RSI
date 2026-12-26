// UI/TUI/src/lib/crash-detail.ts
/**
 * 用于退出通道的崩溃序列化（src/view/plugin.ts）。
 *
 * 仅含消息的崩溃行（`Minified React error #185`）会丢失
 * 堆栈、`.cause` 链以及 React 附加信息（componentStack、digest），
 * 而生产构建仍会携带这些内容。这些辅助函数会序列化全部内容并
 * 追加到 ~/.moss/tui/crash.log。
 *
 * 无依赖（仅使用 node 内置模块和 paths），因此验证脚本可以
 * 在无需插件图的情况下加载它。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './paths';

/** 单个序列化层级：崩溃本身或其 `.cause` 链中的一环。 */
interface CrashDetailLevel {
  /** 构造函数名（`TypeError`），或非 Error 的 JS typeof。 */
  readonly name: string;
  readonly message: string;
  /** 当该级别是携带多帧栈的 Error 时的原始多帧栈。 */
  readonly stack?: string;
}

/** 完整崩溃序列化：错误、其 cause 链以及 React 附加信息。 */
interface CrashDetail {
  readonly message: string;
  /** Head 级堆栈（=== levels[0].stack）。 */
  readonly stack?: string;
  /** 错误后跟每一条 `.cause` 链，最外层优先。 */
  readonly levels: readonly CrashDetailLevel[];
  /** 附加到错误对象时的 React 组件树追踪。 */
  readonly componentStack?: string;
  /** 附加到错误对象上的 React 生产环境摘要（digest）。 */
  readonly digest?: string;
  /** 用于必须保持单行的日志的 `${name}: ${message}` 单行文本。 */
  readonly summary: string;
  /** crash.log 在其头部行之后存储的完整多行块。 */
  readonly text: string;
}

/** 病态（自引用或相互引用）的 cause 链不得陷入循环。 */
const MAX_CAUSE_LEVELS = 8;
/** 限制序列化块的大小，使巨大的合成栈不会让 crash.log 无界增长。 */
const MAX_TEXT_CHARS = 32 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** 用于自身字符串转换会抛出的值的替代文本。 */
const UNSERIALIZABLE = '[unserializable value]';

/**
 * 读取一个访问时可能抛出的值的某个属性（getter 或 Proxy 陷阱）；
 * 抛出时读作 undefined。崩溃漏斗在退出锁存设置之后运行，
 * 因此从这里逃逸的异常会跳过其后的清理工作。
 */
function safeProp(record: Record<string, unknown>, key: string): unknown {
  try {
    return record[key];
  } catch {
    return undefined;
  }
}

/** 对可能敌意的值执行 instanceof：Proxy 也能拦截
 * getPrototypeOf，这必须以与属性读取相同的方式降级。 */
function safeInstanceOfError(value: unknown): boolean {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/**
 * 三级字符串化：先 String(value)，再 Object.prototype.toString.call
 * （本身再次包装——Symbol.toStringTag 的 getter 也可能抛出），
 * 最后是固定字面量。永不抛出。
 */
function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    // Fall through to the second conversion.
  }
  try {
    return Object.prototype.toString.call(value);
  } catch {
    // Fall through to the fixed literal.
  }
  return UNSERIALIZABLE;
}

function serializeLevel(error: unknown): CrashDetailLevel {
  if (safeInstanceOfError(error) && isRecord(error)) {
    const rawName = safeProp(error, 'name');
    const rawStack = safeProp(error, 'stack');
    const rawMessage = safeProp(error, 'message');
    const name = typeof rawName === 'string' && rawName !== '' ? rawName : 'Error';
    const stack = typeof rawStack === 'string' && rawStack !== '' ? rawStack : undefined;
    // 非字符串消息仍会转成字符串（恶意的 Error 可能携带 42）；
    // 只有抛出异常的转换才降级为固定字面量。
    const message = typeof rawMessage === 'string' ? rawMessage : safeString(rawMessage);
    return { name, message, ...(stack === undefined ? {} : { stack }) };
  }
  return { name: typeof error, message: safeString(error) };
}

/** 为文本序列化缩进（多帧）块的每一行。 */
const indentBlock = (block: string): string => block.replace(/^/gm, '    ');

/**
 * 序列化未知的崩溃值：头部消息 + 堆栈、逐层展开的
 * `.cause` 链，以及附加时的 componentStack / digest。绝不抛异常也
 * 绝不循环 —— 崩溃路径自身的诊断不得变成第二次
 * 崩溃。为 scripts/verify-crash-detail 导出。
 */
export function serializeCrashDetail(error: unknown): CrashDetail {
  const levels: CrashDetailLevel[] = [serializeLevel(error)];
  // 跟随 .cause 链接（ES2022 Error cause 加手动附加的）；
  // seen 集合阻止自引用/互引用，上限阻止荒谬的链。
  const seen = new Set<unknown>([error]);
  let current = isRecord(error) ? safeProp(error, 'cause') : undefined;
  while (
    levels.length < MAX_CAUSE_LEVELS &&
    current !== undefined &&
    current !== null &&
    !seen.has(current)
  ) {
    seen.add(current);
    levels.push(serializeLevel(current));
    current = isRecord(current) ? safeProp(current, 'cause') : undefined;
  }
  const head = levels[0];
  const rawComponentStack = isRecord(error) ? safeProp(error, 'componentStack') : undefined;
  const rawDigest = isRecord(error) ? safeProp(error, 'digest') : undefined;
  const componentStack =
    typeof rawComponentStack === 'string' && rawComponentStack !== ''
      ? rawComponentStack
      : undefined;
  const digest = typeof rawDigest === 'string' && rawDigest !== '' ? rawDigest : undefined;
  const summary = safeInstanceOfError(error) ? `${head.name}: ${head.message}` : head.message;
  const lines: string[] = [`MOSS crashed: ${summary}`];
  levels.forEach((level, index) => {
    lines.push(`level ${index}${index === 0 ? '' : ' (cause)'}: ${level.name}: ${level.message}`);
    if (level.stack !== undefined) lines.push('  stack:', indentBlock(level.stack));
  });
  if (componentStack !== undefined) lines.push('componentStack:', indentBlock(componentStack));
  if (digest !== undefined) lines.push(`digest: ${digest}`);
  let text = lines.join('\n');
  if (text.length > MAX_TEXT_CHARS) text = `${text.slice(0, MAX_TEXT_CHARS)}\n...(truncated)`;
  return {
    message: head.message,
    ...(head.stack === undefined ? {} : { stack: head.stack }),
    levels,
    ...(componentStack === undefined ? {} : { componentStack }),
    ...(digest === undefined ? {} : { digest }),
    summary,
    text,
  };
}

/**
 * crash.log 行：restart.log 的 `<UTC ISO> pid=<pid>` 头部风格
 * （writeRestartLine 先例，src/update.ts），后跟详情块。
 * @param detail - 序列化的崩溃（serializeCrashDetail）。
 * @param at - 崩溃时间戳（注入以便格式保持可测试）。
 * @param pid - 进程 id（注入以便格式保持可测试）。
 */
function formatCrashLogLine(detail: CrashDetail, at: Date, pid: number): string {
  return `${at.toISOString()} pid=${pid} ${detail.text}\n`;
}

/**
 * 将崩溃详情追加到 `<dir>/crash.log`（默认 `~/.moss/tui`，
 * DATA_DIR——与 restart.log 相同的用户主目录解析方式，绝不硬编码
 * 路径）。所有失败都会被吞掉：事后诊断绝不能拖垮
 * 退出路径（遵循 mouse-debug.log 先例）。
 * @param detail - 序列化后的崩溃（serializeCrashDetail）。
 * @param dir - 数据目录覆盖（验证脚本指向临时目录）。
 */
export function appendCrashLog(detail: CrashDetail, dir: string = DATA_DIR): void {
  try {
    mkdirSync(dir, { recursive: true });
    // 创建时 0600：栈可能镜像消息内容（mouse-debug.log
    // 和 history.jsonl 先例，参见 scripts/verify-data-file-perms）。
    appendFileSync(join(dir, 'crash.log'), formatCrashLogLine(detail, new Date(), process.pid), {
      mode: 0o600,
    });
  } catch {
    // Post-mortem only — see doc comment.
  }
}
