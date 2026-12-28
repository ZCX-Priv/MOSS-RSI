// UI/WebUI/scripts/copy-music-assets.mjs
// 把 npm 包内的 GeneralUser GS 音色与 SpessaSynth AudioWorklet 复制到 public/。
// 全异步 + 增量：目标存在且大小一致、mtime 不旧于源时跳过，避免每次 dev/build 重复写 14MB。

import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

async function needsCopy(source, target) {
  try {
    const [srcInfo, dstInfo] = await Promise.all([stat(source), stat(target)]);
    return !(dstInfo.size === srcInfo.size && dstInfo.mtimeMs >= srcInfo.mtimeMs);
  } catch {
    return true;
  }
}

async function copyFileIncremental(source, target) {
  await mkdir(dirname(target), { recursive: true });
  if (await needsCopy(source, target)) {
    await copyFile(source, target);
    return { copied: 1, skipped: 0 };
  }
  return { copied: 0, skipped: 1 };
}

async function copyDirIncremental(source, target) {
  let entries;
  try {
    entries = await readdir(source, { withFileTypes: true });
  } catch {
    throw new Error(`[music-assets] 缺少源目录: ${source}`);
  }
  await mkdir(target, { recursive: true });
  let copied = 0;
  let skipped = 0;
  for (const entry of entries) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      const result = await copyDirIncremental(from, to);
      copied += result.copied;
      skipped += result.skipped;
    } else {
      const result = await copyFileIncremental(from, to);
      copied += result.copied;
      skipped += result.skipped;
    }
  }
  return { copied, skipped };
}

/**
 * 把音乐资源复制到 public/（异步增量）。
 * @param {string} webuiRoot webui 目录绝对路径
 */
export async function copyMusicAssets(webuiRoot) {
  if (!webuiRoot) throw new Error('[music-assets] webuiRoot is required');

  const generalUserSource = join(
    webuiRoot,
    'node_modules',
    '@dsebastien',
    'music-notation-sounds',
    'generaluser',
  );
  const spessaRoot = join(webuiRoot, 'node_modules', 'spessasynth_lib');

  const soundfont = await copyDirIncremental(
    generalUserSource,
    join(webuiRoot, 'public', 'soundfonts', 'generaluser'),
  );
  const workletA = await copyFileIncremental(
    join(spessaRoot, 'dist', 'spessasynth_processor.min.js'),
    join(webuiRoot, 'public', 'spessasynth', 'spessasynth_processor.min.js'),
  );
  const workletB = await copyFileIncremental(
    join(spessaRoot, 'LICENSE'),
    join(webuiRoot, 'public', 'spessasynth', 'LICENSE'),
  );
  const copied = soundfont.copied + workletA.copied + workletB.copied;
  const skipped = soundfont.skipped + workletA.skipped + workletB.skipped;
  console.log(`[music-assets] 已就位（复制 ${copied}，跳过 ${skipped}）`);
}

// CLI 直接运行时自动复制
const scriptPath = fileURLToPath(import.meta.url);
const entryPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (entryPath === resolve(scriptPath)) {
  await copyMusicAssets(resolve(dirname(scriptPath), '..'));
}
