// electron/gui/tui-terminal.test.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { buildTuiTerminalPlan } from './tui-terminal';

function decodeEncodedCommand(args: string[]): string {
  const index = args.indexOf('-EncodedCommand');
  if (index < 0) return '';
  const encoded = args[index + 1] ?? '';
  return Buffer.from(encoded, 'base64').toString('utf16le');
}

describe('tui-terminal 启动计划', () => {
  test('Windows 优先使用 Windows Terminal 并携带 tui 子命令', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-tui-terminal-'));
    try {
      writeFileSync(join(dir, 'wt.exe'), '', 'utf8');
      const plan = buildTuiTerminalPlan({
        platform: 'win32',
        env: { PATH: dir },
        bunPath: join(dir, 'bun.exe'),
        mossJsPath: join(dir, 'moss.js'),
      });
      expect(plan?.cmd).toBe(join(dir, 'wt.exe'));
      expect(plan?.args).toContain('new-tab');
      expect(plan?.args).not.toContain('-NoExit');
      const script = decodeEncodedCommand(plan?.args ?? []);
      expect(script).toContain("'tui'");
      expect(script).toContain('$LASTEXITCODE');
      expect(script).toContain('Read-Host');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Windows 无 wt 时回退 cmd start + PowerShell', () => {
    const plan = buildTuiTerminalPlan({
      platform: 'win32',
      env: { PATH: '' },
      bunPath: 'C:\\bun\\bun.exe',
      mossJsPath: 'C:\\moss\\bin\\moss.js',
    });
    expect(plan?.cmd).toBe('cmd.exe');
    expect(plan?.args.slice(0, 3)).toEqual(['/c', 'start', '']);
    expect(plan?.args).not.toContain('-NoExit');
    const script = decodeEncodedCommand(plan?.args ?? []);
    expect(script).toContain("'tui'");
    expect(script).toContain('$LASTEXITCODE');
    expect(script).toContain('Read-Host');
  });

  test('Linux 选择可用终端并以 bun 执行 moss.js tui', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-tui-terminal-'));
    try {
      writeFileSync(join(dir, 'xterm'), '', 'utf8');
      const plan = buildTuiTerminalPlan({
        platform: 'linux',
        env: { PATH: dir },
        bunPath: '/usr/bin/bun',
        mossJsPath: '/opt/moss/bin/moss.js',
      });
      expect(plan?.cmd).toBe(join(dir, 'xterm'));
      expect(plan?.args).toEqual([
        '-T',
        'MOSS',
        '-e',
        '/usr/bin/bun',
        '/opt/moss/bin/moss.js',
        'tui',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('缺少 Bun 或终端时返回 null', () => {
    expect(
      buildTuiTerminalPlan({
        platform: 'linux',
        env: { PATH: '' },
        bunPath: null,
        mossJsPath: '/x/moss.js',
      }),
    ).toBeNull();
  });
});
