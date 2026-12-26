// UI/TUI/src/components/shimmer.ts
import chalk from 'chalk';

import { stringWidth } from '../ink/string-width';
import { getGraphemeSegmenter } from '../lib/intl';
import { interpolateColor } from './spinner/spinner-utils';

/**
 * 共享的微光工具：头部的蓝白色阶梯，以及一个
 * 移动高亮文本绘制器，供头部字标/标语和
 * 工作活动状态行使用。
 */

interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** 头部蓝白阶梯：brand → ice → pale → soft ice flash。
 *  FLASH 保持明显偏蓝（绝非纯白）——高亮读起来像
 *  被雾气提亮的浪峰，而不是白色频闪。 */
export const BRAND: Rgb = { r: 77, g: 107, b: 254 };
/** 标题阶梯冰蓝色（`#93BEFF`）。 */
export const ICE: Rgb = { r: 147, g: 190, b: 255 };
/** 柔和的冰闪蓝（`#C6D8F8`）；保持明显蓝色，绝不为纯白。 */
export const FLASH: Rgb = { r: 198, g: 216, b: 248 };

// #D77757 陶土橙（深底起点/正色）
// #EFA97E 亮橙（深底中档/浅底终点）
// #FBD6B0 奶油橙（深底终点，够亮）
// #E68A69 亮橙（浅底终点档）
// #F5C9B4 暖阳高光（深底）
// #C96442 深化橙（浅底起点）
// #B85738 浅底高光

// #A69BE8 薰衣草紫（正色/浅底终点）
// #C5BFEE 亮紫（深底起点）
// #D9D5F3 淡紫（深底中档）
// #E2DEF8 近白薰衣草（深底终点，够亮）
// #8A7ED9 深亮紫（浅底中档）
// #CFC7F5 高光（深底）
// #6B5CC8 深化紫（浅底起点）
// #7A6AD6 浅底高光

/**
 * 用一个 10 列宽的高亮窗口扫过 `word` 来绘制它。窗口
 * 每 `stepMs` 前进一列，亮度脉冲遵循相同节奏
 * （周期 2π·stepMs·...——约每 6 步一个完整正弦）。
 * shimmer 节奏可配置；调用方传入 60 以获得生动的
 * 扫光效果。
 * @param word - 要绘制的文本。
 * @param time - 已流逝的毫秒时间；驱动扫光位置和亮度脉冲。
 * @param base - 高亮窗口之外的单元格颜色。
 * @param highlight - 混入扫动高亮窗口的颜色。
 * @param stepMs - 扫光每前进一列所需的毫秒数（默认 60）。
 * @returns 带移动高亮的 ANSI 粗体着色词。
 */
export function sweep(word: string, time: number, base: Rgb, highlight: Rgb, stepMs = 60): string {
  const width = stringWidth(word);
  const cycle = width + 20;
  const glimmerStart = (Math.floor(time / stepMs) % cycle) - 10;
  let out = '';
  let col = 0;
  for (const { segment } of getGraphemeSegmenter().segment(word)) {
    const segWidth = stringWidth(segment);
    const highlighted = col >= glimmerStart && col + segWidth <= glimmerStart + 10;
    const opacity = highlighted ? (Math.sin(time / (stepMs * 2)) + 1) / 2 : 0;
    const rgb = highlighted ? interpolateColor(base, highlight, opacity) : base;
    out += chalk.rgb(rgb.r, rgb.g, rgb.b).bold(segment);
    col += segWidth;
  }
  return out;
}
