// UI/ServerUI/src/lib/clipboard.ts
// 剪贴板复制：Electron preload 优先，其次 async Clipboard API，最后 execCommand 兜底。

import { serverUiBridge } from '../bridge/server-ui-bridge';

function copyViaExecCommand(text: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;outline:none;box-shadow:none;background:transparent;opacity:0;';
  document.body.appendChild(textarea);
  let ok = false;
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    textarea.remove();
  }
  return ok;
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (serverUiBridge) {
    try {
      const ok = await serverUiBridge.copyText(text);
      if (ok) return true;
    } catch {
      // 回退 Web 剪贴板
    }
  }
  if (
    typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    navigator.clipboard?.writeText
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退 execCommand
    }
  }
  try {
    return copyViaExecCommand(text);
  } catch {
    return false;
  }
}
