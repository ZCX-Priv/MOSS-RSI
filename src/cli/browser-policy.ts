// src/cli/browser-policy.ts
// 提权子命令：由 UAC / 系统授权以管理员/root 运行，写入系统级浏览器扩展策略。
// 不启动内核，只处理固定格式的 payload 文件。

import { readFileSync } from 'node:fs';

import {
  applyPosixPolicyFromPayload,
  type PosixPolicyPayload,
} from '../modules/browser/extension-policy-posix';
import {
  initRegistryFfi,
  splitRegistryPath,
  writePolicyValuesNative,
} from '../modules/browser/registry-ffi';

interface BrowserPolicyPayload {
  platform: 'win32' | 'darwin' | 'linux';
  extensionId: string;
  updateUrl: string;
  targets: Array<{ browserId: string; name: string; root: string; bundleId?: string }>;
}

function fail(message: string): number {
  console.error(`ERROR: ${message}`);
  return 1;
}

/** 写入系统级策略；成功输出 OK */
export async function runBrowserPolicyCommand(rest: string[]): Promise<number> {
  const fileIndex = rest.findIndex((item) => item === '--file');
  const file = fileIndex >= 0 ? rest[fileIndex + 1] : undefined;
  if (!file) return fail('--file is required');

  let payload: BrowserPolicyPayload;
  try {
    payload = JSON.parse(readFileSync(file, 'utf8')) as BrowserPolicyPayload;
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  if (!/^[a-p]{32}$/.test(payload.extensionId)) return fail('invalid extension id');
  if (!/^https?:\/\/[^\s'"]+$/.test(payload.updateUrl)) return fail('invalid update url');
  if (!Array.isArray(payload.targets) || payload.targets.length === 0) {
    return fail('no policy targets');
  }

  if (payload.platform === 'win32') {
    const ready = await initRegistryFfi();
    if (!ready) return fail('registry ffi unavailable');
    const data = `${payload.extensionId};${payload.updateUrl}`;
    for (const target of payload.targets) {
      if (!target.root.toUpperCase().startsWith('HKLM\\SOFTWARE\\POLICIES\\')) {
        return fail(`registry root is not allowed: ${target.root}`);
      }
      const parsed = splitRegistryPath(target.root);
      if (!parsed) return fail(`invalid registry root: ${target.root}`);
      const result = writePolicyValuesNative(parsed.root, parsed.subKey, data);
      if (!result.ok) return fail(`${target.name}: ${result.error ?? 'write failed'}`);
    }
    console.log('OK');
    return 0;
  }

  for (const target of payload.targets) {
    const allowed =
      target.root.startsWith('/etc/') || target.root.startsWith('/Library/Managed Preferences/');
    if (!allowed) return fail(`policy path is not allowed: ${target.root}`);
  }
  const result = applyPosixPolicyFromPayload(payload as PosixPolicyPayload);
  if (!result.ok) return fail(result.error ?? 'write failed');
  console.log('OK');
  return 0;
}
