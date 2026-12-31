// electron/entry.cjs
// Electron 主进程入口分发器：
// - --moss-installer-ui / --moss-uninstaller-ui：加载安装/卸载自绘界面主进程；
// - 其余情况：加载 MOSS 应用主进程（app-main.cjs）。
// 该文件由 scripts/build-electron.mjs 原样复制为 electron-dist/main.cjs。
// 注意：打包态 process.argv = [MOSS.exe, ...args]，开发态 = [electron.exe, appPath, ...args]，
// 因此必须从索引 1 开始扫描（不能 slice(2)，否则会漏掉打包态第一个参数）。

const args = process.argv.slice(1);
const isSetupUi = args.some(
  (arg) => arg === '--moss-installer-ui' || arg.startsWith('--moss-installer-ui='),
);
const isUninstallUi = args.some(
  (arg) => arg === '--moss-uninstaller-ui' || arg.startsWith('--moss-uninstaller-ui='),
);

if (isSetupUi || isUninstallUi) {
  require('./installer-ui-main.cjs');
} else {
  require('./app-main.cjs');
}
