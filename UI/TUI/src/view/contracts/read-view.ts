// UI/TUI/src/view/contracts/read-view.ts
/** 分离的进程内读取投影。可执行叶子受保护，不序列化。 */

/**
 * 通道归约实时事件时行是可变的，但面向渲染器的快照不可变。归约器在行变化时
 * 标记该行，使后续读取可以从前一修订中保留所有未触碰的不可变行。
 */
const dirtyRevisions = new WeakMap<object, number>();
/**
 * 投影品牌用于区分惰性不可变数据与包含可执行叶子的图。
 * 外层能力可以复用前者，但必须遍历后者，
 * 使其自身的生命周期围栏包裹每个被保留的回调。
 */
const projectedValues = new WeakMap<object, boolean>();
let nextDirtyRevision = 1;

export function markChannelReadDirty(value: object): void {
  dirtyRevisions.set(value, nextDirtyRevision++);
}

/** 行及其分离快照共享此 token，而不会互相保留引用。 */
const rowIdentities = new WeakMap<object, object>();

export function transcriptRowIdentity(row: object): object {
  let identity = rowIdentities.get(row);
  if (identity === undefined) {
    identity = {};
    rowIdentities.set(row, identity);
  }
  return identity;
}
