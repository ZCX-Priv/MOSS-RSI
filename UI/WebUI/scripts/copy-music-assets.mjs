// UI/WebUI/scripts/copy-music-assets.mjs
// 把 npm 包内的 GeneralUser GS 音色与 SpessaSynth AudioWorklet 复制到 public/。
// 这些是不可打包的二进制/静态资源，必须在 dev / build 前就位。
//
// 两种触发方式：
//   1. CLI：node scripts/copy-music-assets.mjs（predev / prebuild / 手动）
//   2. vite.config.ts 的 mossMusicAssets 插件（buildStart / configureServer），
//      用于根目录 scripts/dev.mjs 与 scripts/build.mjs 直接调用 Vite、绕过 npm pre 钩子的场景。

import { copyFileSync, cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 复制目录并在源缺失时给出明确错误 */
function copyDir(source, target, label) {
  if (!existsSync(source)) {
    console.error(`[music-assets] 缺少 ${label}: ${source}`);
    console.error('[music-assets] 请先在 webui 目录执行 npm install');
    process.exit(1);
  }
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true, force: true });
}

/** 复制单文件并在源缺失时给出明确错误 */
function copyFile(source, target, label) {
  if (!existsSync(source)) {
    console.error(`[music-assets] 缺少 ${label}: ${source}`);
    console.error('[music-assets] 请先在 webui 目录执行 npm install');
    process.exit(1);
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}

/**
 * 把音乐资源复制到 public/。
 * @param {string} webuiRoot webui 目录绝对路径
 */
export function copyMusicAssets(webuiRoot) {
  if (!webuiRoot) throw new Error('[music-assets] webuiRoot is required');

  const generalUserSource = join(
    webuiRoot,
    'node_modules',
    '@dsebastien',
    'music-notation-sounds',
    'generaluser',
  );
  copyDir(
    generalUserSource,
    join(webuiRoot, 'public', 'soundfonts', 'generaluser'),
    'GeneralUser GS 音色',
  );

  const spessaRoot = join(webuiRoot, 'node_modules', 'spessasynth_lib');
  copyFile(
    join(spessaRoot, 'dist', 'spessasynth_processor.min.js'),
    join(webuiRoot, 'public', 'spessasynth', 'spessasynth_processor.min.js'),
    'SpessaSynth AudioWorklet',
  );
  copyFile(
    join(spessaRoot, 'LICENSE'),
    join(webuiRoot, 'public', 'spessasynth', 'LICENSE'),
    'SpessaSynth 许可证',
  );

  console.log('[music-assets] GeneralUser GS 与 SpessaSynth Worklet 已就位');
}

// CLI 直接运行时自动复制
const scriptPath = fileURLToPath(import.meta.url);
const entryPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (entryPath === resolve(scriptPath)) {
  copyMusicAssets(resolve(dirname(scriptPath), '..'));
}
