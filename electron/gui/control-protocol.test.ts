// electron/gui/control-protocol.test.ts
import { describe, expect, test } from 'bun:test';

import { parseControlRequest, serializeControlResponse } from './control-protocol';

describe('control-protocol', () => {
  test('解析合法请求', () => {
    expect(parseControlRequest(JSON.stringify({ token: 'abc', command: 'show' }))).toEqual({
      token: 'abc',
      command: 'show',
    });
  });

  test('解析内部 GUI / WebUI 显示命令', () => {
    expect(parseControlRequest(JSON.stringify({ token: 'abc', command: 'show-gui' }))).toEqual({
      token: 'abc',
      command: 'show-gui',
    });
    expect(parseControlRequest(JSON.stringify({ token: 'abc', command: 'show-webui' }))).toEqual({
      token: 'abc',
      command: 'show-webui',
    });
  });

  test('拒绝空 token', () => {
    expect(parseControlRequest(JSON.stringify({ token: '', command: 'show' }))).toBeNull();
  });

  test('拒绝未知命令', () => {
    expect(parseControlRequest(JSON.stringify({ token: 'abc', command: 'rm -rf' }))).toBeNull();
  });

  test('拒绝非法 JSON', () => {
    expect(parseControlRequest('{not json')).toBeNull();
    expect(parseControlRequest('null')).toBeNull();
  });

  test('响应序列化为单行 JSON', () => {
    const line = serializeControlResponse({ ok: true, data: { pong: true } });
    expect(line.endsWith('\n')).toBe(true);
    expect(line.trimEnd().includes('\n')).toBe(false);
    expect(JSON.parse(line.trimEnd())).toEqual({ ok: true, data: { pong: true } });
  });
});
