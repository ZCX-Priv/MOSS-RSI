// scripts/transparent-workspace-icons.mjs
// 工作台图标去黑底：把 agent/workspace/*/icon.png 的深色摄影棚背景转为透明。
// 算法：从图像边缘对「低亮度、低饱和、接近背景参考色」的像素做 flood fill（只删除与边缘连通的背景，
// 保留主体内部深色区域），再对边界做 1px 羽化生成 alpha 通道。输出 512×512 透明 PNG 覆盖原图。
// 用法：node scripts/transparent-workspace-icons.mjs [--dry-run]

import { existsSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_DIR = join(ROOT, 'agent', 'workspace');
const DRY_RUN = process.argv.includes('--dry-run');

/** 默认背景判定阈值；单张图可用 PER_ICON 覆盖。 */
const DEFAULT_THRESHOLDS = {
  /** 背景最大亮度（0-255） */
  bgLumMax: 108,
  /** 背景最大饱和度（max-min，0-255） */
  bgSatMax: 30,
  /** 与边缘采样背景参考色的最大欧氏距离 */
  bgDistMax: 72,
  /** 采样背景中排除主体像素的亮度上限 */
  sampleLumMax: 95,
  /** 采样背景中排除主体像素的饱和度上限 */
  sampleSatMax: 36,
};

/** 个别图标的阈值微调：主体下方投影较重的图标放宽背景阈值。 */
const PER_ICON = {
  general: { bgLumMax: 135, bgDistMax: 95 },
  'programming-development': { bgLumMax: 130, bgDistMax: 90 },
  'new-media': { bgLumMax: 125, bgDistMax: 90 },
  'story-creation': { bgLumMax: 130, bgDistMax: 90 },
};

function isBackgroundCandidate(r, g, b, ref, t) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const sat = max - min;
  if (lum > t.bgLumMax || sat > t.bgSatMax) return false;
  const dr = r - ref.r;
  const dg = g - ref.g;
  const db = b - ref.b;
  return Math.sqrt(dr * dr + dg * dg + db * db) <= t.bgDistMax;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** 从四边采样背景参考色（排除高亮/高饱和主体像素）。 */
function sampleBackground(data, width, height, t) {
  const rs = [];
  const gs = [];
  const bs = [];
  const push = (x, y) => {
    const idx = (y * width + x) * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const sat = max - min;
    if (lum > t.sampleLumMax || sat > t.sampleSatMax) return;
    rs.push(r);
    gs.push(g);
    bs.push(b);
  };
  for (let x = 0; x < width; x += 1) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    push(0, y);
    push(width - 1, y);
  }
  if (rs.length === 0) return { r: 30, g: 30, b: 32 };
  return { r: median(rs), g: median(gs), b: median(bs) };
}

async function processIcon(file) {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const channels = info.channels;
  if (channels !== 4) throw new Error(`unexpected channels ${channels}`);
  const thresholds = {
    ...DEFAULT_THRESHOLDS,
    ...(PER_ICON[dirname(file).split(/[\\/]/).pop()] ?? {}),
  };
  const ref = sampleBackground(data, width, height, thresholds);

  const total = width * height;
  const bg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const enqueue = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const p = y * width + x;
    if (bg[p]) return;
    const idx = p * 4;
    if (!isBackgroundCandidate(data[idx], data[idx + 1], data[idx + 2], ref, thresholds)) return;
    bg[p] = 1;
    queue[tail++] = p;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }
  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p - x) / width;
    enqueue(x + 1, y);
    enqueue(x - 1, y);
    enqueue(x, y + 1);
    enqueue(x, y - 1);
  }

  // 生成 alpha：背景 0、前景 255，再对 3×3 邻域做一次平均羽化（仅边界过渡）
  const alpha = new Uint8Array(total);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          sum += bg[ny * width + nx] ? 0 : 255;
        }
      }
      alpha[y * width + x] = Math.round(sum / 9);
    }
  }

  let transparent = 0;
  let semi = 0;
  for (let p = 0; p < total; p += 1) {
    if (alpha[p] < 16) transparent += 1;
    else if (alpha[p] < 240) semi += 1;
  }
  const coverage = transparent / total;

  if (!DRY_RUN) {
    const out = Buffer.alloc(total * 4);
    for (let p = 0; p < total; p += 1) {
      out[p * 4] = data[p * 4];
      out[p * 4 + 1] = data[p * 4 + 1];
      out[p * 4 + 2] = data[p * 4 + 2];
      out[p * 4 + 3] = alpha[p];
    }
    const tmp = `${file}.tmp.png`;
    await sharp(out, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 9 })
      .toFile(tmp);
    try {
      renameSync(tmp, file);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        // 忽略临时文件清理失败
      }
      throw err;
    }
  }
  return { coverage, semi: semi / total, ref };
}

async function main() {
  if (!existsSync(WORKSPACE_DIR)) throw new Error(`workspace dir missing: ${WORKSPACE_DIR}`);
  const ids = readdirSync(WORKSPACE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  let failed = 0;
  for (const id of ids) {
    const file = join(WORKSPACE_DIR, id, 'icon.png');
    if (!existsSync(file)) {
      console.log(`[skip] ${id}: no icon.png`);
      continue;
    }
    try {
      const result = await processIcon(file);
      const pct = (result.coverage * 100).toFixed(1);
      const semiPct = (result.semi * 100).toFixed(1);
      const flag = result.coverage > 0.92 || result.coverage < 0.05 ? '  <-- CHECK' : '';
      if (result.coverage > 0.92 || result.coverage < 0.05) failed += 1;
      console.log(
        `${DRY_RUN ? '[dry]' : '[ok] '} ${id.padEnd(28)} bg=${pct.padStart(5)}% semi=${semiPct.padStart(4)}% ref=(${result.ref.r},${result.ref.g},${result.ref.b})${flag}`,
      );
    } catch (err) {
      failed += 1;
      console.error(`[fail] ${id}:`, err instanceof Error ? err.message : err);
    }
  }
  if (failed > 0) {
    console.error(`\n${failed} icon(s) need threshold adjustment (PER_ICON in script).`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
