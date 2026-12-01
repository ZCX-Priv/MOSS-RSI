// src/modules/browser/extension-policy-posix.ts
// macOS/Linux 系统级浏览器扩展策略：
// - Linux：/etc/opt/<brand>/policies/managed/*.json（root 写入）
// - macOS：/Library/Managed Preferences/<bundle>.plist（root 写入，defaults 命令）
//
// 写入由提权子进程（browser-policy）完成；主进程只读取状态与发起系统授权。

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import type { Environment } from '../../core/types';
import type { BrowserRegistryStatus } from './types';

export interface PosixPolicyTarget {
  browserId: string;
  name: string;
  /** 系统级策略文件（Linux JSON / macOS plist） */
  machineRoot: string;
  bundleId?: string;
}

export interface PosixPolicyPayload {
  platform: 'win32' | 'darwin' | 'linux';
  extensionId: string;
  updateUrl: string;
  targets: Array<{ browserId: string; name: string; root: string; bundleId?: string }>;
}

interface PosixBrowserSpec {
  id: string;
  name: string;
  executables: string[];
  linuxPolicy: string;
  macBundleId: string;
}

const POSIX_BROWSERS: PosixBrowserSpec[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    executables: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
    ],
    linuxPolicy: '/etc/opt/chrome/policies/managed/moss-extension.json',
    macBundleId: 'com.google.Chrome',
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    executables: [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
    ],
    linuxPolicy: '/etc/opt/edge/policies/managed/moss-extension.json',
    macBundleId: 'com.microsoft.Edge',
  },
  {
    id: 'brave',
    name: 'Brave',
    executables: [
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/usr/bin/brave-browser',
    ],
    linuxPolicy: '/etc/brave/policies/managed/moss-extension.json',
    macBundleId: 'com.brave.Browser',
  },
  {
    id: 'chromium',
    name: 'Chromium',
    executables: [
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ],
    linuxPolicy: '/etc/chromium/policies/managed/moss-extension.json',
    macBundleId: 'org.chromium.Chromium',
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    executables: [
      '/Applications/Vivaldi.app/Contents/MacOS/Vivaldi',
      '/usr/bin/vivaldi',
    ],
    linuxPolicy: '/etc/opt/vivaldi/policies/managed/moss-extension.json',
    macBundleId: 'com.vivaldi.Vivaldi',
  },
];

/** 当前平台已安装品牌的系统策略目标 */
export function posixPolicyTargets(env: Environment): PosixPolicyTarget[] {
  if (!env.isMac && !env.isLinux) return [];
  const out: PosixPolicyTarget[] = [];
  for (const spec of POSIX_BROWSERS) {
    if (!spec.executables.some((file) => existsSync(file))) continue;
    if (env.isMac) {
      out.push({
        browserId: spec.id,
        name: spec.name,
        machineRoot: join('/Library/Managed Preferences', `${spec.macBundleId}.plist`),
        bundleId: spec.macBundleId,
      });
    } else {
      out.push({
        browserId: spec.id,
        name: spec.name,
        machineRoot: spec.linuxPolicy,
      });
    }
  }
  return out;
}

function readLinuxList(file: string): string[] {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      ExtensionInstallForcelist?: unknown;
    };
    const list = parsed.ExtensionInstallForcelist;
    return Array.isArray(list)
      ? list.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function readMacList(plistPath: string): string[] {
  try {
    const out = execFileSync(
      '/usr/bin/defaults',
      ['read', plistPath, 'ExtensionInstallForcelist'],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return Array.from(out.matchAll(/"([^"]*)"/g)).map((match) => match[1]);
  } catch {
    return [];
  }
}

function hasExtension(list: string[], extensionId: string): boolean {
  return list.some((item) => item.startsWith(`${extensionId};`));
}

/** 只读：系统级策略是否已包含该扩展 */
export function readPosixPolicyStatus(
  env: Environment,
  extensionId: string | null,
  updateUrl: string | null,
): BrowserRegistryStatus {
  if (!env.isMac && !env.isLinux) {
    return {
      supported: false,
      writable: false,
      extensionId,
      updateUrl,
      policies: [],
      applied: false,
      requiresRestart: false,
      error: 'registry policy is only supported on Windows, macOS and Linux',
    };
  }
  const policies = posixPolicyTargets(env).map((target) => {
    const list = env.isMac ? readMacList(target.machineRoot) : readLinuxList(target.machineRoot);
    return {
      browserId: target.browserId,
      name: target.name,
      policyRoot: target.machineRoot,
      applied: extensionId ? hasExtension(list, extensionId) : false,
    };
  });
  return {
    supported: true,
    // 系统级策略写入始终需要授权；普通进程不可写
    writable: false,
    extensionId,
    updateUrl,
    policies,
    applied: policies.some((item) => item.applied),
    requiresRestart: false,
    error: null,
  };
}

function writeLinuxPolicy(file: string, extensionId: string, updateUrl: string): void {
  mkdirSync(dirname(file), { recursive: true });
  let existing: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    // 文件不存在/格式非法：从空对象开始
  }
  const current = Array.isArray(existing.ExtensionInstallForcelist)
    ? existing.ExtensionInstallForcelist.filter((item): item is string => typeof item === 'string')
    : [];
  const next = current.filter((item) => !item.startsWith(`${extensionId};`));
  next.push(`${extensionId};${updateUrl}`);
  existing.ExtensionInstallForcelist = next;
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(existing, null, 2), { mode: 0o644 });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o644);
  } catch {
    // 权限设置失败不影响内容
  }
}

function writeMacPolicy(plistPath: string, extensionId: string, updateUrl: string): void {
  const next = readMacList(plistPath).filter((item) => !item.startsWith(`${extensionId};`));
  next.push(`${extensionId};${updateUrl}`);
  execFileSync(
    '/usr/bin/defaults',
    ['write', plistPath, 'ExtensionInstallForcelist', '-array', ...next],
    { timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

/**
 * 提权子进程执行：按 payload 写入系统级策略。
 * 仅应由 browser-policy CLI（已获 root/管理员授权）调用。
 */
export function applyPosixPolicyFromPayload(payload: PosixPolicyPayload): {
  ok: boolean;
  error?: string;
} {
  if (payload.platform !== 'linux' && payload.platform !== 'darwin') {
    return { ok: false, error: 'not a posix platform' };
  }
  const extensionId = payload.extensionId;
  if (!/^[a-p]{32}$/.test(extensionId)) return { ok: false, error: 'invalid extension id' };
  if (!/^https?:\/\/[^\s'"]+$/.test(payload.updateUrl)) {
    return { ok: false, error: 'invalid update url' };
  }
  try {
    for (const target of payload.targets) {
      if (payload.platform === 'linux') {
        writeLinuxPolicy(target.root, extensionId, payload.updateUrl);
      } else {
        writeMacPolicy(target.root, extensionId, payload.updateUrl);
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function appleScriptQuote(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * macOS/Linux：通过系统授权弹窗启动 browser-policy 子进程。
 * 立即返回；调用方轮询策略状态判断结果。
 */
export function launchPosixElevatedInstall(
  payload: PosixPolicyPayload,
  payloadFile: string,
  entry: string[],
  execPath: string,
): { started: boolean; cancelled: boolean; error?: string; payloadFile?: string } {
  const command = [execPath, ...entry, 'browser-policy', '--file', payloadFile]
    .map(shellQuote)
    .join(' ');
  try {
    if (payload.platform === 'darwin') {
      const script = `do shell script "${appleScriptQuote(command)}" with administrator privileges`;
      Bun.spawn(['/usr/bin/osascript', '-e', script], {
        stdout: 'ignore',
        stderr: 'ignore',
        stdin: 'ignore',
      });
      return { started: true, cancelled: false, payloadFile };
    }
    // Linux：pkexec 弹 PolicyKit 授权；不存在时提示使用 sudo
    if (!existsSync('/usr/bin/pkexec')) {
      return {
        started: false,
        cancelled: false,
        payloadFile,
        error: 'pkexec not available; run the generated sudo command manually',
      };
    }
    Bun.spawn(['/usr/bin/pkexec', execPath, ...entry, 'browser-policy', '--file', payloadFile], {
      stdout: 'ignore',
      stderr: 'ignore',
      stdin: 'ignore',
    });
    return { started: true, cancelled: false, payloadFile };
  } catch (err) {
    return {
      started: false,
      cancelled: false,
      payloadFile,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
