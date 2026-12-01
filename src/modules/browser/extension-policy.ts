// src/modules/browser/extension-policy.ts
// 浏览器扩展全局安装策略：
// - Windows：HKCU/HKLM ExtensionInstallForcelist，使用 bun:ffi 原生注册表 API（不调用 PowerShell/reg.exe）
// - macOS/Linux：系统级策略文件（由 extension-policy-posix 处理），通过系统授权弹窗写入
//
// 说明：现代 Chrome 已忽略 HKLM/HKCU\...\Extensions 的本地 CRX external install；
// 企业策略 + 自托管 update_url 是无需商店、跨平台可用的方式。

import { randomUUID } from 'node:crypto';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Environment } from '../../core/types';
import {
  detectInstalledBrowsers,
  type InstalledBrowserInfo,
} from './paths';
import {
  deletePolicyValuesNative,
  initRegistryFfi,
  isHkcuPoliciesWritableNative,
  isRegistryFfiReady,
  isUserInAdminGroupNative,
  readPolicyValuesNative,
  shellExecuteRunAs,
  splitRegistryPath,
  writePolicyValuesNative,
} from './registry-ffi';
import {
  launchPosixElevatedInstall,
  posixPolicyTargets,
  readPosixPolicyStatus,
} from './extension-policy-posix';
import type { BrowserPolicyEntry, BrowserRegistryStatus } from './types';

export type { RegistryRoot } from './registry-ffi';

export interface PolicyTarget {
  browserId: string;
  name: string;
  /** 当前用户策略根（Windows HKCU；posix 为用户级文件） */
  root: string;
  /** 机器/系统级策略根（Windows HKLM；posix 为系统级文件） */
  machineRoot: string;
  /** macOS managed preferences 的 bundle id */
  bundleId?: string;
}

const POLICY_ROOTS: Record<string, string> = {
  chrome: 'HKCU\\Software\\Policies\\Google\\Chrome\\ExtensionInstallForcelist',
  edge: 'HKCU\\Software\\Policies\\Microsoft\\Edge\\ExtensionInstallForcelist',
  brave: 'HKCU\\Software\\Policies\\BraveSoftware\\Brave\\ExtensionInstallForcelist',
  chromium: 'HKCU\\Software\\Policies\\Chromium\\ExtensionInstallForcelist',
  vivaldi: 'HKCU\\Software\\Policies\\Vivaldi\\ExtensionInstallForcelist',
};

const MACHINE_POLICY_ROOTS: Record<string, string> = {
  chrome: 'HKLM\\SOFTWARE\\Policies\\Google\\Chrome\\ExtensionInstallForcelist',
  edge: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\ExtensionInstallForcelist',
  brave: 'HKLM\\SOFTWARE\\Policies\\BraveSoftware\\Brave\\ExtensionInstallForcelist',
  chromium: 'HKLM\\SOFTWARE\\Policies\\Chromium\\ExtensionInstallForcelist',
  vivaldi: 'HKLM\\SOFTWARE\\Policies\\Vivaldi\\ExtensionInstallForcelist',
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

/** Windows 已安装品牌的目标；非 Windows 由 posix 模块提供 */
export function targetsFor(env: Environment): PolicyTarget[] {
  if (!env.isWindows) {
    return posixPolicyTargets(env).map((target) => ({
      ...target,
      root: target.machineRoot,
    }));
  }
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
      machineRoot: MACHINE_POLICY_ROOTS[family] as string,
    });
  }
  return out;
}

interface RegValue {
  name: string;
  data: string;
}

function readValues(root: string): RegValue[] {
  const parsed = splitRegistryPath(root);
  if (!parsed || !isRegistryFfiReady()) return [];
  return readPolicyValuesNative(parsed.root, parsed.subKey);
}

/** HKCU\Software\Policies 是否可写；非 Windows 返回 false（需要系统授权） */
const POLICY_WRITABLE_TTL_MS = 60_000;
let policyWritableCache: { at: number; value: boolean } | null = null;

export function isPolicyWritable(env: Environment, force = false): boolean {
  if (!env.isWindows) return false;
  if (!force && policyWritableCache && Date.now() - policyWritableCache.at < POLICY_WRITABLE_TTL_MS) {
    return policyWritableCache.value;
  }
  // FFI 未就绪时按不可写处理：前端会引导使用全局安装（UAC），绝不误判为可写
  const value = isRegistryFfiReady() ? isHkcuPoliciesWritableNative() : false;
  policyWritableCache = { at: Date.now(), value };
  return value;
}

/** 当前账户是否属于本地 Administrators 组；非 Windows 视为可发起系统授权 */
const ADMIN_GROUP_TTL_MS = 60_000;
let adminGroupCache: { at: number; value: boolean } | null = null;

export function isUserInAdminGroup(env: Environment, force = false): boolean {
  if (!env.isWindows) return true;
  if (!force && adminGroupCache && Date.now() - adminGroupCache.at < ADMIN_GROUP_TTL_MS) {
    return adminGroupCache.value;
  }
  const value = isRegistryFfiReady() ? isUserInAdminGroupNative() : false;
  adminGroupCache = { at: Date.now(), value };
  return value;
}

/** 用固定扩展 ID 与 updateUrl 写入 HKCU（Windows 普通权限路径） */
export function applyExtensionPolicy(
  env: Environment,
  extensionId: string,
  updateUrl: string,
): BrowserRegistryStatus {
  if (!env.isWindows) {
    return {
      supported: true,
      writable: false,
      extensionId,
      updateUrl,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: 'system authorization required',
    };
  }
  const writable = isPolicyWritable(env);
  if (!writable) {
    return {
      supported: true,
      writable: false,
      extensionId,
      updateUrl,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: 'policy key is not writable',
    };
  }
  const policies: BrowserPolicyEntry[] = [];
  const data = `${extensionId};${updateUrl}`;
  for (const target of targetsFor(env)) {
    try {
      const parsed = splitRegistryPath(target.root);
      if (!parsed) throw new Error('invalid policy root');
      const result = writePolicyValuesNative(parsed.root, parsed.subKey, data);
      if (!result.ok) throw new Error(result.error ?? 'registry write failed');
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
    writable,
    extensionId,
    updateUrl,
    policies,
    applied: policies.some((item) => item.applied),
    requiresRestart: policies.some((item) => item.applied),
    error: null,
  };
}

/** 只读：查询各品牌是否已有该扩展 ID 的策略值（HKCU + HKLM；posix 系统文件） */
export function readExtensionPolicyStatus(
  env: Environment,
  extensionId: string | null,
  updateUrl: string | null,
): BrowserRegistryStatus {
  if (!env.isWindows) {
    return readPosixPolicyStatus(env, extensionId, updateUrl);
  }
  if (!isRegistryFfiReady()) {
    return {
      supported: true,
      writable: false,
      extensionId,
      updateUrl,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: null,
    };
  }
  const writable = isPolicyWritable(env);
  const policies: BrowserPolicyEntry[] = [];
  for (const target of targetsFor(env)) {
    const userHit = extensionId
      ? readValues(target.root).find((value) => value.data.startsWith(`${extensionId};`))
      : undefined;
    const machineHit = extensionId
      ? readValues(target.machineRoot).find((value) => value.data.startsWith(`${extensionId};`))
      : undefined;
    policies.push({
      browserId: target.browserId,
      name: target.name,
      policyRoot: machineHit ? target.machineRoot : target.root,
      applied: Boolean(userHit || machineHit),
    });
  }
  return {
    supported: true,
    writable,
    extensionId,
    updateUrl,
    policies,
    applied: policies.some((item) => item.applied),
    requiresRestart: false,
    error: null,
  };
}

/** 移除所有品牌下该扩展 ID 的策略值（Windows；posix 需系统授权，暂不自动移除） */
export function removeExtensionPolicy(
  env: Environment,
  extensionId: string,
): BrowserRegistryStatus {
  if (!env.isWindows) {
    return {
      supported: true,
      writable: false,
      extensionId,
      updateUrl: null,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: 'system authorization required',
    };
  }
  if (!isRegistryFfiReady()) {
    return {
      supported: true,
      writable: false,
      extensionId,
      updateUrl: null,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: 'registry ffi not initialized',
    };
  }
  const writable = isPolicyWritable(env);
  const policies: BrowserPolicyEntry[] = [];
  for (const target of targetsFor(env)) {
    const parsed = splitRegistryPath(target.root);
    const machine = splitRegistryPath(target.machineRoot);
    let removed = false;
    if (parsed) removed = deletePolicyValuesNative(parsed.root, parsed.subKey, extensionId).ok;
    if (machine) {
      const machineRemoved = deletePolicyValuesNative(
        machine.root,
        machine.subKey,
        extensionId,
      ).ok;
      removed = removed || machineRemoved;
    }
    policies.push({
      browserId: target.browserId,
      name: target.name,
      policyRoot: target.root,
      applied: removed,
    });
  }
  return {
    supported: true,
    writable,
    extensionId,
    updateUrl: null,
    policies,
    applied: false,
    requiresRestart: policies.some((item) => item.applied),
    error: null,
  };
}

// ============================================================================
// 全局安装（UAC / 系统授权）
// ============================================================================

export interface MachinePolicyTargetPayload {
  browserId: string;
  name: string;
  root: string;
  bundleId?: string;
}

export interface MachinePolicyPayload {
  platform: 'win32' | 'darwin' | 'linux';
  extensionId: string;
  updateUrl: string;
  targets: MachinePolicyTargetPayload[];
}

/** 构造提权子进程的 payload（只含固定策略路径与扩展信息） */
export function buildMachinePolicyPayload(
  env: Environment,
  extensionId: string,
  updateUrl: string,
): MachinePolicyPayload {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('invalid extension id');
  if (!/^https?:\/\/[^\s'"]+$/.test(updateUrl)) throw new Error('invalid update url');
  const targets = targetsFor(env).map((target) => ({
    browserId: target.browserId,
    name: target.name,
    root: target.machineRoot,
    ...(target.bundleId ? { bundleId: target.bundleId } : {}),
  }));
  const platform: MachinePolicyPayload['platform'] = env.isWindows
    ? 'win32'
    : env.isMac
      ? 'darwin'
      : 'linux';
  return { platform, extensionId, updateUrl, targets };
}

function quoteWindowsArg(value: string): string {
  if (!/\s|"/.test(value)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}

function currentEntryArgs(): string[] {
  const entry = process.argv[1];
  if (entry && existsSync(entry)) return [entry];
  return [];
}

export interface ElevatedLaunchResult {
  started: boolean;
  cancelled: boolean;
  error?: string;
  /** 临时 payload 文件，调用方在完成后删除 */
  payloadFile?: string;
}

/**
 * 启动提权安装：
 * - Windows：ShellExecuteW(runas) 启动 MOSS 自身的 browser-policy 子命令（弹 UAC）
 * - macOS/Linux：osascript/pkexec 启动同一子命令（弹系统授权）
 */
export function launchElevatedMachineInstall(
  env: Environment,
  payload: MachinePolicyPayload,
): ElevatedLaunchResult {
  const payloadFile = join(tmpdir(), `moss-policy-${randomUUID()}.json`);
  writeFileSync(payloadFile, JSON.stringify(payload), { mode: 0o600 });
  const entry = currentEntryArgs();
  if (!env.isWindows) {
    return launchPosixElevatedInstall(payload, payloadFile, entry, process.execPath);
  }
  const args = [...entry, 'browser-policy', '--file', payloadFile];
  const params = args.map(quoteWindowsArg).join(' ');
  const result = shellExecuteRunAs(process.execPath, params, process.cwd());
  if (!result.ok) {
    try {
      unlinkSync(payloadFile);
    } catch {
      // 忽略
    }
    // ShellExecuteW 返回 5（ERROR_ACCESS_DENIED）通常表示 UAC 被取消/拒绝
    return {
      started: false,
      cancelled: result.code === 5 || result.code === 31,
      error: `ShellExecuteW failed (${result.code})`,
    };
  }
  return { started: true, cancelled: false, payloadFile };
}

/** 清理提权 payload 临时文件 */
export function cleanupElevatedPayload(file: string | undefined): void {
  if (!file) return;
  try {
    unlinkSync(file);
  } catch {
    // 已被删除/无权限
  }
}

/** 让 browser 模块初始化时提前加载原生 DLL */
export async function initExtensionPolicyFfi(): Promise<boolean> {
  return initRegistryFfi();
}
