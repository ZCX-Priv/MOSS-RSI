// src/modules/browser/extension-policy.ts
// Windows 注册表企业策略安装：写入 HKCU\Software\Policies\<Browser>\ExtensionInstallForcelist，
// 让 Chrome/Edge 等 Chromium 浏览器在下次启动时从本地桥接更新源安装并固定扩展。
//
// 说明：现代 Chrome 已忽略 HKLM/HKCU\...\Extensions 的本地 CRX external install；
// 企业策略 + 自托管 update_url 是无需管理员权限且真正生效的方式。

import { execFileSync } from 'node:child_process';
import type { Environment } from '../../core/types';
import {
  detectInstalledBrowsers,
  type InstalledBrowserInfo,
} from './paths';
import type { BrowserPolicyEntry, BrowserRegistryStatus } from './types';

interface PolicyTarget {
  browserId: string;
  name: string;
  root: string;
}

const POLICY_ROOTS: Record<string, string> = {
  chrome: 'HKCU\\Software\\Policies\\Google\\Chrome\\ExtensionInstallForcelist',
  edge: 'HKCU\\Software\\Policies\\Microsoft\\Edge\\ExtensionInstallForcelist',
  brave: 'HKCU\\Software\\Policies\\BraveSoftware\\Brave\\ExtensionInstallForcelist',
  chromium: 'HKCU\\Software\\Policies\\Chromium\\ExtensionInstallForcelist',
  vivaldi: 'HKCU\\Software\\Policies\\Vivaldi\\ExtensionInstallForcelist',
};

function familyOf(browser: InstalledBrowserInfo): keyof typeof POLICY_ROOTS | null {
  const id = browser.id.toLowerCase();
  const image = browser.imageName.toLowerCase();
  if (id.startsWith('chrome') || image === 'chrome.exe') return 'chrome';
  if (id.startsWith('edge') || image === 'msedge.exe') return 'edge';
  if (id.startsWith('brave') || image === 'brave.exe') return 'brave';
  if (id.includes('chromium') || image === 'chromium.exe') return 'chromium';
  if (id.startsWith('vivaldi') || image === 'vivaldi.exe') return 'vivaldi';
  return null;
}

function targetsFor(env: Environment): PolicyTarget[] {
  if (!env.isWindows) return [];
  const seen = new Set<string>();
  const out: PolicyTarget[] = [];
  for (const browser of detectInstalledBrowsers(env)) {
    const family = familyOf(browser);
    if (!family || seen.has(family)) continue;
    seen.add(family);
    out.push({
      browserId: browser.id,
      name: browser.name,
      root: POLICY_ROOTS[family] as string,
    });
  }
  return out;
}

interface RegValue {
  name: string;
  data: string;
}

/** 读取策略键下的字符串值（键不存在返回空数组） */
function readValues(root: string): RegValue[] {
  try {
    const output = execFileSync('reg.exe', ['query', root], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      // Bun 在 Windows 上默认把子进程 stderr 继承到父终端；reg.exe 的中文错误是 GBK，
      // 会直接打印成乱码。显式 pipe 掉，只保留我们自己的日志。
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const values: RegValue[] = [];
    for (const line of output.split(/\r?\n/)) {
      const match = /^\s{2,}(\S+)\s+REG_SZ\s+(.*)$/.exec(line);
      if (!match) continue;
      values.push({ name: match[1], data: match[2].trim() });
    }
    return values;
  } catch {
    return [];
  }
}

function deleteValue(root: string, name: string): void {
  try {
    execFileSync('reg.exe', ['delete', root, '/v', name, '/f'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    // 值已不存在
  }
}

function writeValue(root: string, name: string, data: string): void {
  execFileSync(
    'reg.exe',
    ['add', root, '/v', name, '/t', 'REG_SZ', '/d', data, '/f'],
    { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

/** 用固定扩展 ID 与 updateUrl 写入所有已安装 Chromium 品牌 */
export function applyExtensionPolicy(
  env: Environment,
  extensionId: string,
  updateUrl: string,
): BrowserRegistryStatus {
  const targets = targetsFor(env);
  if (!env.isWindows) {
    return {
      supported: false,
      extensionId,
      updateUrl,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: 'registry policy is only supported on Windows',
    };
  }
  const policies: BrowserPolicyEntry[] = [];
  const data = `${extensionId};${updateUrl}`;
  for (const target of targets) {
    try {
      const values = readValues(target.root);
      // 清掉同 ID 的旧条目（无论端口是否变化）
      for (const value of values) {
        if (value.data.startsWith(`${extensionId};`)) deleteValue(target.root, value.name);
      }
      const used = new Set(readValues(target.root).map((value) => value.name));
      let index = 1;
      while (used.has(String(index))) index += 1;
      writeValue(target.root, String(index), data);
      policies.push({
        browserId: target.browserId,
        name: target.name,
        policyRoot: target.root,
        applied: true,
      });
    } catch (err) {
      policies.push({
        browserId: target.browserId,
        name: target.name,
        policyRoot: target.root,
        applied: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return {
    supported: true,
    extensionId,
    updateUrl,
    policies,
    applied: policies.some((item) => item.applied),
    requiresRestart: policies.some((item) => item.applied),
    error: null,
  };
}

/** 只读：查询各品牌是否已有该扩展 ID 的策略值 */
export function readExtensionPolicyStatus(
  env: Environment,
  extensionId: string | null,
  updateUrl: string | null,
): BrowserRegistryStatus {
  if (!env.isWindows) {
    return {
      supported: false,
      extensionId,
      updateUrl,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: null,
    };
  }
  const targets = targetsFor(env);
  const policies: BrowserPolicyEntry[] = [];
  for (const target of targets) {
    const values = readValues(target.root);
    const hit = extensionId
      ? values.find((value) => value.data.startsWith(`${extensionId};`))
      : undefined;
    policies.push({
      browserId: target.browserId,
      name: target.name,
      policyRoot: target.root,
      applied: Boolean(hit),
    });
  }
  return {
    supported: true,
    extensionId,
    updateUrl,
    policies,
    applied: policies.some((item) => item.applied),
    requiresRestart: false,
    error: null,
  };
}

/** 移除所有品牌下该扩展 ID 的策略值 */
export function removeExtensionPolicy(
  env: Environment,
  extensionId: string,
): BrowserRegistryStatus {
  const targets = targetsFor(env);
  if (!env.isWindows) {
    return {
      supported: false,
      extensionId,
      updateUrl: null,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: 'registry policy is only supported on Windows',
    };
  }
  const policies: BrowserPolicyEntry[] = [];
  for (const target of targets) {
    try {
      const values = readValues(target.root);
      let removed = 0;
      for (const value of values) {
        if (!value.data.startsWith(`${extensionId};`)) continue;
        deleteValue(target.root, value.name);
        removed += 1;
      }
      policies.push({
        browserId: target.browserId,
        name: target.name,
        policyRoot: target.root,
        applied: removed > 0,
      });
    } catch (err) {
      policies.push({
        browserId: target.browserId,
        name: target.name,
        policyRoot: target.root,
        applied: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return {
    supported: true,
    extensionId,
    updateUrl: null,
    policies,
    applied: false,
    requiresRestart: policies.some((item) => item.applied),
    error: null,
  };
}
