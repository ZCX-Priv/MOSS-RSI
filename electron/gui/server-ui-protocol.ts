// electron/gui/server-ui-protocol.ts
// ServerUI 本地自定义协议：Electron 直接从 <backendRoot>/dist/server-ui 读取构建产物，
// 不依赖后端 HTTP 即可打开面板，保证后端停止时 ServerUI 窗口仍可显示并重新启动服务。

import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

import { protocol } from 'electron';

import {
  resolveServerUiFilePath,
  SERVER_UI_ENTRY_URL,
  SERVER_UI_HOST,
  SERVER_UI_SCHEME,
} from './server-ui-path';

export { resolveServerUiFilePath, SERVER_UI_ENTRY_URL, SERVER_UI_HOST, SERVER_UI_SCHEME };

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

let schemeRegistered = false;

/** 必须在 app.whenReady() 之前调用：把 moss-server-ui 注册为安全标准协议，支持 ES Module 与 fetch。 */
export function registerServerUiScheme(): void {
  if (schemeRegistered) return;
  schemeRegistered = true;
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SERVER_UI_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

/** 在 app.whenReady() 之后调用：注册协议处理器，从 rootDir 提供 ServerUI 静态资源。 */
export function registerServerUiProtocol(rootDir: string): void {
  protocol.handle(SERVER_UI_SCHEME, async (request) => {
    const filePath = resolveServerUiFilePath(rootDir, request.url);
    if (!filePath) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    try {
      const body = await readFile(filePath);
      const ext = extname(filePath).toLowerCase();
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          'Content-Type': MIME[ext] ?? 'application/octet-stream',
          'Cache-Control': 'no-cache',
        },
      });
    } catch {
      return new Response('Not Found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  });
}
