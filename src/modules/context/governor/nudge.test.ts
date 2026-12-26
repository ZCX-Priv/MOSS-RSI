// src/modules/context/governor/nudge.test.ts
// 三档 nudge 决策：软增长门控 / 强制 / 应急；同档位防重复。

import { describe, expect, it } from 'bun:test';

import { DEFAULT_COMPACTION_CONFIG } from '../types';
import { decideNudge, usageBand } from './nudge';

const config = {
  ...DEFAULT_COMPACTION_CONFIG,
  nudgeEnabled: true,
  growthNudgeTokens: 50000,
  compactRatio: 0.8,
  maxContextRatio: 0.75,
  emergencyRatio: 0.95,
};

describe('decideNudge', () => {
  it('低于 40% 且增长不足：不提醒', () => {
    const d = decideNudge({ used: 100000, usableInput: 600000, foldableTokens: 1000, config });
    expect(d.kind).toBe('none');
  });

  it('可折叠内容达到增长阈值且占用 ≥40%：软提醒', () => {
    const d = decideNudge({ used: 300000, usableInput: 600000, foldableTokens: 50000, config });
    expect(d.kind).toBe('soft');
    expect(d.band).toBe(usageBand(300000, 600000));
  });

  it('同档位软提醒不重复注入', () => {
    const first = decideNudge({ used: 300000, usableInput: 600000, foldableTokens: 50000, config });
    const second = decideNudge({
      used: 310000,
      usableInput: 600000,
      foldableTokens: 50000,
      config,
      state: {
        lastAt: Date.now(),
        lastGrowthRef: 'm00010',
        lastBand: first.band,
        lastTokens: 300000,
        lastKind: 'soft',
      },
    });
    expect(second.kind).toBe('none');
  });

  it('达到强制阈值：force（即使无增长）', () => {
    const d = decideNudge({ used: 480000, usableInput: 600000, foldableTokens: 1000, config });
    expect(d.kind).toBe('force');
  });

  it('达到应急阈值：emergency 永远返回（不受水位影响）', () => {
    const d = decideNudge({
      used: 580000,
      usableInput: 600000,
      foldableTokens: 0,
      config,
      state: {
        lastAt: Date.now(),
        lastGrowthRef: 'm00010',
        lastBand: 9,
        lastTokens: 580000,
        lastKind: 'emergency',
      },
    });
    expect(d.kind).toBe('emergency');
  });
});
