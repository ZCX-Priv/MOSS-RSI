// UI/ServerUI/src/lib/log-parser.ts
// 解析后端日志行：[timestamp] LEVEL [pid:xxx] [scope] message（与 core/logger.ts 格式一致）。

import type { LogLevel } from '../types/api';

export interface ParsedLogLine {
  time: string;
  level: LogLevel;
  scope: string;
  message: string;
  raw: string;
}

const LOG_LINE_RE =
  /^(\S+)\s+(DEBUG|INFO|WARN|ERROR|FATAL)\s*(?:\[pid:\d+\])?\s*\[([^\]]*)\]\s?(.*)$/;

export function parseLogLine(raw: string): ParsedLogLine {
  const match = LOG_LINE_RE.exec(raw);
  if (!match) {
    return { time: '', level: 'info', scope: '', message: raw, raw };
  }
  const level = match[2].toLowerCase() as LogLevel;
  return {
    time: match[1],
    level,
    scope: match[3],
    message: match[4],
    raw,
  };
}
