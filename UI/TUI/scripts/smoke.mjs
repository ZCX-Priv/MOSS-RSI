// UI/TUI/scripts/smoke.mjs
// 构建自检：跑 --selftest（无头渲染一帧），退出码即结果。
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const entry = resolve(ROOT, '..', '..', 'dist', 'tui', 'index.mjs');
const result = spawnSync(process.execPath, [entry, '--selftest'], { stdio: 'inherit', cwd: ROOT });
process.exit(result.status ?? 1);
