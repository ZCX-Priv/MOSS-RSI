// src/modules/context/tool-results.test.ts
// 工具结果字节硬上限：超出落盘 + 头尾占位；UTF-8 边界安全。

import { describe, expect, it } from 'bun:test';

import { buildClampedToolResult, sliceUtf8Head, sliceUtf8Tail } from './tool-results';

describe('tool result clamp', () => {
  it('未超限原样返回', () => {
    const r = buildClampedToolResult('hello', 1024);
    expect(r.clamped).toBe(false);
    expect(r.text).toBe('hello');
  });

  it('超限截断：保留头尾 + 落盘路径 + 原始统计', () => {
    const text = `${'a'.repeat(120_000)}${'中'.repeat(60_000)}${'b'.repeat(60_000)}`;
    const r = buildClampedToolResult(text, 200 * 1024, 'C:/tmp/full.txt');
    expect(r.clamped).toBe(true);
    expect(r.originalChars).toBe(text.length);
    expect(r.text).toContain('C:/tmp/full.txt');
    expect(r.text).toContain('工具结果过大');
    expect(Buffer.byteLength(r.text, 'utf8')).toBeLessThanOrEqual(220 * 1024);
    expect(r.text.startsWith('a')).toBe(true);
    expect(r.text.trimEnd().endsWith('b')).toBe(true);
  });

  it('UTF-8 边界不切坏多字节字符', () => {
    const text = '中文中文中文中文';
    const head = sliceUtf8Head(text, 7); // 7 字节：回退到 2 个完整汉字
    expect(head).toBe('中文');
    const tail = sliceUtf8Tail(text, 7);
    expect(tail).toBe('中文');
  });

  it('maxBytes=0 视为不限制', () => {
    const r = buildClampedToolResult('abc', 0);
    expect(r.clamped).toBe(false);
  });
});
