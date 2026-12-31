// src/modules/server/ws-handler.test.ts
// WS 订阅回归测试：验证 session.subscribe 不触发递归栈溢出，且订阅索引能正确建立与清理。

import { describe, expect, test } from 'bun:test';

import type { Environment, Logger, ServiceRegistry } from '../../core/types';
import type { WSConnection } from './types';
import { WsHandler } from './ws-handler';

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  child: () => logger,
  setLevel: () => {},
  getLevel: () => 'error',
};

const env: Environment = {
  platform: 'win32',
  arch: 'x64',
  isWindows: true,
  isMac: false,
  isLinux: false,
  isAndroid: false,
  homeDir: 'C:/moss-test',
  dataDir: 'C:/moss-test/.moss',
  configDir: 'C:/moss-test/.moss/config',
  logsDir: 'C:/moss-test/.moss/logs',
  pidFile: 'C:/moss-test/.moss/moss.pid',
  runtimeVersion: 'test',
  pid: 1,
  packageRoot: 'C:/moss-test/package',
};

function createHandler(): {
  handler: WsHandler;
  sent: Array<Record<string, unknown>>;
} {
  const services = { tryResolve: () => null } as unknown as ServiceRegistry;
  const handler = new WsHandler(services, logger, env);
  const sent: Array<Record<string, unknown>> = [];
  const conn: WSConnection = {
    id: 'conn-1',
    send(message: unknown): number {
      if (typeof message === 'string') {
        sent.push(JSON.parse(message) as Record<string, unknown>);
      } else if (typeof message === 'object' && message !== null) {
        sent.push(message as Record<string, unknown>);
      }
      return 1;
    },
    close: () => {},
  };
  handler.registerConnection(conn);
  return { handler, sent };
}

describe('WsHandler 订阅', () => {
  test('session.subscribe 不触发递归栈溢出，重复订阅不重复投递', async () => {
    const { handler, sent } = createHandler();

    await handler.handleMessage(
      'conn-1',
      JSON.stringify({ type: 'session.subscribe', sessionId: 'sess-1' }),
    );
    expect(sent.filter((msg) => msg.type === 'session.subscribed')).toHaveLength(1);

    sent.length = 0;
    handler.sendToSession('sess-1', { type: 'probe', sessionId: 'sess-1' });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.type).toBe('probe');

    await handler.handleMessage(
      'conn-1',
      JSON.stringify({ type: 'session.subscribe', sessionId: 'sess-1' }),
    );
    sent.length = 0;
    handler.sendToSession('sess-1', { type: 'probe', sessionId: 'sess-1' });
    expect(sent).toHaveLength(1);
  });

  test('连接断开后清理订阅索引，不再投递事件', async () => {
    const { handler, sent } = createHandler();

    await handler.handleMessage(
      'conn-1',
      JSON.stringify({ type: 'session.subscribe', sessionId: 'sess-1' }),
    );
    handler.unregisterConnection('conn-1');

    sent.length = 0;
    handler.sendToSession('sess-1', { type: 'probe', sessionId: 'sess-1' });
    expect(sent).toHaveLength(0);
  });
});
