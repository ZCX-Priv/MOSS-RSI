// scripts/lib/build-progress.test.mjs
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { BuildProgress, formatPercent } from './build-progress.mjs';

const STAGES = [
  { id: 'a', label: 'A', weight: 1 },
  { id: 'b', label: 'B', weight: 3 },
];

let originalWrite;
let output;
let originalPlain;

beforeEach(() => {
  originalWrite = process.stdout.write;
  output = [];
  process.stdout.write = (chunk) => {
    output.push(String(chunk));
    return true;
  };
  originalPlain = process.env.MOSS_BUILD_PLAIN;
  process.env.MOSS_BUILD_PLAIN = '1';
});

afterEach(() => {
  process.stdout.write = originalWrite;
  if (originalPlain === undefined) delete process.env.MOSS_BUILD_PLAIN;
  else process.env.MOSS_BUILD_PLAIN = originalPlain;
});

describe('formatPercent', () => {
  test('固定输出一位小数并做范围钳制', () => {
    expect(formatPercent(0)).toBe('0.0%');
    expect(formatPercent(493)).toBe('49.3%');
    expect(formatPercent(1000)).toBe('100.0%');
    expect(formatPercent(1234)).toBe('100.0%');
    expect(formatPercent(-5)).toBe('0.0%');
  });
});

describe('BuildProgress 0.1% 计算', () => {
  test('按权重汇总活跃阶段与已完成阶段', () => {
    const p = new BuildProgress(STAGES);
    p.begin('a');
    p.begin('b');
    expect(p.percentTenths()).toBe(0);

    p.setFraction('a', 0.5);
    expect(p.percentTenths()).toBe(125);
    expect(p.percent()).toBe(12.5);

    p.setFraction('b', 0.5);
    expect(p.percentTenths()).toBe(500);

    // 单阶段进度单调不减
    p.setFraction('a', 0.2);
    expect(p.percentTenths()).toBe(500);

    p.finish('a', 1000);
    expect(p.percentTenths()).toBe(625);
    expect(p.percent()).toBe(62.5);
    expect(output.join('')).toContain('✓ A (1.0s) [62.5%]');

    p.finish('b', 1000);
    expect(p.percentTenths()).toBe(1000);
    expect(p.percent()).toBe(100);
  });

  test('0.1% 量化与全局单调保护', () => {
    const stages = [
      { id: 'a', label: 'A', weight: 1 },
      { id: 'b', label: 'B', weight: 1 },
    ];
    const p = new BuildProgress(stages);
    p.begin('a');
    p.begin('b');
    p.setFraction('a', 0.1234);
    expect(p.percentTenths()).toBe(62); // (123 + 0) / 2 = 61.5 -> 62
    p.finish('a', 0);
    expect(p.percentTenths()).toBe(500);
    // b 还未推进时总进度不得低于此前已展示值
    const before = p.percentTenths();
    p.begin('c');
    expect(p.percentTenths()).toBeGreaterThanOrEqual(before);
  });

  test('未知阶段与非法数值不会抛错', () => {
    const p = new BuildProgress(STAGES);
    p.setFraction('missing', 0.5);
    p.setTenths('missing', 500);
    p.setLabel('missing', 'X');
    p.begin('a');
    p.setFraction('a', Number.NaN);
    expect(p.percentTenths()).toBe(0);
    p.finish('missing', 10);
    expect(p.percentTenths()).toBe(0);
  });
});
