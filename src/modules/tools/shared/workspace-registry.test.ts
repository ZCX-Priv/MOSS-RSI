// src/modules/tools/shared/workspace-registry.test.ts
// 工作台注册表：清单解析 / 名称集合 / 安装状态 / 非法 id 防护。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import type { Environment, Logger } from '../../../core/types';
import { createWorkspaceRegistry } from './workspace-registry';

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

function makeEnv(root: string): Environment {
  return {
    platform: 'win32',
    arch: 'x64',
    isWindows: true,
    isMac: false,
    isLinux: false,
    isAndroid: false,
    homeDir: root,
    dataDir: root,
    configDir: join(root, 'config'),
    logsDir: join(root, 'logs'),
    pidFile: join(root, 'moss.pid'),
    runtimeVersion: 'test',
    pid: 1,
    packageRoot: join(root, 'package'),
  };
}

describe('workspace-registry', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'moss-workspace-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function writeWorkspace(
    id: string,
    installed: boolean,
    extra: { defaultInstalled?: boolean; unrestricted?: boolean; tombstone?: boolean } = {},
  ): string {
    const dir = join(root, 'agent', 'workspace', id);
    mkdirSync(join(dir, 'documents'), { recursive: true });
    writeFileSync(
      join(dir, 'workspace.json'),
      JSON.stringify({
        name: '测试工作台',
        description: '用于测试',
        iconEmoji: '🧪',
        version: '1.0.0',
        order: 3,
        ...(extra.defaultInstalled ? { defaultInstalled: true } : {}),
        ...(extra.unrestricted ? { unrestricted: true } : {}),
      }),
    );
    writeFileSync(
      join(dir, 'skills.json'),
      JSON.stringify({
        skills: [
          {
            source: 'market',
            canonicalName: '@tester/demo-skill',
            installName: 'demo-skill',
            title: '演示技能',
          },
          {
            source: 'local',
            name: 'local-skill',
            title: '本地技能',
            dir: 'skills/local-skill',
          },
        ],
      }),
    );
    writeFileSync(
      join(dir, 'mcps.json'),
      JSON.stringify({
        mcps: [
          {
            source: 'market',
            marketSource: 'mcpmarket',
            id: 'abc123',
            name: 'demo-mcp',
            title: '演示 MCP',
            prefer: 'remote',
            requiredEnv: ['API_KEY'],
          },
          {
            source: 'local',
            name: 'local-mcp',
            title: '本地 MCP',
            file: 'mcps/local.json',
            envFields: [{ name: 'TOKEN', required: true, secret: true }],
          },
        ],
      }),
    );
    writeFileSync(join(dir, 'prompt.md'), '# 测试提示词\n');
    writeFileSync(join(dir, 'documents', 'README.md'), '# 文档\n');
    if (installed) {
      writeFileSync(
        join(dir, '.install.json'),
        JSON.stringify({
          version: 1,
          installedAt: '2026-01-01T00:00:00.000Z',
          skills: ['demo-skill', 'local-skill'],
          mcps: ['demo-mcp', 'local-mcp'],
        }),
      );
    }
    if (extra.tombstone) {
      writeFileSync(
        join(dir, '.uninstalled.json'),
        JSON.stringify({ uninstalledAt: '2026-01-02T00:00:00.000Z' }),
      );
    }
    return dir;
  }

  it('解析元信息、技能/MCP 清单与安装状态', () => {
    writeWorkspace('demo-workspace', true);
    const registry = createWorkspaceRegistry(makeEnv(root), logger);
    const list = registry.list();
    expect(list).toHaveLength(1);
    const entry = list[0];
    expect(entry.id).toBe('demo-workspace');
    expect(entry.name).toBe('测试工作台');
    expect(entry.iconEmoji).toBe('🧪');
    expect(entry.order).toBe(3);
    expect(entry.installed).toBe(true);
    expect(entry.installedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(entry.skills.map((skill) => skill.name)).toEqual(['demo-skill', 'local-skill']);
    expect(entry.mcps.map((mcp) => mcp.name)).toEqual(['demo-mcp', 'local-mcp']);
    expect(registry.skillNames('demo-workspace')).toEqual(['demo-skill', 'local-skill']);
    expect(registry.mcpNames('demo-workspace')).toEqual(['demo-mcp', 'local-mcp']);
    expect(registry.prompt('demo-workspace')).toContain('测试提示词');
    expect(registry.docsRoot('demo-workspace')).toContain(join('documents'));
  });

  it('未安装时 installed=false，markInstalled 写入状态文件', () => {
    const dir = writeWorkspace('fresh-workspace', false);
    const registry = createWorkspaceRegistry(makeEnv(root), logger);
    expect(registry.get('fresh-workspace')?.installed).toBe(false);
    registry.markInstalled('fresh-workspace', {
      version: 1,
      installedAt: '2026-02-02T00:00:00.000Z',
      skills: ['demo-skill'],
      mcps: ['demo-mcp'],
    });
    expect(registry.get('fresh-workspace')?.installed).toBe(true);
    const state = JSON.parse(readFileSync(join(dir, '.install.json'), 'utf8')) as {
      installedAt: string;
    };
    expect(state.installedAt).toBe('2026-02-02T00:00:00.000Z');
  });

  it('defaultInstalled 默认安装，卸载墓碑后为未安装，重装清除墓碑', () => {
    const dir = writeWorkspace('general', false, { defaultInstalled: true, unrestricted: true });
    const registry = createWorkspaceRegistry(makeEnv(root), logger);
    const entry = registry.get('general');
    expect(entry?.installed).toBe(true);
    expect(entry?.defaultInstalled).toBe(true);
    expect(entry?.unrestricted).toBe(true);

    registry.markUninstalled('general');
    expect(registry.get('general')?.installed).toBe(false);
    expect(existsSync(join(dir, '.install.json'))).toBe(false);
    expect(existsSync(join(dir, '.uninstalled.json'))).toBe(true);

    registry.markInstalled('general', {
      version: 1,
      installedAt: '2026-03-03T00:00:00.000Z',
      skills: [],
      mcps: [],
    });
    expect(registry.get('general')?.installed).toBe(true);
    expect(existsSync(join(dir, '.uninstalled.json'))).toBe(false);

    const tombstonedDir = writeWorkspace('general-off', false, {
      defaultInstalled: true,
      tombstone: true,
    });
    const registry2 = createWorkspaceRegistry(makeEnv(root), logger);
    expect(registry2.get('general-off')?.installed).toBe(false);
    expect(existsSync(join(tombstonedDir, '.uninstalled.json'))).toBe(true);
  });

  it('拒绝路径穿越与非法 id，跳过损坏目录', () => {
    writeWorkspace('valid-workspace', false);
    mkdirSync(join(root, 'agent', 'workspace', 'broken-workspace'), { recursive: true });
    writeFileSync(join(root, 'agent', 'workspace', 'broken-workspace', 'workspace.json'), '{');
    const registry = createWorkspaceRegistry(makeEnv(root), logger);
    expect(registry.list().map((entry) => entry.id)).toEqual(['valid-workspace']);
    expect(registry.get('../valid-workspace')).toBeNull();
    expect(registry.get('valid-workspace/../x')).toBeNull();
    expect(registry.prompt('../../etc/passwd')).toBeNull();
    expect(registry.docsRoot('../../etc')).toBeNull();
  });

  it('rescanAsync 感知外部新增工作台与图标版本变化', async () => {
    const dirA = writeWorkspace('ws-a', false);
    const registry = createWorkspaceRegistry(makeEnv(root), logger);
    await registry.rescanAsync();
    expect(registry.list().map((entry) => entry.id)).toEqual(['ws-a']);
    expect(registry.get('ws-a')?.iconVersion).toBe(0);

    writeFileSync(join(dirA, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeWorkspace('ws-b', true);
    await registry.rescanAsync();
    const ids = registry.list().map((entry) => entry.id);
    expect(ids.sort()).toEqual(['ws-a', 'ws-b']);
    expect(registry.get('ws-a')?.iconVersion).toBeGreaterThan(0);
    expect(registry.get('ws-b')?.installed).toBe(true);
  });
});
