// scripts/build-electron.mjs
// esbuild 打包 Electron 主进程、GUI preload 与 ServerUI preload，并生成图标资源。
// ServerUI 前端产物由 UI/ServerUI（Vite）构建到 dist/server-ui，不在本脚本内处理。

import { access, copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { generateGuiIcons } from './build-gui-icons.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'electron-dist');

async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const startedAt = Date.now();
  await mkdir(OUT_DIR, { recursive: true });

  await generateGuiIcons();

  await Promise.all([
    build({
      entryPoints: [path.join(ROOT, 'electron', 'main.ts')],
      outfile: path.join(OUT_DIR, 'main.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron', 'bufferutil', 'utf-8-validate'],
      minify: true,
      sourcemap: false,
      legalComments: 'none',
      logLevel: 'warning',
    }),
    build({
      entryPoints: [path.join(ROOT, 'electron', 'preload.ts')],
      outfile: path.join(OUT_DIR, 'preload.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
      minify: true,
      sourcemap: false,
      legalComments: 'none',
      logLevel: 'warning',
    }),
    build({
      entryPoints: [path.join(ROOT, 'electron', 'gui', 'server-ui-preload.ts')],
      outfile: path.join(OUT_DIR, 'server-ui-preload.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron'],
      minify: true,
      sourcemap: false,
      legalComments: 'none',
      logLevel: 'warning',
    }),
  ]);

  // Windows 下将主窗口 HICON 复制到 Electron 内部 DevTools 窗口的辅助脚本
  await copyFile(
    path.join(ROOT, 'electron', 'gui', 'win32-devtools-icon.ps1'),
    path.join(OUT_DIR, 'win32-devtools-icon.ps1'),
  );

  for (const name of ['main.cjs', 'preload.cjs', 'server-ui-preload.cjs']) {
    const out = path.join(OUT_DIR, name);
    if (!(await pathExists(out))) {
      throw new Error(`Electron 产物缺失：${out}`);
    }
  }

  const cost = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(`[electron] built main.cjs + preload.cjs + server-ui-preload.cjs in ${cost}s`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[electron] build failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

export { main as buildElectron };
