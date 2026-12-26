// UI/TUI/src/lib/package-root.ts
/**
 * 为 `@moss/tui` 提供与目录深度无关的包根解析。
 *
 * 模块会因执行布局不同而位于不同深度：
 * - 源码 / `tsx`：          `src/...`
 * - 编译后的 TypeScript：   `lib/types/...`
 * - 打包后的 ESM 运行时：   `lib/bundle/...` 和 `lib/bundle/chunks/...`
 *
 * 向上查找到所属包清单，可避免硬编码的 `../`
 * 深度阶梯在模块被打包进共享 chunk 时悄无声息地失效。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_NAME = '@moss/tui';
const MAX_ASCENT = 6;

/**
 * 从 `fromUrl`（默认为本模块的 URL）开始定位其所属的
 * `@moss/tui` 包根目录。在 {@link MAX_ASCENT} 层父目录内找不到
 * 匹配的 `package.json` 时返回 `undefined`。
 */
export function findPackageRoot(fromUrl: string | URL = import.meta.url): string | undefined {
  let current = dirname(fileURLToPath(fromUrl));
  for (let depth = 0; depth <= MAX_ASCENT; depth++) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(current, 'package.json'), 'utf8'));
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        (parsed as { name?: unknown }).name === PACKAGE_NAME
      ) {
        return current;
      }
    } catch {
      // Missing or unreadable manifest at this level; keep ascending.
    }
    const parent = resolve(current, '..');
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}
