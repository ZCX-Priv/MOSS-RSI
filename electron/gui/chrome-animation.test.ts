// electron/gui/chrome-animation.test.ts
import { describe, expect, test } from 'bun:test';

import {
  computeOverlaySymbolDelayMs,
  easeInOut,
  formatHexRgb,
  interpolateHexColor,
  invertEaseInOut,
  parseHexRgb,
} from './chrome-animation';

describe('chrome-animation 原生控制栏颜色补间', () => {
  test('parseHexRgb 仅接受 #rrggbb', () => {
    expect(parseHexRgb('#fafafa')).toEqual({ r: 250, g: 250, b: 250 });
    expect(parseHexRgb('#171717')).toEqual({ r: 23, g: 23, b: 23 });
    expect(parseHexRgb('#ABC123')).toEqual({ r: 171, g: 193, b: 35 });
    expect(parseHexRgb('#fff')).toBeNull();
    expect(parseHexRgb('rgb(0,0,0)')).toBeNull();
    expect(parseHexRgb('')).toBeNull();
  });

  test('interpolateHexColor 端点与中点插值正确', () => {
    expect(interpolateHexColor('#fafafa', '#171717', 0)).toBe('#fafafa');
    expect(interpolateHexColor('#fafafa', '#171717', 1)).toBe('#171717');
    expect(interpolateHexColor('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(interpolateHexColor('#000000', '#ffffff', 0.25)).toBe('#404040');
    // progress 越界时钳制
    expect(interpolateHexColor('#000000', '#101010', -1)).toBe('#000000');
    expect(interpolateHexColor('#000000', '#101010', 2)).toBe('#101010');
    // 任一端非法时退化到另一端
    expect(interpolateHexColor('not-a-color', '#101010', 0.5)).toBe('#101010');
    expect(interpolateHexColor('#101010', 'oops', 0.5)).toBe('#101010');
  });

  test('formatHexRgb 输出小写 #rrggbb 并钳制越界通道', () => {
    expect(formatHexRgb({ r: 0, g: 15, b: 255 })).toBe('#000fff');
    expect(formatHexRgb({ r: -10, g: 300, b: 127.6 })).toBe('#00ff80');
  });

  test('easeInOut 端点、中点、对称性与单调性', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5, 6);
    // 钳制
    expect(easeInOut(-0.5)).toBe(0);
    expect(easeInOut(1.5)).toBe(1);
    // 曲线对称：f(p) + f(1-p) = 1
    for (const p of [0.1, 0.25, 0.33, 0.75, 0.9]) {
      expect(easeInOut(p) + easeInOut(1 - p)).toBeCloseTo(1, 5);
    }
    // 单调递增，且缓入阶段慢于线性、缓出阶段快于线性
    let prev = 0;
    for (let i = 1; i <= 100; i += 1) {
      const value = easeInOut(i / 100);
      expect(value).toBeGreaterThanOrEqual(prev);
      prev = value;
    }
    expect(easeInOut(0.25)).toBeLessThan(0.25);
    expect(easeInOut(0.75)).toBeGreaterThan(0.75);
    expect(easeInOut(0.25)).toBeCloseTo(0.1292, 3);
  });

  test('invertEaseInOut 为 easeInOut 的逆函数', () => {
    expect(invertEaseInOut(0)).toBe(0);
    expect(invertEaseInOut(1)).toBe(1);
    expect(invertEaseInOut(0.5)).toBeCloseTo(0.5, 6);
    expect(invertEaseInOut(-1)).toBe(0);
    expect(invertEaseInOut(2)).toBe(1);
    for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      expect(invertEaseInOut(easeInOut(t))).toBeCloseTo(t, 5);
    }
  });

  test('computeOverlaySymbolDelayMs 按距离占比反缓动计算切换时机', () => {
    // 圆心在左下角、半径刚好到右上角目标：比例为 1，延迟等于时长
    expect(
      computeOverlaySymbolDelayMs({
        durationMs: 500,
        originX: 0,
        originY: 2,
        radius: 2,
        targetX: 0,
        targetY: 0,
      }),
    ).toBeCloseTo(500, 5);
    // 原点即目标：立即切换
    expect(
      computeOverlaySymbolDelayMs({
        durationMs: 500,
        originX: 0,
        originY: 0,
        radius: 100,
        targetX: 0,
        targetY: 0,
      }),
    ).toBe(0);
    // 距离占半径一半：时间进度为 0.5（easeInOut 中点对称）
    expect(
      computeOverlaySymbolDelayMs({
        durationMs: 500,
        originX: 0,
        originY: 0,
        radius: 100,
        targetX: 50,
        targetY: 0,
      }),
    ).toBeCloseTo(250, 5);
    // 几何缺失/非法时退化到揭示结束（durationMs）
    expect(
      computeOverlaySymbolDelayMs({
        durationMs: 500,
        originX: Number.NaN,
        originY: 0,
        radius: 100,
        targetX: 50,
        targetY: 0,
      }),
    ).toBe(500);
    expect(
      computeOverlaySymbolDelayMs({
        durationMs: 500,
        originX: 0,
        originY: 0,
        radius: 0,
        targetX: 50,
        targetY: 0,
      }),
    ).toBe(500);
  });
});
