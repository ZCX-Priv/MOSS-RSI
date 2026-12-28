// scripts/build-gui-icons.mjs
// 从 UI/WebUI/public/MOSS.png 生成 Electron 应用图标与托盘图标。

import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function generateGuiIcons() {
  const src = path.join(ROOT, 'UI', 'WebUI', 'public', 'MOSS.png');
  try {
    await access(src);
  } catch {
    throw new Error(`缺少图标源文件：${src}`);
  }

  const electronAssets = path.join(ROOT, 'electron', 'assets');
  const buildDir = path.join(ROOT, 'build');
  await Promise.all([
    mkdir(electronAssets, { recursive: true }),
    mkdir(buildDir, { recursive: true }),
  ]);

  const tasks = [
    { out: path.join(buildDir, 'icon.png'), size: 1024, grayscale: false },
    { out: path.join(electronAssets, 'icon.png'), size: 256, grayscale: false },
    { out: path.join(electronAssets, 'tray-32.png'), size: 32, grayscale: false },
    { out: path.join(electronAssets, 'trayTemplate.png'), size: 16, grayscale: true },
    { out: path.join(electronAssets, 'trayTemplate@2x.png'), size: 32, grayscale: true },
  ];

  await Promise.all(
    tasks.map(async (task) => {
      let pipeline = sharp(src).resize(task.size, task.size, { fit: 'contain' });
      if (task.grayscale) pipeline = pipeline.grayscale();
      await pipeline.png().toFile(task.out);
    }),
  );

  return { electronAssets, buildIcon: path.join(buildDir, 'icon.png') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  generateGuiIcons()
    .then((result) => {
      console.log(`[icons] electron assets: ${result.electronAssets}`);
      console.log(`[icons] app icon: ${result.buildIcon}`);
    })
    .catch((err) => {
      console.error('[icons] failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
