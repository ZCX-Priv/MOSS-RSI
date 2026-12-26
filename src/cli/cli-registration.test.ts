// src/cli/cli-registration.test.ts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
  registerShellCommands,
  type WindowsAutoRunOps,
  type WindowsRegistryOps,
} from './cli-registration';

function withTempDir(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'moss-cli-reg-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('cli-registration Windows', () => {
  test('生成 shim、PowerShell 标记块与 cmd AutoRun，并幂等更新', () => {
    withTempDir((dir) => {
      const mossJsPath = join(dir, 'moss.js');
      const bunPath = join(dir, 'bun.exe');
      writeFileSync(mossJsPath, '// moss', 'utf8');
      writeFileSync(bunPath, '', 'utf8');

      let userPath = 'C:\\existing';
      let autoRun: { value: string; type: 'REG_SZ' | 'REG_EXPAND_SZ' } | null = {
        value: 'echo keep',
        type: 'REG_SZ',
      };
      let autoRunWrites = 0;
      const registry: WindowsRegistryOps = {
        readUserPath: () => userPath,
        writeUserPath: (value) => {
          userPath = value;
          return true;
        },
        notifyEnvironment: () => {},
      };
      const autoRunOps: WindowsAutoRunOps = {
        read: () => autoRun,
        write: (value, type) => {
          autoRunWrites += 1;
          autoRun = { value, type };
          return true;
        },
      };
      const options = {
        platform: 'win32' as NodeJS.Platform,
        homeDir: join(dir, 'home'),
        localAppDataDir: join(dir, 'localappdata'),
        env: {},
        mossJsPath,
        bunPath,
        electronExe: join(dir, 'MOSS.exe'),
        appRoot: join(dir, 'app'),
        registry,
        autoRun: autoRunOps,
      };

      const first = registerShellCommands(options);
      expect(first.ok).toBe(true);
      expect(first.pathUpdated).toBe(true);
      expect(first.shimPath).not.toBeNull();
      const shimDir = join(dir, 'localappdata', 'MOSS', 'bin');
      expect(existsSync(join(shimDir, 'moss.cmd'))).toBe(true);
      expect(existsSync(join(shimDir, 'moss-aliases.cmd'))).toBe(true);

      const aliases = readFileSync(join(shimDir, 'moss-aliases.cmd'), 'utf8');
      expect(aliases).toContain('doskey moss:tui="%~dp0moss.cmd" moss:tui $*');
      expect(aliases).toContain('doskey moss:gui="%~dp0moss.cmd" moss:gui $*');
      expect(aliases).toContain('doskey moss:webui="%~dp0moss.cmd" moss:webui $*');

      for (const profile of [
        join(dir, 'home', 'Documents', 'WindowsPowerShell', 'profile.ps1'),
        join(dir, 'home', 'Documents', 'PowerShell', 'profile.ps1'),
      ]) {
        expect(existsSync(profile)).toBe(true);
        const content = readFileSync(profile, 'utf8');
        expect(content).toContain('# >>> MOSS CLI aliases >>>');
        expect(content).toContain('function moss:tui');
        expect(content).toContain("'moss:webui' @args");
      }

      expect(autoRunWrites).toBe(1);
      expect(autoRun?.value.startsWith('echo keep & ')).toBe(true);
      expect(autoRun?.value).toContain('moss-aliases.cmd');
      expect(userPath).toContain(shimDir);

      const second = registerShellCommands(options);
      expect(second.ok).toBe(true);
      expect(second.pathUpdated).toBe(false);
      expect(autoRunWrites).toBe(1);
      const profile = readFileSync(
        join(dir, 'home', 'Documents', 'WindowsPowerShell', 'profile.ps1'),
        'utf8',
      );
      expect(profile.split('# >>> MOSS CLI aliases >>>').length - 1).toBe(1);
    });
  });

  test('保留已有 PowerShell profile 内容并替换旧标记块', () => {
    withTempDir((dir) => {
      const mossJsPath = join(dir, 'moss.js');
      writeFileSync(mossJsPath, '// moss', 'utf8');
      const profilePath = join(dir, 'home', 'Documents', 'WindowsPowerShell', 'profile.ps1');
      mkdirSync(join(dir, 'home', 'Documents', 'WindowsPowerShell'), { recursive: true });
      writeFileSync(profilePath, 'Set-Alias ll Get-ChildItem\n', 'utf8');

      registerShellCommands({
        platform: 'win32',
        homeDir: join(dir, 'home'),
        localAppDataDir: join(dir, 'localappdata'),
        env: {},
        mossJsPath,
        bunPath: join(dir, 'bun.exe'),
        appRoot: join(dir, 'app'),
        registry: {
          readUserPath: () => join(dir, 'localappdata', 'MOSS', 'bin'),
          writeUserPath: () => true,
          notifyEnvironment: () => {},
        },
        autoRun: { read: () => null, write: () => true },
      });
      const content = readFileSync(profilePath, 'utf8');
      expect(content).toContain('Set-Alias ll Get-ChildItem');
      expect(content).toContain('# >>> MOSS CLI aliases >>>');
    });
  });
});

describe('cli-registration POSIX', () => {
  test('生成 moss 与三个冒号可执行 shim', () => {
    withTempDir((dir) => {
      const mossJsPath = join(dir, 'moss.js');
      writeFileSync(mossJsPath, '// moss', 'utf8');
      const shimDir = join(dir, 'bin');
      const result = registerShellCommands({
        platform: 'linux',
        homeDir: join(dir, 'home'),
        env: { PATH: shimDir },
        shimDir,
        mossJsPath,
        bunPath: '/usr/bin/bun',
        electronExe: '/opt/moss/MOSS',
        appRoot: '/opt/moss/app',
      });
      expect(result.ok).toBe(true);
      expect(result.shimPath).toBe(join(shimDir, 'moss'));
      for (const token of ['moss', 'moss:tui', 'moss:gui', 'moss:webui']) {
        const filePath = join(shimDir, token);
        expect(existsSync(filePath)).toBe(true);
        const content = readFileSync(filePath, 'utf8');
        if (token === 'moss') {
          expect(content).toContain('/usr/bin/bun');
          expect(content).toContain(mossJsPath);
        } else {
          expect(content).toContain(`'${token}'`);
          expect(content).toContain(join(shimDir, 'moss'));
        }
      }
    });
  });
});
