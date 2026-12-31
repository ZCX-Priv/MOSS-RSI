// scripts/lib/build-cache.mjs
// 构建增量缓存：以输入文件 stat（relpath:size:mtimeMs）生成目标指纹，未变化的目标跳过。
// 缓存仅存于 .cache/build/manifest.json（中间产物，不影响安装包体积/压缩级别）。
// 支持 --clean 强制全量；目标输出存在性也纳入命中条件，避免缓存指向已删除产物。

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

const DEFAULT_EXCLUDE = new Set([
  'node_modules',
  'dist',
  'release',
  'build',
  '.cache',
  '.git',
  'electron-dist',
]);

async function collectFiles(absPath, out, excludeNames) {
  let info;
  try {
    info = await stat(absPath);
  } catch {
    return;
  }
  if (info.isFile()) {
    out.push(absPath);
    return;
  }
  if (!info.isDirectory()) return;
  let entries;
  try {
    entries = await readdir(absPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (excludeNames.has(entry.name)) continue;
    const full = join(absPath, entry.name);
    if (entry.isDirectory()) await collectFiles(full, out, excludeNames);
    else if (entry.isFile()) out.push(full);
  }
}

/**
 * 计算一组输入路径的指纹。
 * @param {string} root 仓库根
 * @param {string[]} paths 相对 root 的输入文件/目录
 * @param {{ exclude?: string[] }} [opts]
 */
export async function fingerprintPaths(root, paths, opts = {}) {
  const baseExclude = opts.useDefaultExclude === false ? [] : [...DEFAULT_EXCLUDE];
  const exclude = new Set([...baseExclude, ...(opts.exclude ?? [])]);
  const files = [];
  for (const rel of paths) {
    await collectFiles(resolve(root, rel), files, exclude);
  }
  const unique = [...new Set(files)].sort();
  const hash = createHash('sha1');
  for (const file of unique) {
    let st;
    try {
      st = await stat(file);
    } catch {
      continue;
    }
    hash.update(relative(root, file).replace(/\\/g, '/'));
    hash.update(':');
    hash.update(String(st.size));
    hash.update(':');
    hash.update(String(Math.round(st.mtimeMs)));
    hash.update('\n');
  }
  return hash.digest('hex');
}

export async function loadBuildManifest(root) {
  const file = resolve(root, '.cache', 'build', 'manifest.json');
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.targets &&
      typeof parsed.targets === 'object'
    ) {
      return parsed;
    }
  } catch {
    // 首次构建/损坏：空 manifest
  }
  return { version: 1, targets: {} };
}

export async function saveBuildManifest(root, manifest) {
  const file = resolve(root, '.cache', 'build', 'manifest.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(manifest, null, 2), 'utf8');
}

export async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/** 目标是否可跳过：指纹一致且所有必需输出存在 */
export async function isTargetFresh(manifest, name, hash, requiredOutputs = []) {
  const entry = manifest.targets?.[name];
  if (!entry || entry.hash !== hash) return false;
  for (const output of requiredOutputs) {
    if (!(await pathExists(output))) return false;
  }
  return true;
}

export function recordTarget(manifest, name, hash, extra = {}) {
  manifest.targets = manifest.targets ?? {};
  manifest.targets[name] = { hash, at: new Date().toISOString(), ...extra };
}
