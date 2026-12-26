// scripts/install-ui.mjs
// 目的：让根目录的一条 `npm install` 就装齐「后端（根） + UI/WebUI + UI/TUI + UI/ServerUI」四棵依赖树。
//
// 做法：由根 package.json 的 postinstall 调用本脚本，依次在 UI/WebUI、UI/TUI、UI/ServerUI 内执行 npm install。
// 为什么不用 npm workspaces：根与 WebUI 存在版本冲突的重复依赖
//   （vite 5/8、react 18/19、@vitejs/plugin-react 4/6、typescript 5/6、react 19.3/19.2），
//   workspaces 会把这些包重新提升/嵌套，可能破坏当前可用的前端构建；
//   且 scripts/dev.mjs / scripts/build.mjs / UI/TUI/scripts/build.mjs 都按「独立依赖树」定位各自
//   的 node_modules，改为 workspaces 需连带改造这些脚本。
//
// 跳过条件（防止在「本包作为依赖被安装」或显式跳过时误触发）：
//   1) 对应目录的 package.json 不存在（发布包 files 白名单不含 UI/ 与 scripts/）
//   2) 环境变量 MOSS_SKIP_UI_INSTALL=1（兼容旧变量 MOSS_SKIP_WEBUI_INSTALL=1）
//
// 注：WebUI / TUI 内都没有 postinstall，不存在递归调用。

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const isWin = process.platform === 'win32';

/** 待安装的 UI 依赖树（按顺序）。 */
const TARGETS = [
  { name: 'WebUI', dir: join(ROOT, 'UI', 'WebUI') },
  { name: 'TUI', dir: join(ROOT, 'UI', 'TUI') },
  { name: 'ServerUI', dir: join(ROOT, 'UI', 'ServerUI') },
];

function log(msg) {
  console.log(`[install-ui] ${msg}`);
}

if (process.env.MOSS_SKIP_UI_INSTALL === '1' || process.env.MOSS_SKIP_WEBUI_INSTALL === '1') {
  log('skipped (MOSS_SKIP_UI_INSTALL=1)');
  process.exit(0);
}

// 跨平台调用 npm（两个陷阱必须同时避开）：
//  1) Windows：npm 是 npm.cmd，经 CVE-2024-27980 修复后 Node 不允许无 shell 直接 spawn .cmd
//     → 必须 shell:true；同时用「单命令串」而非「参数数组」以规避 DEP0190 弃用警告。
//  2) POSIX（Linux / macOS / Termux）：shell:false 时 Node 会把整串命令（含空格）
//     当成「可执行文件名」而不拆分参数 → ENOENT、status=null。
const NPM_ARGS = ['install', '--no-audit', '--no-fund'];

function installOne(target) {
  if (!existsSync(resolve(target.dir, 'package.json'))) {
    log(`skipped ${target.name}: package.json not found (installed-as-dependency case)`);
    return true;
  }
  log(`installing ${target.name} dependencies (npm install in ${target.name}/)...`);
  const result = isWin
    ? spawnSync(`npm ${NPM_ARGS.join(' ')}`, { cwd: target.dir, stdio: 'inherit', shell: true })
    : spawnSync('npm', NPM_ARGS, { cwd: target.dir, stdio: 'inherit', shell: false });

  if (result.error || result.status !== 0) {
    // 完整原因上报：spawn 失败（error）/ 被信号杀死（signal）/ 普通非零码，三者形态不同
    const reason = result.error
      ? `${result.error.code ?? result.error.name}: ${result.error.message}`
      : result.signal
        ? `killed by signal ${result.signal}`
        : `exit ${result.status}`;
    console.error(`[install-ui] ERROR: npm install failed in ${target.name}/ (${reason})`);
    if (result.error?.code === 'ENOENT') {
      console.error(
        '[install-ui] npm not found on PATH. Termux: `pkg install nodejs`; then retry.',
      );
    }
    return false;
  }
  log(`${target.name} dependencies installed.`);
  return true;
}

for (const target of TARGETS) {
  if (!installOne(target)) process.exit(1);
}
