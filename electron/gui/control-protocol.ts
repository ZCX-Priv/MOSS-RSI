// electron/gui/control-protocol.ts
// 控制管道的一行 JSON 协议：纯编解码 + 校验，供主进程与 bun test 共用。

type ControlCommand = 'ping' | 'show' | 'hide' | 'status' | 'quit' | 'show-gui' | 'show-webui';

const COMMANDS = new Set<ControlCommand>([
  'ping',
  'show',
  'hide',
  'status',
  'quit',
  'show-gui',
  'show-webui',
]);

export interface ControlRequest {
  token: string;
  command: ControlCommand;
}

export interface ControlResponse {
  ok: boolean;
  data?: unknown;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 解析一行控制请求；非法结构返回 null。 */
export function parseControlRequest(line: string): ControlRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const token = parsed.token;
  const command = parsed.command;
  if (typeof token !== 'string' || !token) return null;
  if (typeof command !== 'string' || !COMMANDS.has(command as ControlCommand)) return null;
  return { token, command: command as ControlCommand };
}

/** 序列化为一行 JSON（带换行）。 */
export function serializeControlResponse(response: ControlResponse): string {
  return `${JSON.stringify(response)}\n`;
}
