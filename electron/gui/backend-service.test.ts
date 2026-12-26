// electron/gui/backend-service.test.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { BackendManager } from './backend';
import type { GuiPaths } from './paths';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function writeFakeBackend(dir: string, port: number, pidFile: string): string {
  const scriptPath = join(dir, 'fake-backend.mjs');
  const script = `
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

const port = ${port};
const pidFile = ${JSON.stringify(pidFile)};
const server = createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, '127.0.0.1', () => {
  const execPath = process.execPath;
  const imageName = execPath.split(/[\\\\/]/).pop() || '';
  writeFileSync(
    pidFile,
    JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString(), imageName, execPath }),
    'utf8',
  );
});
const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 200);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
`;
  writeFileSync(scriptPath, script, 'utf8');
  return scriptPath;
}

function makePaths(dir: string, mainEntry: string, pidFile: string): GuiPaths {
  return {
    dataDir: dir,
    guiDir: join(dir, 'gui'),
    profileDir: join(dir, 'gui', 'profile'),
    backendRoot: dir,
    mainEntry,
    mossJsPath: join(dir, 'moss.js'),
    bunPath: process.execPath,
    pidFile,
    guiStateFile: join(dir, 'gui.json'),
    windowStateFile: join(dir, 'gui', 'window-state.json'),
    logFile: join(dir, 'logs', 'gui.log'),
    logsDir: join(dir, 'logs'),
    assetDir: join(dir, 'assets'),
    isPackaged: false,
    appRoot: dir,
    devRoot: dir,
    version: '0.0.0-test',
  };
}

describe('BackendManager 服务生命周期', () => {
  test('start → stopService → start → restartService 状态转换与自有进程启停', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-backend-service-'));
    const port = await getFreePort();
    const pidFile = join(dir, 'moss.pid');
    const mainEntry = writeFakeBackend(dir, port, pidFile);
    const manager = new BackendManager(makePaths(dir, mainEntry, pidFile), () => port);
    try {
      expect(await manager.start()).toBe(true);
      expect(manager.isReady()).toBe(true);
      expect(manager.isOwned()).toBe(true);
      const firstPid = manager.getStatus().pid;
      expect(firstPid).toBeGreaterThan(0);

      const stopped = await manager.stopService();
      expect(stopped.ok).toBe(true);
      expect(manager.isReady()).toBe(false);
      expect(manager.isOwned()).toBe(false);

      expect(await manager.start()).toBe(true);
      expect(manager.isReady()).toBe(true);
      expect(manager.isOwned()).toBe(true);
      const secondPid = manager.getStatus().pid;
      expect(secondPid).toBeGreaterThan(0);

      expect(await manager.restartService()).toBe(true);
      expect(manager.isReady()).toBe(true);
      expect(manager.isOwned()).toBe(true);
      const thirdPid = manager.getStatus().pid;
      expect(thirdPid).toBeGreaterThan(0);
      expect(thirdPid).not.toBe(secondPid);
    } finally {
      await manager.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
