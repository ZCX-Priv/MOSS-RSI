// scripts/build-electron.mjs
// esbuild 打包 Electron 入口分发器、应用主进程、安装/卸载界面主进程与预加载脚本，并生成图标资源。
// 产物：
//   electron-dist/main.cjs               入口分发器（--moss-installer-ui / --moss-uninstaller-ui 走界面主进程）
//   electron-dist/app-main.cjs           MOSS 应用主进程（原 electron/main.ts）
//   electron-dist/installer-ui-main.cjs  安装/卸载界面主进程
//   electron-dist/installer-ui-preload.cjs
//   electron-dist/preload.cjs            GUI 预加载
//   electron-dist/server-ui-preload.cjs  ServerUI 预加载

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
      outfile: path.join(OUT_DIR, 'app-main.cjs'),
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
      entryPoints: [path.join(ROOT, 'electron', 'installer-ui', 'main.ts')],
      outfile: path.join(OUT_DIR, 'installer-ui-main.cjs'),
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
      entryPoints: [path.join(ROOT, 'electron', 'installer-ui', 'preload.ts')],
      outfile: path.join(OUT_DIR, 'installer-ui-preload.cjs'),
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

  // 入口分发器（纯 CJS，原样复制）
  await copyFile(path.join(ROOT, 'electron', 'entry.cjs'), path.join(OUT_DIR, 'main.cjs'));

  // Windows 下将主窗口 HICON 复制到 Electron 内部 DevTools 窗口的辅助脚本
  await copyFile(
    path.join(ROOT, 'electron', 'gui', 'win32-devtools-icon.ps1'),
    path.join(OUT_DIR, 'win32-devtools-icon.ps1'),
  );

  const required = [
    'main.cjs',
    'app-main.cjs',
    'installer-ui-main.cjs',
    'installer-ui-preload.cjs',
    'preload.cjs',
    'server-ui-preload.cjs',
  ];
  for (const name of required) {
    const out = path.join(OUT_DIR, name);
    if (!(await pathExists(out))) {
      throw new Error(`Electron 产物缺失：${out}`);
    }
  }

  const cost = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(`[electron] built entry + app-main + installer-ui + preloads in ${cost}s`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[electron] build failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

export { main as buildElectron };
