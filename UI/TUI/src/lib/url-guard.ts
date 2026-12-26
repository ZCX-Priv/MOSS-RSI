// UI/TUI/src/lib/url-guard.ts
import { fileUrlToPath, parseFileLinkUrl } from './file-target';

/**
 * 通过点击操作离开 TUI 的 URL 的安全门控。
 *
 * 链接目标源自模型输出（提示注入可塑造它们）、插件渲染的文本和文件内容。
 * 将任意 scheme 交给 OS 处理程序（`xdg-open` / `open` / cmd `start`）
 * 会让这些内容启动已注册的协议处理程序——`ssh:`、自定义 IM 处理程序、
 * 任何已安装的东西。只有 http(s) 和 TUI 自身的文件链接形式可以到达 OS；
 * 其他一切在此丢弃。
 */
type OpenTargetClassification =
  { kind: 'file-actions'; path: string } | { kind: 'external' } | { kind: 'rejected' };

const EXTERNAL_SCHEME = /^https?:\/\//i;

/**
 * 对被点击的链接目标进行分类。沿用此前 handleOpenTarget 的
 * 分发顺序（moss-file: 和 file: 仍走文件操作
 * 菜单），最后兜底分支则从“打开任意内容”收窄为
 * “仅打开 http(s)”。
 * @param url - 被点击的链接目标。
 * @returns 点击处理程序应当执行的动作。
 */
export function classifyOpenTarget(url: string): OpenTargetClassification {
  const fileLink = parseFileLinkUrl(url);
  if (fileLink !== undefined) return { kind: 'file-actions', path: fileLink };
  const filePath = fileUrlToPath(url);
  if (filePath !== undefined) return { kind: 'file-actions', path: filePath };
  if (EXTERNAL_SCHEME.test(url)) return { kind: 'external' };
  return { kind: 'rejected' };
}
