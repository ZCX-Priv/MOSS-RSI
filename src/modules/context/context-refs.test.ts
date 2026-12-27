// src/modules/context/context-refs.test.ts
// 稳定 refs：分配 / 不复用 / 区间解析 / 旧会话补齐。

import { describe, expect, it } from 'bun:test';

import {
  createRefTagStripper,
  ensureMessageRefs,
  formatRef,
  latestRef,
  parseRef,
  parseRefRange,
  resolveRefRange,
  stripRefTags,
} from './context-refs';
import type { ContextMessage, ContextSessionLike } from './types';

function session(count: number): ContextSessionLike {
  const messages: ContextMessage[] = [];
  for (let i = 0; i < count; i++) {
    messages.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `msg ${i}` });
  }
  return { id: 's1', messages, updatedAt: new Date().toISOString() };
}

describe('context refs', () => {
  it('惰性分配 m00001…；已有序号单调递增不复用', () => {
    const s = session(3);
    expect(ensureMessageRefs(s)).toBe(true);
    expect(s.messages.map((m) => m.ref)).toEqual(['m00001', 'm00002', 'm00003']);
    expect(s.contextRefSeq).toBe(3);
    // 再次调用无变更
    expect(ensureMessageRefs(s)).toBe(false);
    // 删除中间一条后新增消息：新 ref 继续递增
    s.messages.splice(1, 1);
    s.messages.push({ role: 'user', content: 'new' });
    ensureMessageRefs(s);
    expect(s.messages[s.messages.length - 1].ref).toBe('m00004');
  });

  it('formatRef/parseRef 往返', () => {
    expect(formatRef(12)).toBe('m00012');
    expect(parseRef('m00012')).toBe(12);
    expect(parseRef('b1')).toBeNull();
    expect(parseRef('m-1')).toBeNull();
  });

  it('parseRefRange 支持单条与区间（自动排序）', () => {
    expect(parseRefRange('m00012')).toEqual({ start: 'm00012', end: 'm00012' });
    expect(parseRefRange('m00012-m00040')).toEqual({ start: 'm00012', end: 'm00040' });
    expect(parseRefRange('m00040~m00012')).toEqual({ start: 'm00012', end: 'm00040' });
    expect(parseRefRange('m00012..m00040')).toEqual({ start: 'm00012', end: 'm00040' });
    expect(parseRefRange('garbage')).toBeNull();
  });

  it('resolveRefRange 返回连续消息与 refs', () => {
    const s = session(5);
    ensureMessageRefs(s);
    const r = resolveRefRange(s, 'm00002', 'm00004');
    expect(r).not.toBeNull();
    expect(r!.startIndex).toBe(1);
    expect(r!.endIndex).toBe(3);
    expect(r!.refs).toEqual(['m00002', 'm00003', 'm00004']);
    expect(latestRef(s)).toBe('m00005');
  });
});

describe('ref 标签剥离', () => {
  it('stripRefTags：行首 / 重复 / 句中 / 换行', () => {
    expect(stripRefTags('[m00079] 作业要求')).toBe('作业要求');
    expect(stripRefTags('[m00087] [m00087] 脚本已写好')).toBe('脚本已写好');
    expect(stripRefTags('根据 [m00012] 的内容')).toBe('根据 的内容');
    // 只删水平空白，不吃换行
    expect(stripRefTags('[m00001]\n正文')).toBe('\n正文');
    expect(stripRefTags('no tag')).toBe('no tag');
    expect(stripRefTags('')).toBe('');
  });

  it('stripRefTags 不误伤 markdown 链接文本', () => {
    expect(stripRefTags('[m12345](https://example.com)')).toBe('[m12345](https://example.com)');
  });

  it('createRefTagStripper：标签跨分片', () => {
    const s = createRefTagStripper();
    expect(s.push('[m0')).toBe('');
    expect(s.push('0079] 正文')).toBe('正文');
    expect(s.flush()).toBe('');
  });

  it('createRefTagStripper：尾部非标签前缀 flush 不吞字', () => {
    const s = createRefTagStripper();
    expect(s.push('abc [m')).toBe('abc ');
    expect(s.flush()).toBe('[m');
  });

  it('createRefTagStripper：连续多个标签 + 后续分片', () => {
    const s = createRefTagStripper();
    expect(s.push('[m00087] ')).toBe('');
    expect(s.push('[m00087] 脚本')).toBe('脚本');
    expect(s.push('已写好')).toBe('已写好');
    expect(s.flush()).toBe('');
  });

  it('createRefTagStripper：超过 7 位数字不是 ref，不暂存不删除', () => {
    const s = createRefTagStripper();
    expect(s.push('[m12345678]')).toBe('[m12345678]');
    expect(s.flush()).toBe('');
  });
});
