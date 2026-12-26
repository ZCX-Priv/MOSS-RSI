// electron/gui/server-ui-path.ts
// ServerUI 自定义协议的纯路径解析（不依赖 Electron，可被单元测试直接导入）。

import { existsSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

export const SERVER_UI_SCHEME = 'moss-server-ui';
export const SERVER_UI_HOST = 'app';
/** 与 UI/ServerUI/vite.config.ts 的 base: '/server-ui/' 对齐 */
export const SERVER_UI_ENTRY_URL = `${SERVER_UI_SCHEME}://${SERVER_UI_HOST}/server-ui/index.html`;

/**
 * 把 moss-server-ui:// 请求 URL 映射到 ServerUI 构建目录内的真实文件路径。
 * 只允许访问 /server-ui/ 前缀下的资源；越界、非法 host 或缺失资源返回 null。
 */
export function resolveServerUiFilePath(rootDir: string, requestUrl: string): string | null {
  let pathname: string;
  try {
    const parsed = new URL(requestUrl);
    if (parsed.protocol !== `${SERVER_UI_SCHEME}:`) return null;
    if (parsed.hostname !== SERVER_UI_HOST) return null;
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  let subPath: string;
  if (
    pathname === '/' ||
    pathname === '' ||
    pathname === '/server-ui' ||
    pathname === '/server-ui/'
  ) {
    subPath = '/index.html';
  } else if (pathname.startsWith('/server-ui/')) {
    subPath = pathname.slice('/server-ui'.length);
  } else {
    return null;
  }

  const rootResolved = resolve(rootDir);
  const relative = subPath.replace(/^[/\\]+/, '');
  const fullPath = resolve(rootResolved, relative);
  // 防路径穿越：解析后的路径必须仍在构建目录内
  if (fullPath !== rootResolved && !fullPath.startsWith(rootResolved + sep)) {
    return null;
  }

  if (existsSync(fullPath) && statSync(fullPath).isFile()) {
    return fullPath;
  }

  // 无扩展名的页面路径回退 index.html；静态资源缺失则返回 null（404）
  const ext = extname(relative).toLowerCase();
  if (ext === '' || ext === '.html') {
    const indexFile = resolve(rootResolved, 'index.html');
    return existsSync(indexFile) ? indexFile : null;
  }
  return null;
}
