// electron/gui/server-ui-path.test.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { resolveServerUiFilePath } from './server-ui-path';

function createFixture(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'moss-server-ui-path-'));
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<!doctype html>', 'utf8');
  writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1)', 'utf8');
  writeFileSync(join(root, 'assets', 'app.css'), 'body{}', 'utf8');
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe('resolveServerUiFilePath', () => {
  test('映射入口与静态资源并忽略查询串', () => {
    const fixture = createFixture();
    try {
      const root = resolve(fixture.root);
      expect(
        resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/server-ui/index.html'),
      ).toBe(join(root, 'index.html'));
      expect(resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/server-ui/')).toBe(
        join(root, 'index.html'),
      );
      expect(
        resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/server-ui/assets/app.js?v=123'),
      ).toBe(join(root, 'assets', 'app.js'));
      expect(
        resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/server-ui/assets/app.css'),
      ).toBe(join(root, 'assets', 'app.css'));
    } finally {
      fixture.cleanup();
    }
  });

  test('无扩展名路径回退 index.html，缺失静态资源返回 null', () => {
    const fixture = createFixture();
    try {
      expect(resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/server-ui/settings')).toBe(
        join(resolve(fixture.root), 'index.html'),
      );
      expect(
        resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/server-ui/assets/missing.js'),
      ).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });

  test('拒绝非法协议、非法 host、越界路径与目录穿越', () => {
    const fixture = createFixture();
    try {
      expect(resolveServerUiFilePath(fixture.root, 'https://app/server-ui/index.html')).toBeNull();
      expect(
        resolveServerUiFilePath(fixture.root, 'moss-server-ui://other/server-ui/index.html'),
      ).toBeNull();
      expect(
        resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/other/index.html'),
      ).toBeNull();
      expect(
        resolveServerUiFilePath(fixture.root, 'moss-server-ui://app/server-ui/../../secret.txt'),
      ).toBeNull();
      expect(
        resolveServerUiFilePath(
          fixture.root,
          'moss-server-ui://app/server-ui/assets/%2e%2e/%2e%2e/secret.txt',
        ),
      ).toBeNull();
      expect(resolveServerUiFilePath(fixture.root, 'not a url')).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });
});
