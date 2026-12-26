// UI/WebUI/src/api/base.ts
// 前后端分离接线：API 基址与事件通道地址。
// VITE_MOSS_API_BASE 约定为服务器 origin（如 http://127.0.0.1:7766），为空时保持同源。

const rawBase = import.meta.env.VITE_MOSS_API_BASE as string | undefined;

const API_BASE = (rawBase ?? '').trim().replace(/\/+$/, '');

/** 拼接 REST 地址；同源模式返回原 path。 */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

/** 事件通道地址：跨源时取 API_BASE 的 host，同源时取当前页面 host。 */
export function eventsUrl(): string {
  if (API_BASE) {
    const url = new URL(API_BASE);
    const protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${url.host}/ws`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}
