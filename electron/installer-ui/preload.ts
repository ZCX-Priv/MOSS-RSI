// electron/installer-ui/preload.ts
// 安装/卸载界面渲染进程桥：只暴露白名单 IPC，不暴露 ipcRenderer 本体。

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

import type {
  BootstrapInfo,
  FinishedPayload,
  ProgressPayload,
  StartInstallRequest,
  StartInstallResponse,
  StartUninstallRequest,
  StartUninstallResponse,
} from './core';

type Unsubscribe = () => void;

function subscribe<T>(channel: string, handler: (payload: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: unknown): void => {
    try {
      handler(payload as T);
    } catch (err) {
      console.error(`[moss-setup] ${channel} handler error:`, err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api = {
  bootstrap: (): Promise<BootstrapInfo> => ipcRenderer.invoke('moss-setup:bootstrap'),
  pickFolder: (kind: 'install' | 'data', current: string): Promise<string | null> =>
    ipcRenderer.invoke('moss-setup:pick-folder', kind, current),
  startInstall: (request: StartInstallRequest): Promise<StartInstallResponse> =>
    ipcRenderer.invoke('moss-setup:start-install', request),
  startUninstall: (request: StartUninstallRequest): Promise<StartUninstallResponse> =>
    ipcRenderer.invoke('moss-setup:start-uninstall', request),
  launchApp: (): Promise<boolean> => ipcRenderer.invoke('moss-setup:launch-app'),
  closeWindow: (): void => {
    ipcRenderer.send('moss-setup:close');
  },
  confirmClose: (): void => {
    ipcRenderer.send('moss-setup:confirm-close');
  },
  cancelRun: (): void => {
    ipcRenderer.send('moss-setup:cancel');
  },
  onProgress: (handler: (payload: ProgressPayload) => void): Unsubscribe =>
    subscribe<ProgressPayload>('moss-setup:progress', handler),
  onFinished: (handler: (payload: FinishedPayload) => void): Unsubscribe =>
    subscribe<FinishedPayload>('moss-setup:finished', handler),
  onBusyNotice: (handler: (message: string) => void): Unsubscribe =>
    subscribe<string>('moss-setup:busy-notice', handler),
  onCloseConfirmRequest: (handler: () => void): Unsubscribe =>
    subscribe<null>('moss-setup:request-close-confirm', () => handler()),
  onCancelConfirmRequest: (handler: () => void): Unsubscribe =>
    subscribe<null>('moss-setup:request-cancel-confirm', () => handler()),
};

contextBridge.exposeInMainWorld('mossSetup', api);

export type MossSetupApi = typeof api;
