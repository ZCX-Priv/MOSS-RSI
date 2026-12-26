// UI/TUI/src/ink/instances.ts
// 存储 Ink 的所有实例（instance.js），以确保连续的 render() 调用
// 使用同一个 Ink 实例，不要创建新实例
//
// 此映射必须存储在单独文件中，因为 render.js 会创建实例，
// 但 instance.js 应在卸载时从映射中删除自身

import type { Ink } from './ink';

/**
 * 按输出流键控的活动 Ink 实例，使连续的 render() 调用复用同一流的实例，
 * 而不是新建实例。放在独立模块中：render.js 创建实例，
 * 而 instance.js 在卸载时删除自己的条目。
 */
const instances = new Map<NodeJS.WriteStream, Ink>();
export { instances };
