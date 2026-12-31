// UI/TUI/scripts/build.mjs
// 把 src/entry.tsx 打包为单文件 dist/tui/index.mjs（Node ESM）。
//
// 用法：
//   node UI/TUI/scripts/build.mjs           # 一次性构建
//   import { createBuildOptions, OUT_FILE } # 供 dev.mjs 的 watch 复用
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT_DIR = resolve(ROOT, '..', '..', 'dist', 'tui');
/** 打包产物绝对路径。 */
export const OUT_FILE = resolve(OUT_DIR, 'index.mjs');

/**
 * esbuild 配置（一次构建与 watch 共用，避免两份配置漂移）。
 * @returns {import('esbuild').BuildOptions}
 */
export function createBuildOptions() {
  return {
    entryPoints: [resolve(ROOT, 'src', 'entry.tsx')],
    outfile: OUT_FILE,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: false,
    // 单文件产物 7.9MB 未压缩时 Node 首帧解析开销明显；压缩后产物更小、启动更快
    minify: true,
    legalComments: 'none',
    // 图片解码（sharp）在 MOSS 首版不捆绑：运行时探测失败即降级。
    external: ['sharp'],
    banner: {
      js: [
        '#!/usr/bin/env node',
        // CJS 依赖（ws 等）在 ESM 产物里仍走 require：注入 createRequire 兜底。
        "import { createRequire as __mossCreateRequire } from 'node:module'",
        'const require = __mossCreateRequire(import.meta.url)',
      ].join('\n'),
    },
    logLevel: 'info',
    define: { 'process.env.NODE_ENV': '"production"' },
  };
}

/** 一次性构建。 */
export async function buildTui() {
  await mkdir(OUT_DIR, { recursive: true });
  await build(createBuildOptions());
  console.log(`[tui] built ${OUT_FILE}`);
}

// 仅直接运行时构建；被 dev.mjs import 时不自动执行。
const invokedDirectly =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  await buildTui();
}
