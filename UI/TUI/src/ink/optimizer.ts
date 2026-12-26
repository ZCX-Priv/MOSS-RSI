// UI/TUI/src/ink/optimizer.ts
import type { Diff } from './frame';

/**
 * 通过单次遍历应用所有优化规则来优化 diff。
 * 这会减少需要写入终端的 patch 数量。
 *
 * 应用的规则：
 * - 移除空的 stdout patch
 * - 合并连续的 cursorMove patch
 * - 移除无操作的 cursorMove (0,0) patch
 * - 拼接相邻的样式 patch（过渡 diff——两者都不能丢）
 * - 去重连续且 URI 相同的超链接
 * - 抵消光标隐藏/显示对
 * - 移除 count 为 0 的 clear patch
 * @param diff - 帧 diff 产生的 patch 列表。
 * @returns 优化后的 patch 列表，已移除无操作并合并相邻 patch。
 */
export function optimize(diff: Diff): Diff {
  if (diff.length <= 1) {
    return diff;
  }

  const result: Diff = [];
  let len = 0;

  for (const patch of diff) {
    const type = patch.type;

    // 跳过空操作
    if (type === 'stdout') {
      if (patch.content === '') continue;
    } else if (type === 'cursorMove') {
      if (patch.x === 0 && patch.y === 0) continue;
    } else if (type === 'clear') {
      if (patch.count === 0) continue;
    }

    // 尝试与上一个补丁合并
    if (len > 0) {
      const lastIdx = len - 1;
      const last = result[lastIdx]!;
      const lastType = last.type;

      // 合并连续的 cursorMove
      if (type === 'cursorMove' && lastType === 'cursorMove') {
        result[lastIdx] = {
          type: 'cursorMove',
          x: last.x + patch.x,
          y: last.y + patch.y,
        };
        continue;
      }

      // 合并连续的 cursorTo（只有最后一个有效）
      if (type === 'cursorTo' && lastType === 'cursorTo') {
        result[lastIdx] = patch;
        continue;
      }

      // 连接相邻的样式补丁。styleStr 是过渡差异
      // （由 diffAnsiCodes(from, to) 计算），而不是 setter — 丢弃
      // 第一个只有在其余撤销码是……的子集时才可靠
      // 第二个的，这并不保证。例如 [\e[49m, \e[2m]：丢弃
      // 背景重置会通过 BCE 将其泄漏到下一个 \e[2J/\e[2K。
      if (type === 'styleStr' && lastType === 'styleStr') {
        result[lastIdx] = { type: 'styleStr', str: last.str + patch.str };
        continue;
      }

      // 对超链接去重
      if (type === 'hyperlink' && lastType === 'hyperlink' && patch.uri === last.uri) {
        continue;
      }

      // 取消光标隐藏/显示对
      if (
        (type === 'cursorShow' && lastType === 'cursorHide') ||
        (type === 'cursorHide' && lastType === 'cursorShow')
      ) {
        result.pop();
        len--;
        continue;
      }
    }

    result.push(patch);
    len++;
  }

  return result;
}
