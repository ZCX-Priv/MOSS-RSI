// electron/gui/tray.ts
// 托盘：常驻后台、显示主界面、打开 WebUI、重启内核、命令行修复与退出。

import { existsSync } from 'node:fs';

import { Menu, nativeImage, Tray } from 'electron';

import type { GuiPaths } from './paths';

interface TrayActions {
  show: () => void;
  openWebUI: () => void;
  restartBackend: () => void;
  registerCli: () => void;
  quit: () => void;
}

function resolveTrayIcon(paths: GuiPaths): string | null {
  const candidates =
    process.platform === 'darwin'
      ? [
          `${paths.assetDir}/trayTemplate@2x.png`,
          `${paths.assetDir}/trayTemplate.png`,
          `${paths.assetDir}/tray-32.png`,
        ]
      : [`${paths.assetDir}/tray-32.png`, `${paths.assetDir}/icon.png`];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function createGuiTray(paths: GuiPaths, actions: TrayActions): Tray | null {
  const iconPath = resolveTrayIcon(paths);
  if (!iconPath) {
    console.warn('[moss-gui] tray icon not found, tray disabled');
    return null;
  }

  const image = nativeImage.createFromPath(iconPath);
  if (process.platform === 'darwin' && iconPath.includes('trayTemplate')) {
    image.setTemplateImage(true);
  }
  const tray = new Tray(image);
  tray.setToolTip('MOSS');

  const menu = Menu.buildFromTemplate([
    { label: '显示主界面', click: actions.show },
    { label: '打开 WebUI', click: actions.openWebUI },
    { type: 'separator' },
    { label: '重启内核', click: actions.restartBackend },
    { label: '安装 / 修复命令行工具', click: actions.registerCli },
    { type: 'separator' },
    { label: '退出 MOSS', click: actions.quit },
  ]);
  tray.setContextMenu(menu);

  if (process.platform !== 'darwin') {
    tray.on('click', actions.show);
    tray.on('double-click', actions.show);
  }

  return tray;
}
