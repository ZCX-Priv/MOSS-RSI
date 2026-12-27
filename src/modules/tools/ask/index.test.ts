// src/modules/tools/ask/index.test.ts
// ask 工具参数归一化单测：options 缺 value 时自动取 label（避免 schema 校验失败后模型重试）。

import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'bun:test';

import { validateAndFixSchema } from '../../context/healer/schema-fix';
import type { AskOutcome, AskPayload, ToolContext } from '../types';
import askTool from './index';

function makeCtx(captured?: { payload?: AskPayload }): ToolContext {
  return {
    sessionId: 'test-session',
    cwd: process.cwd(),
    toolCallId: 'test-tool-call',
    emit: () => {},
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    services: { tryResolve: () => null },
    askUser: async (payload: AskPayload): Promise<AskOutcome> => {
      if (captured) captured.payload = payload;
      return {
        action: 'accept',
        answers: [{ selectedValues: ['选项A'], selectedLabels: ['选项A'] }],
      };
    },
  } as unknown as ToolContext;
}

describe('ask 工具 options 归一化', () => {
  test('单选 options 缺 value：自动用 label 补齐', async () => {
    const captured: { payload?: AskPayload } = {};
    const result = await askTool.execute(
      {
        questions: [
          {
            question: '选哪个？',
            answerType: 'single',
            options: [{ label: '选项A', description: '说明' }, { label: '选项B' }],
          },
        ],
      },
      makeCtx(captured),
    );
    expect(result.isError).toBeFalsy();
    const options = captured.payload?.questions[0]?.options ?? [];
    expect(options.map((o) => o.value)).toEqual(['选项A', '选项B']);
    expect(options.map((o) => o.label)).toEqual(['选项A', '选项B']);
    expect(options[0].description).toBe('说明');
  });

  test('显式 value 保留；缺 value 的项用 label 补齐（多选）', async () => {
    const captured: { payload?: AskPayload } = {};
    const result = await askTool.execute(
      {
        questions: [
          {
            question: '选多个',
            answerType: 'multi',
            options: [{ label: 'A', value: 'a' }, { label: 'B' }],
          },
        ],
      },
      makeCtx(captured),
    );
    expect(result.isError).toBeFalsy();
    expect(captured.payload?.questions[0]?.options?.map((o) => o.value)).toEqual(['a', 'B']);
  });

  test('旧扁平单题形态同样补 value', async () => {
    const captured: { payload?: AskPayload } = {};
    const result = await askTool.execute(
      {
        question: '选一个',
        answerType: 'single',
        options: [{ label: '甲' }, { label: '乙' }],
      },
      makeCtx(captured),
    );
    expect(result.isError).toBeFalsy();
    expect(captured.payload?.questions[0]?.options?.map((o) => o.value)).toEqual(['甲', '乙']);
  });

  test('缺少 label 仍返回错误', async () => {
    const captured: { payload?: AskPayload } = {};
    const result = await askTool.execute(
      {
        questions: [
          {
            question: '选哪个？',
            answerType: 'single',
            options: [{ value: 'a' }, { label: 'B' }],
          },
        ],
      },
      makeCtx(captured),
    );
    expect(result.isError).toBe(true);
    expect(captured.payload).toBeUndefined();
  });

  test('ask schema 接受缺 value 的 options（healer 校验通过）', () => {
    const toolJson = JSON.parse(readFileSync(new URL('./tool.json', import.meta.url), 'utf8')) as {
      inputSchema: unknown;
    };
    const check = validateAndFixSchema(
      {
        questions: [
          {
            question: '选哪个？',
            answerType: 'single',
            options: [{ label: 'A' }, { label: 'B' }],
          },
        ],
      },
      toolJson.inputSchema,
      true,
    );
    expect(check.valid).toBe(true);
  });
});
