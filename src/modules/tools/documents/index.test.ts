// src/modules/tools/documents/index.test.ts
// documents 写入/修正/追加与路径边界单测（临时目录，不触碰真实 ~/.moss）。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { Environment } from '../../../core/types';
import type { ToolContext, ToolResult } from '../types';
import createExecute from './index';

let sandbox: string;
let env: Environment;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'moss-documents-'));
  const packageDocs = join(sandbox, 'package', 'agent', 'documents');
  mkdirSync(packageDocs, { recursive: true });
  writeFileSync(join(packageDocs, 'INDEX.md'), '# Package Index\n', 'utf8');
  env = {
    dataDir: join(sandbox, 'data'),
    packageRoot: join(sandbox, 'package'),
  } as unknown as Environment;
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

function textOf(result: ToolResult): string {
  return result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
}

async function run(params: Record<string, unknown>, workspaceId?: string): Promise<ToolResult> {
  const tool = createExecute(env);
  const ctx = {
    sessionId: 'test-session',
    cwd: sandbox,
    toolCallId: 'test-tool-call',
    emit: () => {},
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      getLevel: () => 'info',
    },
    services: { tryResolve: () => null },
    ...(workspaceId ? { workspaceId } : {}),
  } as unknown as ToolContext;
  return tool.execute(params, ctx);
}

describe('documents: 写入与读取', () => {
  test('write 写入全局文档库，read 能读回，且不写包内目录', async () => {
    const written = await run({ action: 'write', path: 'browser/tips.md', content: '# Tips\n' });
    expect(written.isError).toBeFalsy();

    const globalFile = join(sandbox, 'data', 'agent', 'documents', 'browser', 'tips.md');
    expect(readFileSync(globalFile, 'utf8')).toBe('# Tips\n');
    expect(existsSync(join(sandbox, 'package', 'agent', 'documents', 'browser', 'tips.md'))).toBe(
      false,
    );

    const read = await run({ action: 'read', path: 'browser/tips.md' });
    expect(read.isError).toBeFalsy();
    expect(textOf(read)).toContain('# Tips');
  });

  test('append 在无尾换行文件后补换行再追加', async () => {
    await run({ action: 'write', path: 'notes.md', content: 'line1' });
    const appended = await run({ action: 'append', path: 'notes.md', content: 'line2' });
    expect(appended.isError).toBeFalsy();

    const file = join(sandbox, 'data', 'agent', 'documents', 'notes.md');
    expect(readFileSync(file, 'utf8')).toBe('line1\nline2');
  });
});

describe('documents: patch 精确替换', () => {
  test('唯一命中时替换成功', async () => {
    await run({ action: 'write', path: 'ptc.md', content: 'alpha beta alpha\n' });
    const patched = await run({
      action: 'patch',
      path: 'ptc.md',
      oldText: 'beta',
      newText: 'BETA',
    });
    expect(patched.isError).toBeFalsy();

    const file = join(sandbox, 'data', 'agent', 'documents', 'ptc.md');
    expect(readFileSync(file, 'utf8')).toBe('alpha BETA alpha\n');
  });

  test('多处命中且未开启 replaceAll 时拒绝并保持原文', async () => {
    await run({ action: 'write', path: 'ptc.md', content: 'alpha beta alpha\n' });
    const patched = await run({ action: 'patch', path: 'ptc.md', oldText: 'alpha', newText: 'A' });
    expect(patched.isError).toBe(true);

    const file = join(sandbox, 'data', 'agent', 'documents', 'ptc.md');
    expect(readFileSync(file, 'utf8')).toBe('alpha beta alpha\n');
  });
});

describe('documents: 路径与位置边界', () => {
  test('拒绝 ../、绝对路径与非 .md 路径', async () => {
    for (const path of ['../outside.md', join(sandbox, 'absolute.md'), 'notes.txt']) {
      const result = await run({ action: 'write', path, content: 'x' });
      expect(result.isError).toBe(true);
    }
    expect(existsSync(join(sandbox, 'outside.md'))).toBe(false);
  });

  test('工作台 documents 存在时写入工作台而不是全局库', async () => {
    const workspaceDocs = join(sandbox, 'data', 'agent', 'workspace', 'demo', 'documents');
    mkdirSync(workspaceDocs, { recursive: true });

    const written = await run(
      { action: 'write', path: 'tips.md', content: '# Workspace\n' },
      'demo',
    );
    expect(written.isError).toBeFalsy();
    expect(existsSync(join(workspaceDocs, 'tips.md'))).toBe(true);
    expect(existsSync(join(sandbox, 'data', 'agent', 'documents', 'tips.md'))).toBe(false);
  });

  test('delete 拒绝删除 INDEX.md', async () => {
    await run({ action: 'write', path: 'INDEX.md', content: '# Index\n' });
    const deleted = await run({ action: 'delete', path: 'INDEX.md' });
    expect(deleted.isError).toBe(true);
    expect(existsSync(join(sandbox, 'data', 'agent', 'documents', 'INDEX.md'))).toBe(true);
  });
});
