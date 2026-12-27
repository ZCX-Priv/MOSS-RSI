// src/modules/context/healer/arg-normalize.test.ts
// 工具参数语义归一化单测：edit/terminal/browser 常见笔误的确定性修复。

import { describe, expect, test } from 'bun:test';

import { normalizeToolArgs } from './arg-normalize';
import { healToolCall } from './index';
import { validateAndFixSchema } from './schema-fix';

describe('normalizeToolArgs: edit', () => {
  test('edits[] 中 newText/oldText → newString/oldString', () => {
    const res = normalizeToolArgs('edit', {
      path: 'a.ts',
      edits: [{ oldText: 'a', newText: 'b' }],
    });
    expect(res.fixes.length).toBe(2);
    expect(res.args).toEqual({ path: 'a.ts', edits: [{ oldString: 'a', newString: 'b' }] });
  });

  test('files[].edits[] 同样迁移', () => {
    const res = normalizeToolArgs('edit', {
      files: [{ path: 'x.ts', edits: [{ oldText: 'a', newText: 'b' }] }],
    });
    expect(res.args).toEqual({
      files: [{ path: 'x.ts', edits: [{ oldString: 'a', newString: 'b' }] }],
    });
  });

  test('已有 newString 不覆盖（不迁移 newText）', () => {
    const res = normalizeToolArgs('edit', {
      edits: [{ oldString: 'a', newString: 'b', newText: 'c' }],
    });
    expect(res.fixes).toEqual([]);
    expect(res.args).toEqual({ edits: [{ oldString: 'a', newString: 'b', newText: 'c' }] });
  });
});

describe('normalizeToolArgs: terminal', () => {
  test('命令误写进 action → 迁移 command + action=exec，且通过 schema 校验', () => {
    const res = normalizeToolArgs('terminal', {
      action: 'cd "C:\\work"; python -c "print(1)"',
      raw: true,
    });
    expect(res.fixes.length).toBe(1);
    expect(res.args).toMatchObject({
      action: 'exec',
      command: 'cd "C:\\work"; python -c "print(1)"',
      raw: true,
    });
    const check = validateAndFixSchema(
      res.args as Record<string, unknown>,
      {
        type: 'object',
        properties: {
          command: { type: 'string' },
          action: {
            type: 'string',
            enum: ['exec', 'create', 'send', 'read', 'list', 'kill', 'restart'],
          },
          raw: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      true,
    );
    expect(check.valid).toBe(true);
  });

  test('短拼写 execute 不当作命令', () => {
    const res = normalizeToolArgs('terminal', { action: 'execute' });
    expect(res.fixes).toEqual([]);
    expect(res.args).toEqual({ action: 'execute' });
  });

  test('已有 command 时不动 action', () => {
    const res = normalizeToolArgs('terminal', { action: 'bad', command: 'ls' });
    expect(res.fixes).toEqual([]);
  });

  test('合法 action 不动', () => {
    const res = normalizeToolArgs('terminal', { action: 'exec', command: 'ls' });
    expect(res.fixes).toEqual([]);
  });
});

describe('normalizeToolArgs: browser', () => {
  test('reload → navigate + reload=true', () => {
    const res = normalizeToolArgs('browser', { action: 'reload', tab: 't12' });
    expect(res.fixes.length).toBe(1);
    expect(res.args).toEqual({ action: 'navigate', reload: true, tab: 't12' });
  });

  test('back/forward 同样映射', () => {
    expect(normalizeToolArgs('browser', { action: 'back' }).args).toEqual({
      action: 'navigate',
      back: true,
    });
    expect(normalizeToolArgs('browser', { action: 'forward' }).args).toEqual({
      action: 'navigate',
      forward: true,
    });
  });

  test('已显式给布尔参数时不覆盖', () => {
    const res = normalizeToolArgs('browser', { action: 'reload', reload: false });
    expect(res.args).toEqual({ action: 'navigate', reload: false });
  });
});

describe('normalizeToolArgs: 其它工具', () => {
  test('不认识的工具原样返回原引用', () => {
    const args = { a: 1 };
    const res = normalizeToolArgs('read', args);
    expect(res.fixes).toEqual([]);
    expect(res.args).toBe(args);
  });
});

describe('healToolCall 集成：参数归一化先于 schema 校验', () => {
  test('terminal 命令误写 action：自愈通过且记录 arg-normalize', () => {
    const terminalSchema = {
      type: 'object',
      properties: {
        command: { type: 'string' },
        action: {
          type: 'string',
          enum: ['exec', 'create', 'send', 'read', 'list', 'kill', 'restart'],
        },
        raw: { type: 'boolean' },
      },
      additionalProperties: false,
    };
    const registry = {
      get: (name: string) => (name === 'terminal' ? { name, inputSchema: terminalSchema } : null),
      listSchemas: () => [{ name: 'terminal', inputSchema: terminalSchema }],
    };
    const heal = healToolCall({
      toolName: 'terminal',
      arguments: JSON.stringify({ action: 'echo hi > out.txt', raw: true }),
      registry,
      config: { enabled: true, toolNameFuzzy: true, schemaFix: true },
      env: {} as never,
    });
    expect(heal.executable).toBe(true);
    expect(heal.args).toMatchObject({ action: 'exec', command: 'echo hi > out.txt', raw: true });
    expect(heal.healLog.some((h) => h.kind === 'arg-normalize')).toBe(true);
  });
});
