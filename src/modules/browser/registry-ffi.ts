// src/modules/browser/registry-ffi.ts
// Windows 原生注册表与提权 API：通过 bun:ffi 直接调用 advapi32/shell32，
// 不启动 PowerShell / reg.exe / whoami 等外部进程，避免被安全软件拦截或误报。

type FFIModule = typeof import('bun:ffi');

const HKEY_CURRENT_USER = 0x80000001;
const HKEY_LOCAL_MACHINE = 0x80000002;
const KEY_READ = 0x20019;
const KEY_WRITE = 0x20006;
const REG_SZ = 1;
const ERROR_SUCCESS = 0;
const ERROR_MORE_DATA = 234;
const ERROR_NO_MORE_ITEMS = 259;

export type RegistryRoot = 'HKCU' | 'HKLM';

interface AdvapiBindings {
  RegOpenKeyExW: (
    hKey: number,
    lpSubKey: Buffer,
    ulOptions: number,
    samDesired: number,
    phkResult: Buffer,
  ) => number;
  RegCreateKeyExW: (
    hKey: number,
    lpSubKey: Buffer,
    reserved: number,
    lpClass: number,
    dwOptions: number,
    samDesired: number,
    lpSecurityAttributes: number,
    phkResult: Buffer,
    lpdwDisposition: Buffer,
  ) => number;
  RegSetValueExW: (
    hKey: number,
    lpValueName: Buffer,
    reserved: number,
    dwType: number,
    lpData: Buffer,
    cbData: number,
  ) => number;
  RegDeleteValueW: (hKey: number, lpValueName: Buffer) => number;
  RegEnumValueW: (
    hKey: number,
    dwIndex: number,
    lpValueName: Buffer,
    lpcchValueName: Buffer,
    lpReserved: number,
    lpType: Buffer,
    lpData: Buffer,
    lpcbData: Buffer,
  ) => number;
  RegCloseKey: (hKey: number) => number;
  AllocateAndInitializeSid: (
    pIdentifierAuthority: Buffer,
    nSubAuthorityCount: number,
    sub0: number,
    sub1: number,
    sub2: number,
    sub3: number,
    sub4: number,
    sub5: number,
    sub6: number,
    sub7: number,
    ppSid: Buffer,
  ) => number;
  CheckTokenMembership: (tokenHandle: number, sidToCheck: number, isMember: Buffer) => number;
  FreeSid: (sid: number) => number;
  OpenProcessToken: (processHandle: bigint, desiredAccess: number, phToken: Buffer) => number;
  GetTokenInformation: (
    tokenHandle: number,
    infoClass: number,
    info: Buffer,
    infoLength: number,
    returnLength: Buffer,
  ) => number;
  CreateWellKnownSid: (
    wellKnownSidType: number,
    domainSid: bigint,
    pSid: Buffer,
    cbSid: Buffer,
  ) => number;
  EqualSid: (sid1: number, sid2: Buffer) => number;
}

interface Kernel32Bindings {
  CloseHandle: (handle: number) => number;
}

interface Shell32Bindings {
  ShellExecuteW: (
    hwnd: number,
    lpOperation: Buffer,
    lpFile: Buffer,
    lpParameters: Buffer,
    lpDirectory: Buffer,
    nShowCmd: number,
  ) => number;
}

let ffi: FFIModule | null = null;
let advapi: AdvapiBindings | null = null;
let shell32: Shell32Bindings | null = null;
let kernel32: Kernel32Bindings | null = null;

function wide(value: string): Buffer {
  return Buffer.from(`${value}\0`, 'utf16le');
}

function readHandle(buf: Buffer): number {
  return Number(buf.readBigUInt64LE(0));
}

function hkeyOf(root: RegistryRoot): number {
  return root === 'HKCU' ? HKEY_CURRENT_USER : HKEY_LOCAL_MACHINE;
}

let initPromise: Promise<boolean> | null = null;

async function loadRegistryFfi(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  if (advapi && shell32) return true;
  try {
    const mod = await import('bun:ffi');
    const { FFIType } = mod;
    const a = mod.dlopen('advapi32.dll', {
      RegOpenKeyExW: {
        args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr],
        returns: FFIType.i32,
      },
      RegCreateKeyExW: {
        args: [
          FFIType.u64,
          FFIType.ptr,
          FFIType.u32,
          FFIType.ptr,
          FFIType.u32,
          FFIType.u32,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.ptr,
        ],
        returns: FFIType.i32,
      },
      RegSetValueExW: {
        args: [FFIType.u64, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32],
        returns: FFIType.i32,
      },
      RegDeleteValueW: {
        args: [FFIType.u64, FFIType.ptr],
        returns: FFIType.i32,
      },
      RegEnumValueW: {
        args: [
          FFIType.u64,
          FFIType.u32,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.u32,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.ptr,
        ],
        returns: FFIType.i32,
      },
      RegCloseKey: { args: [FFIType.u64], returns: FFIType.i32 },
      AllocateAndInitializeSid: {
        args: [
          FFIType.ptr,
          FFIType.u8,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.u32,
          FFIType.ptr,
        ],
        returns: FFIType.i32,
      },
      CheckTokenMembership: {
        args: [FFIType.u64, FFIType.u64, FFIType.ptr],
        returns: FFIType.i32,
      },
      FreeSid: { args: [FFIType.u64], returns: FFIType.ptr },
      OpenProcessToken: { args: [FFIType.u64, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
      GetTokenInformation: {
        args: [FFIType.u64, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
        returns: FFIType.i32,
      },
      CreateWellKnownSid: {
        args: [FFIType.u32, FFIType.u64, FFIType.ptr, FFIType.ptr],
        returns: FFIType.i32,
      },
      EqualSid: { args: [FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    });
    const s = mod.dlopen('shell32.dll', {
      ShellExecuteW: {
        args: [FFIType.u64, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.i32],
        returns: FFIType.u64,
      },
    });
    const k = mod.dlopen('kernel32.dll', {
      CloseHandle: { args: [FFIType.u64], returns: FFIType.i32 },
    });
    ffi = mod;
    advapi = a.symbols as unknown as AdvapiBindings;
    shell32 = s.symbols as unknown as Shell32Bindings;
    kernel32 = k.symbols as unknown as Kernel32Bindings;
    return true;
  } catch {
    ffi = null;
    advapi = null;
    shell32 = null;
    kernel32 = null;
    return false;
  }
}

/** 懒加载原生 DLL；仅 Windows + Bun 可用；并发调用共享同一次加载，避免重复 dlopen */
export async function initRegistryFfi(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  if (advapi && shell32 && kernel32) return true;
  if (initPromise !== null) return initPromise;
  initPromise = loadRegistryFfi().finally(() => {
    initPromise = null;
  });
  return initPromise;
}

export function isRegistryFfiReady(): boolean {
  return advapi !== null && shell32 !== null && kernel32 !== null;
}

/** 当前账户是否属于本地 Administrators 组（遍历令牌组，兼容 UAC deny-only） */
export function isUserInAdminGroupNative(): boolean {
  if (!advapi || !kernel32) return false;
  const tokenBuf = Buffer.alloc(8);
  // GetCurrentProcess() 伪句柄为 (HANDLE)-1；TOKEN_QUERY = 0x0008
  const opened = advapi.OpenProcessToken(0xffffffffffffffffn, 0x0008, tokenBuf);
  if (opened === 0) return false;
  const token = readHandle(tokenBuf);
  try {
    const lenBuf = Buffer.alloc(4);
    // 第一次探长度（TokenGroups=2）；返回 FALSE + ERROR_INSUFFICIENT_BUFFER 属正常
    advapi.GetTokenInformation(token, 2, Buffer.alloc(1), 0, lenBuf);
    const len = lenBuf.readUInt32LE(0);
    if (len <= 0) return false;
    const info = Buffer.alloc(len);
    if (advapi.GetTokenInformation(token, 2, info, len, lenBuf) === 0) return false;
    const count = info.readUInt32LE(0);
    const adminSid = Buffer.alloc(68);
    const sidSize = Buffer.alloc(4);
    sidSize.writeUInt32LE(68, 0);
    // WinBuiltinAdministratorsSid = 26
    if (advapi.CreateWellKnownSid(26, 0n, adminSid, sidSize) === 0) return false;
    for (let i = 0; i < count; i += 1) {
      // x64：DWORD GroupCount + 4 字节对齐，SID_AND_ATTRIBUTES 每项 16 字节
      const offset = 8 + i * 16;
      if (offset + 16 > info.length) break;
      const sidPtr = Number(info.readBigUInt64LE(offset));
      if (advapi.EqualSid(sidPtr, adminSid) !== 0) return true;
    }
    return false;
  } finally {
    kernel32.CloseHandle(token);
  }
}

/** HKCU\Software\Policies 是否可写（不写入任何数据） */
export function isHkcuPoliciesWritableNative(): boolean {
  if (!advapi) return false;
  const phk = Buffer.alloc(8);
  const rc = advapi.RegOpenKeyExW(HKEY_CURRENT_USER, wide('Software\\Policies'), 0, KEY_WRITE, phk);
  if (rc !== ERROR_SUCCESS) return false;
  advapi.RegCloseKey(readHandle(phk));
  return true;
}

/** 读取指定注册表键下的 REG_SZ 值 */
export function readPolicyValuesNative(
  root: RegistryRoot,
  subKey: string,
): Array<{ name: string; data: string }> {
  if (!advapi) return [];
  const phk = Buffer.alloc(8);
  const rc = advapi.RegOpenKeyExW(hkeyOf(root), wide(subKey), 0, KEY_READ, phk);
  if (rc !== ERROR_SUCCESS) return [];
  const hKey = readHandle(phk);
  const out: Array<{ name: string; data: string }> = [];
  const nameBuf = Buffer.alloc(512);
  const nameLen = Buffer.alloc(4);
  const typeBuf = Buffer.alloc(4);
  const dataBuf = Buffer.alloc(64 * 1024);
  const dataLen = Buffer.alloc(4);
  try {
    for (let index = 0; ; index += 1) {
      nameLen.writeUInt32LE(256, 0);
      dataLen.writeUInt32LE(dataBuf.length, 0);
      const r = advapi.RegEnumValueW(hKey, index, nameBuf, nameLen, 0, typeBuf, dataBuf, dataLen);
      if (r === ERROR_NO_MORE_ITEMS || r === ERROR_MORE_DATA) break;
      if (r !== ERROR_SUCCESS) break;
      if (typeBuf.readUInt32LE(0) !== REG_SZ) continue;
      const nameChars = nameLen.readUInt32LE(0);
      const dataBytes = dataLen.readUInt32LE(0);
      const name = nameBuf
        .toString('utf16le', 0, Math.min(nameChars * 2, nameBuf.length))
        .replace(/\0+$/, '');
      const data = dataBuf
        .toString('utf16le', 0, Math.min(dataBytes, dataBuf.length))
        .replace(/\0+$/, '');
      out.push({ name, data });
    }
  } finally {
    advapi.RegCloseKey(hKey);
  }
  return out;
}

function registryErrorText(code: number): string {
  if (code === 5) return 'access denied';
  if (code === 2) return 'key not found';
  return `registry error ${code}`;
}

/** 写入一个 REG_SZ 策略值，保留其它值并清理同扩展 ID 的旧值 */
export function writePolicyValuesNative(
  root: RegistryRoot,
  subKey: string,
  data: string,
): { ok: boolean; error?: string } {
  if (!advapi) return { ok: false, error: 'registry ffi not initialized' };
  const phk = Buffer.alloc(8);
  const disposition = Buffer.alloc(4);
  const openRc = advapi.RegCreateKeyExW(
    hkeyOf(root),
    wide(subKey),
    0,
    0,
    0,
    KEY_READ | KEY_WRITE,
    0,
    phk,
    disposition,
  );
  if (openRc !== ERROR_SUCCESS) {
    return { ok: false, error: registryErrorText(openRc) };
  }
  const hKey = readHandle(phk);
  const extensionId = data.split(';')[0] ?? '';
  try {
    const existing = readPolicyValuesNative(root, subKey);
    const used = new Set<string>();
    for (const value of existing) {
      if (value.data.startsWith(`${extensionId};`)) {
        advapi.RegDeleteValueW(hKey, wide(value.name));
        continue;
      }
      used.add(value.name);
    }
    let index = 1;
    while (used.has(String(index))) index += 1;
    const nameBuf = wide(String(index));
    const dataBuf = wide(data);
    const rc = advapi.RegSetValueExW(hKey, nameBuf, 0, REG_SZ, dataBuf, dataBuf.length);
    if (rc !== ERROR_SUCCESS) return { ok: false, error: registryErrorText(rc) };
    return { ok: true };
  } finally {
    advapi.RegCloseKey(hKey);
  }
}

/** 删除指定扩展 ID 的所有策略值 */
export function deletePolicyValuesNative(
  root: RegistryRoot,
  subKey: string,
  extensionId: string,
): { ok: boolean; error?: string } {
  if (!advapi) return { ok: false, error: 'registry ffi not initialized' };
  const phk = Buffer.alloc(8);
  const openRc = advapi.RegOpenKeyExW(hkeyOf(root), wide(subKey), 0, KEY_READ | KEY_WRITE, phk);
  if (openRc !== ERROR_SUCCESS) {
    // 键不存在视为已删除
    return { ok: openRc === 2 };
  }
  const hKey = readHandle(phk);
  try {
    const existing = readPolicyValuesNative(root, subKey);
    for (const value of existing) {
      if (!value.data.startsWith(`${extensionId};`)) continue;
      advapi.RegDeleteValueW(hKey, wide(value.name));
    }
    return { ok: true };
  } finally {
    advapi.RegCloseKey(hKey);
  }
}

/** 以管理员权限启动一个子进程（会弹 UAC）；返回 ShellExecuteW 的 HINSTANCE 结果 */
export function shellExecuteRunAs(
  file: string,
  params: string,
  cwd: string,
): { ok: boolean; code: number } {
  if (!shell32) return { ok: false, code: -1 };
  const result = Number(
    shell32.ShellExecuteW(0, wide('runas'), wide(file), wide(params), wide(cwd), 0),
  );
  return { ok: result > 32, code: result };
}

/** 解析 HKCU\\... / HKLM\\... 路径 */
export function splitRegistryPath(path: string): { root: RegistryRoot; subKey: string } | null {
  const upper = path.toUpperCase();
  if (upper.startsWith('HKCU\\')) return { root: 'HKCU', subKey: path.slice(5) };
  if (upper.startsWith('HKLM\\')) return { root: 'HKLM', subKey: path.slice(5) };
  return null;
}

// ffi 变量保留引用，避免被 GC 回收（部分 Bun 版本要求保持模块引用）
void ffi;
