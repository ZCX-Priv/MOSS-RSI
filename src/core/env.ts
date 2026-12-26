// src/core/env.ts
// 环境检测：平台、架构、路径解析。

import { existsSync, readFileSync } from 'node:fs';
import { arch, homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import type { Environment, Platform } from './types';

/**
 * 探测运行环境并返回标准 Environment 对象。
 * packageRoot 解析策略：
 *  1. 开发模式：从 cwd 向上查找 package.json
 *  2. 安装模式：从 __dirname（编译产物 dist/server.js）向上回退到包根
 */
export function detectEnvironment(): Environment {
  const nodePlatform = platform();
  // Android 检测：Termux/proot 下 process.platform 仍为 'linux'，需靠环境特征区分。
  // 依据（任一命中即判定）：Android 框架导出的 ANDROID_ROOT/ANDROID_DATA；Termux 的
  // TERMUX_VERSION；Termux 前缀（PREFIX 指向 com.termux）。避免误伤普通 Linux。
  const isAndroid =
    nodePlatform === 'linux' &&
    (!!process.env.ANDROID_ROOT ||
      !!process.env.ANDROID_DATA ||
      !!process.env.TERMUX_VERSION ||
      (process.env.PREFIX ?? '').includes('com.termux'));
  let p: Platform = 'other';
  if (nodePlatform === 'win32') p = 'win32';
  else if (nodePlatform === 'darwin') p = 'darwin';
  else if (isAndroid) p = 'android';
  else if (nodePlatform === 'linux') p = 'linux';

  const home = homedir();
  // MOSS_DATA_DIR：测试/基准隔离用的数据目录覆盖（绝不迁移用户真实数据）
  const overriddenDataDir = process.env.MOSS_DATA_DIR?.trim();
  const dataDir = overriddenDataDir ? resolve(overriddenDataDir) : join(home, '.moss');
  const configDir = join(dataDir, 'config');
  const logsDir = join(dataDir, 'logs');
  const pidFile = join(dataDir, 'moss.pid');

  const packageRoot = resolvePackageRoot();

  return {
    platform: p,
    arch: arch(),
    isWindows: p === 'win32',
    isMac: p === 'darwin',
    isLinux: p === 'linux',
    isAndroid: p === 'android',
    homeDir: home,
    dataDir,
    configDir,
    logsDir,
    pidFile,
    runtimeVersion: typeof Bun !== 'undefined' ? Bun.version : 'unknown',
    pid: process.pid,
    packageRoot,
  };
}

/**
 * 包根解析结果缓存：一次进程内只解析一次（启动路径上的重复同步读 package.json 是纯浪费）。
 * 使用静态 node:fs / node:path，保证 Bun 与 Node ESM 两种运行时行为一致。
 */
let cachedPackageRoot: string | null = null;

function resolvePackageRoot(): string {
  if (cachedPackageRoot) return cachedPackageRoot;
  // 优先：从当前文件位置向上查找 package.json
  // 当前文件位于 src/core/env.ts，开发模式下回退 3 层到包根
  // 编译后位于 dist/server.js，回退 1 层到包根
  const candidates = [
    // 编译产物路径
    import.meta.dir,
    // 开发模式：src/core -> 回退 3 层
    join(import.meta.dir, '..', '..', '..'),
    // 编译模式：dist -> 回退 1 层
    join(import.meta.dir, '..'),
    process.cwd(),
  ];

  for (const candidate of candidates) {
    const root = findUpPackageJson(candidate);
    if (root) {
      cachedPackageRoot = root;
      return root;
    }
  }
  cachedPackageRoot = process.cwd();
  return cachedPackageRoot;
}

function findUpPackageJson(start: string): string | null {
  let current = start;
  for (let i = 0; i < 10; i++) {
    try {
      const pkgPath = join(current, 'package.json');
      if (existsSync(pkgPath)) {
        // 校验包名：兼容 moss 与 scoped 包（如 @solo-thinker/moss），避免误判上级目录。
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: unknown };
        const name = typeof pkg.name === 'string' ? pkg.name : '';
        if (name === 'moss' || /(^|\/)moss$/.test(name)) return current;
      }
    } catch {
      // 继续
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/**
 * 是否开发模式：scripts/dev.mjs 以 MOSS_DEV=1 启动后端时为 true。
 * 开发模式默认仅本机（回环）绑定；仅在开启远程访问（remote.enabled）时允许绑定 0.0.0.0。
 */
export function isDevMode(): boolean {
  return process.env.MOSS_DEV === '1';
}
