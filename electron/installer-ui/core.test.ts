// electron/installer-ui/core.test.ts
import { describe, expect, test } from 'bun:test';

import {
  buildCleanupArgs,
  buildInstallWorkerArgs,
  buildUninstallWorkerArgs,
  checkDiskSpace,
  computeUiMetrics,
  detectSetupMode,
  displayDir,
  getFreeBytesForDir,
  INSTALL_STAGE_TEXT,
  isRetryableError,
  isRunningPhase,
  isTerminalProgress,
  normalizeDir,
  parsePayloadReady,
  parseProgress,
  parseSetupArgs,
  REQUIRED_INSTALL_BYTES,
  shouldConfirmBeforeClose,
  shouldHideToTray,
  TEMP_REQUIRED_BYTES,
  validateInstallOptions,
  verifyInstallDirFiles,
} from './core';

const CTX = {
  systemRoot: 'C:\\Windows',
  programFiles: 'C:\\Program Files',
  programFilesX86: 'C:\\Program Files (x86)',
};

describe('安装界面参数解析', () => {
  test('识别安装/卸载模式标记', () => {
    expect(detectSetupMode(['MOSS.exe', '--moss-installer-ui'])).toBe('install');
    expect(detectSetupMode(['MOSS.exe', '--moss-uninstaller-ui', '--moss-dir=D:\\x'])).toBe(
      'uninstall',
    );
    expect(detectSetupMode(['MOSS.exe', '--ui=gui'])).toBeNull();
  });

  test('解析 --moss-key=value（含空格/中文/等号）与无值标记', () => {
    const parsed = parseSetupArgs([
      'MOSS.exe',
      '--moss-installer-ui',
      '--moss-work-dir=C:\\Users\\赵晨旭\\AppData\\Local\\Temp\\MOSS-Install',
      '--moss-install-dir="D:\\Program Files\\MOSS"',
      '--moss-note=a=b',
      '--moss-data-locked=1',
    ]);
    expect(parsed.mode).toBe('install');
    expect(parsed.params['installer-ui']).toBe('1');
    expect(parsed.params['work-dir']).toBe('C:\\Users\\赵晨旭\\AppData\\Local\\Temp\\MOSS-Install');
    expect(parsed.params['install-dir']).toBe('D:\\Program Files\\MOSS');
    expect(parsed.params['note']).toBe('a=b');
    expect(parsed.params['data-locked']).toBe('1');
  });

  test('支持 --moss-key value 形式，且卸载标记决定模式', () => {
    const parsed = parseSetupArgs([
      'MOSS.exe',
      '--moss-uninstaller-ui',
      '--moss-dir',
      'D:\\Program Files\\MOSS',
      '--moss-delete-data',
    ]);
    expect(parsed.mode).toBe('uninstall');
    expect(parsed.params['dir']).toBe('D:\\Program Files\\MOSS');
    expect(parsed.params['delete-data']).toBe('1');
  });
});

describe('路径规范化与校验', () => {
  test('normalizeDir / displayDir 统一斜杠与结尾反斜杠', () => {
    expect(normalizeDir('  D:/Program Files//MOSS/  ')).toBe('D:\\Program Files\\MOSS');
    expect(normalizeDir('c:\\')).toBe('c:\\');
    expect(displayDir('D:\\Program Files\\MOSS')).toBe('D:\\Program Files\\MOSS\\');
    expect(displayDir('C:\\')).toBe('C:\\');
  });

  test('拒绝相对路径、盘符根与系统目录', () => {
    const base = {
      dataDir: 'C:\\Users\\tester\\.moss',
      desktop: true,
      startMenu: true,
      taskbar: true,
    };
    expect(validateInstallOptions({ ...base, installDir: 'Program Files\\MOSS' }, CTX).ok).toBe(
      false,
    );
    const root = validateInstallOptions({ ...base, installDir: 'D:\\' }, CTX);
    expect(root.ok).toBe(false);
    const win = validateInstallOptions({ ...base, installDir: 'C:\\Windows\\MOSS' }, CTX);
    expect(win.ok).toBe(false);
    const pf = validateInstallOptions({ ...base, installDir: 'C:\\Program Files' }, CTX);
    expect(pf.ok).toBe(false);
  });

  test('安装目录与数据目录不得互相包含', () => {
    const base = { desktop: true, startMenu: true, taskbar: true };
    const nestedData = validateInstallOptions(
      {
        ...base,
        installDir: 'D:\\Program Files\\MOSS',
        dataDir: 'D:\\Program Files\\MOSS\\data',
      },
      CTX,
    );
    expect(nestedData.ok).toBe(false);
    if (!nestedData.ok) expect(nestedData.field).toBe('dataDir');

    const nestedInstall = validateInstallOptions(
      {
        ...base,
        installDir: 'D:\\MOSS Data\\app',
        dataDir: 'D:\\MOSS Data',
      },
      CTX,
    );
    expect(nestedInstall.ok).toBe(false);
    if (!nestedInstall.ok) expect(nestedInstall.field).toBe('installDir');
  });

  test('数据目录锁定时强制使用锁定值', () => {
    const result = validateInstallOptions(
      {
        installDir: 'D:\\Program Files\\MOSS',
        dataDir: 'D:\\Changed\\data',
        desktop: true,
        startMenu: true,
        taskbar: true,
      },
      { ...CTX, dataLocked: true, lockedDataDir: 'C:\\Users\\tester\\.moss' },
    );
    expect(result).toEqual({
      ok: true,
      installDir: 'D:\\Program Files\\MOSS',
      dataDir: 'C:\\Users\\tester\\.moss',
    });
  });

  test('合法路径返回规范化结果', () => {
    const result = validateInstallOptions(
      {
        installDir: 'd:/Program Files/MOSS/',
        dataDir: 'D:\\MOSS Data\\',
        desktop: true,
        startMenu: true,
        taskbar: true,
      },
      CTX,
    );
    expect(result).toEqual({
      ok: true,
      installDir: 'd:\\Program Files\\MOSS',
      dataDir: 'D:\\MOSS Data',
    });
  });

  test('磁盘剩余空间按盘符计算', () => {
    const free = getFreeBytesForDir('D:\\Program Files\\MOSS', () => ({
      bsize: 4096,
      bavail: 1000,
    }));
    expect(free).toBe(4096000);
    expect(
      getFreeBytesForDir('relative', () => {
        throw new Error('should not be called');
      }),
    ).toBeNull();
  });
});

describe('进度解析', () => {
  test('解析阶段进度与错误终态', () => {
    expect(parseProgress('42|files')).toEqual({ percent: 42, stage: 'files' });
    expect(parseProgress('100|done')).toEqual({ percent: 100, stage: 'done' });
    expect(parseProgress('-1|error:close-app')).toEqual({
      percent: -1,
      stage: 'close-app',
      error: 'close-app',
    });
  });

  test('多行取最后一行，非法内容返回 null', () => {
    expect(parseProgress('10|prepare\n55|files\n')).toEqual({ percent: 55, stage: 'files' });
    expect(parseProgress('')).toBeNull();
    expect(parseProgress('abc|files')).toBeNull();
    expect(parseProgress('10|')).toBeNull();
    expect(parseProgress('10|bad stage')).toBeNull();
    expect(parseProgress('120|files')).toBeNull();
  });

  test('追加写入时容忍半截行并从后往前取最后一个合法行', () => {
    expect(parseProgress('8|extract\n20|extract\n2')).toEqual({ percent: 20, stage: 'extract' });
    expect(parseProgress('8|extract\n20|extract\n-1|error:fil')).toEqual({
      percent: 20,
      stage: 'extract',
    });
    expect(parseProgress('8|extract\n-1|error:files\n半截')).toEqual({
      percent: -1,
      stage: 'files',
      error: 'files',
    });
  });

  test('阶段文案包含“正在解压缩”而非“正在安装 MOSS”', () => {
    expect(INSTALL_STAGE_TEXT.extract).toBe('正在解压缩…');
    expect(INSTALL_STAGE_TEXT.files).toBe('正在安装应用文件…');
    expect(Object.values(INSTALL_STAGE_TEXT).some((text) => text.includes('正在安装 MOSS'))).toBe(
      false,
    );
  });

  test('运行阶段判定：运行中隐藏到托盘，取消中不再显示托盘', () => {
    expect(isRunningPhase('running')).toBe(true);
    expect(isRunningPhase('canceling')).toBe(true);
    expect(isRunningPhase('done')).toBe(false);
    expect(isRunningPhase('error')).toBe(false);
    expect(isRunningPhase('idle')).toBe(false);
    expect(shouldHideToTray('running')).toBe(true);
    expect(shouldHideToTray('canceling')).toBe(false);
    expect(shouldHideToTray('idle')).toBe(false);
  });

  test('安装开始前关闭需要二次确认，其他阶段与卸载模式不需要', () => {
    expect(shouldConfirmBeforeClose('install', 'idle')).toBe(true);
    expect(shouldConfirmBeforeClose('install', 'running')).toBe(false);
    expect(shouldConfirmBeforeClose('install', 'canceling')).toBe(false);
    expect(shouldConfirmBeforeClose('install', 'done')).toBe(false);
    expect(shouldConfirmBeforeClose('install', 'error')).toBe(false);
    expect(shouldConfirmBeforeClose('uninstall', 'idle')).toBe(false);
    expect(shouldConfirmBeforeClose('uninstall', 'running')).toBe(false);
    expect(shouldConfirmBeforeClose('uninstall', 'done')).toBe(false);
  });

  test('终态与可重试错误判定', () => {
    expect(isTerminalProgress({ percent: 100, stage: 'done' })).toBe(true);
    expect(isTerminalProgress({ percent: 42, stage: 'files' })).toBe(false);
    expect(isTerminalProgress({ percent: -1, stage: 'files', error: 'files' })).toBe(true);
    expect(isRetryableError('close-app')).toBe(true);
    expect(isRetryableError('files')).toBe(true);
    expect(isRetryableError('unknown')).toBe(true);
    expect(isRetryableError(undefined)).toBe(false);
    expect(isRetryableError('not-a-code')).toBe(false);
  });
});

describe('安装窗口自适应尺寸', () => {
  test('1080p 工作区与参考图占比一致', () => {
    const m = computeUiMetrics(1920, 1040);
    expect(m.width).toBeGreaterThanOrEqual(725);
    expect(m.width).toBeLessThanOrEqual(727);
    expect(m.height).toBeGreaterThanOrEqual(536);
    expect(m.height).toBeLessThanOrEqual(538);
    expect(Math.abs(m.zoom - 1)).toBeLessThanOrEqual(0.005);
  });

  test('小屏按最小缩放保护可读性，紧凑视口仍可容纳布局', () => {
    const m = computeUiMetrics(1366, 728);
    expect(m.width).toBe(523);
    expect(m.height).toBe(387);
    expect(m.zoom).toBe(0.86);
    const small = computeUiMetrics(1024, 728);
    expect(small.width).toBe(523);
    expect(small.height).toBe(387);
    expect(small.zoom).toBe(0.86);
  });

  test('大屏等比放大且不超过工作区', () => {
    const qhd = computeUiMetrics(2560, 1400);
    expect(qhd.width).toBeGreaterThanOrEqual(967);
    expect(qhd.width).toBeLessThanOrEqual(969);
    expect(qhd.height).toBeGreaterThanOrEqual(715);
    expect(qhd.height).toBeLessThanOrEqual(717);
    expect(Math.abs(qhd.zoom - 1.3326)).toBeLessThanOrEqual(0.005);

    const uhd = computeUiMetrics(3840, 2080);
    expect(uhd.width).toBeGreaterThanOrEqual(1450);
    expect(uhd.width).toBeLessThanOrEqual(1452);
    expect(uhd.zoom).toBeLessThanOrEqual(2);
    expect(uhd.width).toBeLessThan(3840);
    expect(uhd.height).toBeLessThan(2080);
  });

  test('异常工作区回退默认尺寸', () => {
    const fallback = computeUiMetrics(0, -1);
    expect(fallback.width).toBeGreaterThan(500);
    expect(fallback.height).toBeGreaterThan(400);
  });
});

describe('worker 参数构造', () => {
  test('安装 worker 参数包含全部选项与路径', () => {
    const args = buildInstallWorkerArgs({
      workDir: 'C:\\Temp\\MOSS-Install-1234',
      installDir: 'D:\\Program Files\\MOSS',
      dataDir: 'D:\\MOSS Data',
      shortcuts: { desktop: true, startMenu: false, taskbar: true },
      progressFile: 'C:\\Temp\\MOSS-Install-1234\\progress.txt',
      uiPid: 1234,
      uiDir: 'C:\\Temp\\MOSS-Install-1234\\ui',
    });
    expect(args).toContain('/S');
    expect(args).toContain('--moss-worker');
    expect(args).toContain('--moss-work-dir=C:\\Temp\\MOSS-Install-1234');
    expect(args).not.toContain('--moss-stage=C:\\Temp\\MOSS-Install-1234\\stage');
    expect(args.some((arg) => arg.startsWith('--moss-stage'))).toBe(false);
    expect(args).toContain('--moss-dir=D:\\Program Files\\MOSS');
    expect(args).toContain('--moss-data-dir=D:\\MOSS Data');
    expect(args).toContain('--moss-desktop=1');
    expect(args).toContain('--moss-startmenu=0');
    expect(args).toContain('--moss-taskbar=1');
    expect(args).toContain('--moss-progress=C:\\Temp\\MOSS-Install-1234\\progress.txt');
    expect(args).toContain('--moss-ui-pid=1234');
    expect(args).toContain('--moss-ui-dir=C:\\Temp\\MOSS-Install-1234\\ui');
  });

  test('卸载 worker 参数按需携带删除数据标记与 PID 文件', () => {
    const base = {
      progressFile: 'C:\\Temp\\MOSS-Uninstall-UI-123\\progress.txt',
      uiPid: 4321,
      uiDir: 'C:\\Temp\\MOSS-Uninstall-UI-123',
      pidFile: 'C:\\Temp\\MOSS-Uninstall-UI-123\\uninstall-worker.pid',
    };
    const keep = buildUninstallWorkerArgs({ ...base, deleteData: false });
    expect(keep).toContain('/S');
    expect(keep).toContain('--moss-uninstall-worker');
    expect(keep).toContain('--moss-pid-file=C:\\Temp\\MOSS-Uninstall-UI-123\\uninstall-worker.pid');
    expect(keep).not.toContain('--moss-delete-data');
    const wipe = buildUninstallWorkerArgs({ ...base, deleteData: true });
    expect(wipe).toContain('--moss-delete-data');
  });

  test('安装 worker 参数可携带 prefetch 应用主体归档路径', () => {
    const args = buildInstallWorkerArgs({
      workDir: 'C:\\Temp\\MOSS-Install-1234',
      installDir: 'D:\\Program Files\\MOSS',
      dataDir: 'D:\\MOSS Data',
      shortcuts: { desktop: true, startMenu: true, taskbar: true },
      progressFile: 'C:\\Temp\\MOSS-Install-1234\\progress.txt',
      uiPid: 1234,
      uiDir: 'C:\\Temp\\MOSS-Install-1234\\ui',
      payloadPath: 'C:\\Temp\\MOSS-Install-1234\\payload.7z',
    });
    expect(args).toContain('--moss-payload=C:\\Temp\\MOSS-Install-1234\\payload.7z');
  });

  test('取消安装清理参数包含工作目录、安装目录与 touched 标记', () => {
    expect(
      buildCleanupArgs({
        workDir: 'C:\\Temp\\MOSS-Install',
        installDir: 'D:\\Program Files\\MOSS',
        touched: true,
      }),
    ).toEqual([
      '/S',
      '--moss-cleanup',
      '--moss-work-dir=C:\\Temp\\MOSS-Install',
      '--moss-dir=D:\\Program Files\\MOSS',
      '--moss-touched=1',
    ]);
    expect(
      buildCleanupArgs({
        workDir: 'C:\\Temp\\MOSS-Install',
        installDir: 'D:\\Program Files\\MOSS',
        touched: false,
      }),
    ).toContain('--moss-touched=0');
  });
});

describe('磁盘空间、payload 与安装结果校验', () => {
  const statfsOf = (freeBytes: number) => () => ({
    bsize: 4096,
    bavail: Math.floor(freeBytes / 4096),
  });

  test('同盘合并计算安装与临时空间需求', () => {
    const need = REQUIRED_INSTALL_BYTES + TEMP_REQUIRED_BYTES;
    expect(
      checkDiskSpace(
        'C:\\Program Files\\MOSS',
        'C:\\Users\\t\\AppData\\Local\\Temp',
        statfsOf(need),
      ).ok,
    ).toBe(true);
    const tight = checkDiskSpace(
      'C:\\Program Files\\MOSS',
      'C:\\Users\\t\\AppData\\Local\\Temp',
      statfsOf(need - 1),
    );
    expect(tight.ok).toBe(false);
    if (!tight.ok) expect(tight.message).toContain('目标磁盘可用空间不足');
  });

  test('异盘分别检查目标盘与临时盘', () => {
    const ample = REQUIRED_INSTALL_BYTES + TEMP_REQUIRED_BYTES + 4096;
    const freeByDrive = (drive: string, bytes: number) => (p: string) => {
      const value = p.toLowerCase().startsWith(drive.toLowerCase()) ? bytes : ample;
      return { bsize: 4096, bavail: Math.floor(value / 4096) };
    };
    expect(
      checkDiskSpace(
        'D:\\Program Files\\MOSS',
        'C:\\Users\\t\\AppData\\Local\\Temp',
        freeByDrive('D:', REQUIRED_INSTALL_BYTES + 1024),
      ).ok,
    ).toBe(true);
    const tempTight = checkDiskSpace(
      'D:\\Program Files\\MOSS',
      'C:\\Users\\t\\AppData\\Local\\Temp',
      freeByDrive('C:', TEMP_REQUIRED_BYTES - 4096),
    );
    expect(tempTight.ok).toBe(false);
    if (!tempTight.ok) expect(tempTight.message).toContain('系统临时目录');
  });

  test('statfs 异常时跳过检查', () => {
    expect(
      checkDiskSpace('D:\\MOSS', 'C:\\Temp', () => {
        throw new Error('no drive');
      }).ok,
    ).toBe(true);
  });

  test('解析 payload.ready 字节数', () => {
    expect(parsePayloadReady('103809024')).toBe(103809024);
    expect(parsePayloadReady(' 42\n')).toBe(42);
    expect(parsePayloadReady('')).toBeNull();
    expect(parsePayloadReady('0')).toBeNull();
    expect(parsePayloadReady('-1')).toBeNull();
    expect(parsePayloadReady('abc')).toBeNull();
  });

  test('校验安装目录关键文件', () => {
    const files = new Set([
      'D:\\Program Files\\MOSS\\MOSS.exe',
      'D:\\Program Files\\MOSS\\resources\\app.asar',
      'D:\\Program Files\\MOSS\\resources\\moss\\dist\\main.js',
      'D:\\Program Files\\MOSS\\Uninstall MOSS.exe',
    ]);
    expect(verifyInstallDirFiles('D:\\Program Files\\MOSS', (p) => files.has(p))).toBe(true);
    files.delete('D:\\Program Files\\MOSS\\Uninstall MOSS.exe');
    expect(verifyInstallDirFiles('D:\\Program Files\\MOSS', (p) => files.has(p))).toBe(false);
  });
});
