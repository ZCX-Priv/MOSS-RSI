// UI/WebUI/src/render/music/synth.ts
// SoundFont 播放器：GeneralUser GS 音色 + SpessaSynth AudioWorklet。
//
// 调度：30ms tick + 150ms 前瞻；音符按 onset 分组，用一个 setTimeout 同时触发和弦。
// 所有定时器在暂停/seek/停止时清除，再调用 synth.stopAll(true)，避免“暂停后仍冒音”。
// 人性化：同组共享 ±6ms 时间抖动，力度 ±4%，让机械感明显降低。

import type { WorkletSynthesizer } from 'spessasynth_lib';

import type { MusicNoteEvent, ParsedScore } from './parse';
import { ensureSoundfontBanks, SPESSASYNTH_WORKLET_URL } from './soundfont';

const TICK_MS = 30;
const LOOKAHEAD_SEC = 0.15;
const MASTER_GAIN = 0.8;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function findIndex<T extends { startSec: number }>(items: readonly T[], fromSec: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (items[mid].startSec < fromSec) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** 确定性伪随机 0-1（同一 onset 每次播放得到相同抖动） */
function seededUnit(value: number): number {
  const x = Math.sin(value * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/** 同一 onset 组共享的时间抖动（±6ms） */
function groupJitter(startSec: number): number {
  return (seededUnit(Math.round(startSec * 1000)) - 0.5) * 0.012;
}

/** 单音力度抖动（±4%） */
function velocityJitter(event: MusicNoteEvent): number {
  return 0.96 + seededUnit(event.midi * 73.17 + event.startSec * 997.3) * 0.08;
}

export class ScorePlayer {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private synth: WorkletSynthesizer | null = null;
  private readonly loadedBanks = new Set<string>();
  private connected = false;

  private score: ParsedScore | null = null;
  private playing = false;
  private offsetSec = 0;
  private startedAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private nextEventIndex = 0;
  private nextControlIndex = 0;
  private endCallback: (() => void) | null = null;
  private generation = 0;
  private disposed = false;

  /** 当前播放位置（秒） */
  get positionSec(): number {
    if (!this.playing || this.context === null || this.score === null) return this.offsetSec;
    const elapsed = this.context.currentTime - this.startedAt;
    return Math.min(this.score.durationSec, this.offsetSec + Math.max(0, elapsed));
  }

  /** 从 fromSec 开始播放；onEnd 在自然播放结束时回调 */
  async play(score: ParsedScore, fromSec: number, onEnd: () => void): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    this.playing = false;
    this.clearScheduling();
    try {
      this.synth?.stopAll(true);
    } catch {
      // 合成器尚未就绪
    }

    this.score = score;
    this.offsetSec = clamp(fromSec, 0, score.durationSec);
    this.endCallback = onEnd;

    const context = this.ensureContext();
    if (context.state === 'suspended') await context.resume();
    const synth = await this.ensureSynth(score, context);
    if (this.disposed || generation !== this.generation) return;

    this.applyPrograms(synth, score);
    this.resetPedals(synth, score);
    this.restorePedal(synth, score, this.offsetSec);

    this.startedAt = context.currentTime;
    this.nextEventIndex = findIndex(score.events, this.offsetSec);
    this.nextControlIndex = findIndex(score.controls, this.offsetSec);
    this.playing = true;
    this.schedule();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** 暂停并返回当前位置 */
  pause(): number {
    const position = this.positionSec;
    this.stopInternal(false);
    return position;
  }

  /** 停止并归零 */
  stop(): void {
    this.stopInternal(true);
  }

  /**
   * 跳转：暂停时只更新偏移；播放中清定时器、停止当前音符并从新位置继续。
   * 返回实际位置。
   */
  seek(sec: number): number {
    const score = this.score;
    if (score === null) return 0;
    const target = clamp(sec, 0, score.durationSec);
    const wasPlaying = this.playing;
    const onEnd = this.endCallback;
    this.stopInternal(false);
    this.endCallback = onEnd;

    if (!wasPlaying || this.context === null || this.synth === null) {
      this.offsetSec = target;
      return target;
    }

    // 播放中 seek 到末尾：停在倒数 10ms，让 tick 自然触发 onEnd，避免 UI 永久“播放中”
    const effective = Math.min(target, Math.max(0, score.durationSec - 0.01));
    this.offsetSec = effective;
    this.restorePedal(this.synth, score, effective);
    this.startedAt = this.context.currentTime;
    this.nextEventIndex = findIndex(score.events, effective);
    this.nextControlIndex = findIndex(score.controls, effective);
    this.playing = true;
    this.schedule();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    return target;
  }

  /** 释放 AudioContext（组件卸载时调用） */
  dispose(): void {
    this.disposed = true;
    this.generation++;
    this.clearScheduling();
    try {
      this.synth?.stopAll(true);
    } catch {
      // 已销毁
    }
    this.synth = null;
    this.connected = false;
    this.score = null;
    if (this.context !== null) {
      const context = this.context;
      this.context = null;
      this.master = null;
      void context.close().catch(() => undefined);
    }
  }

  private ensureContext(): AudioContext {
    if (this.context !== null) return this.context;
    const context = new AudioContext({ latencyHint: 'interactive' });
    const master = context.createGain();
    master.gain.value = MASTER_GAIN;
    master.connect(context.destination);
    this.context = context;
    this.master = master;
    return context;
  }

  private async ensureSynth(
    score: ParsedScore,
    context: AudioContext,
  ): Promise<WorkletSynthesizer> {
    let synth = this.synth;
    if (synth === null) {
      if (typeof context.audioWorklet?.addModule !== 'function') {
        throw new Error('AudioWorklet is not supported in this browser');
      }
      await context.audioWorklet.addModule(SPESSASYNTH_WORKLET_URL);
      const { WorkletSynthesizer: SynthCtor } = await import('spessasynth_lib');
      synth = new SynthCtor(context);
      this.synth = synth;
    }
    await ensureSoundfontBanks(synth, score, this.loadedBanks);
    await synth.isReady;
    if (!this.connected && this.master !== null) {
      synth.connect(this.master);
      this.connected = true;
    }
    return synth;
  }

  private applyPrograms(synth: WorkletSynthesizer, score: ParsedScore): void {
    for (const part of score.parts) {
      if (part.isDrum) {
        synth.midiChannels[9]?.setDrums(true);
        continue;
      }
      synth.programChange(part.channel, part.program);
    }
  }

  private resetPedals(synth: WorkletSynthesizer, score: ParsedScore): void {
    for (const channel of new Set(score.parts.map((part) => part.channel))) {
      synth.controllerChange(channel, 64, 0);
    }
  }

  private restorePedal(synth: WorkletSynthesizer, score: ParsedScore, sec: number): void {
    const values = new Map<number, number>();
    for (const control of score.controls) {
      if (control.startSec > sec) break;
      const part = score.parts[control.partIndex];
      if (part) values.set(part.channel, control.value);
    }
    for (const [channel, value] of values) {
      synth.controllerChange(channel, 64, value);
    }
  }

  private tick(): void {
    if (!this.playing) return;
    this.schedule();
    const score = this.score;
    if (score !== null && this.positionSec >= score.durationSec - 0.01) {
      const callback = this.endCallback;
      this.stopInternal(true);
      callback?.();
    }
  }

  private schedule(): void {
    const score = this.score;
    const synth = this.synth;
    if (score === null || synth === null || !this.playing) return;

    const position = this.positionSec;
    const windowEnd = position + LOOKAHEAD_SEC;

    while (this.nextEventIndex < score.events.length) {
      const first = score.events[this.nextEventIndex];
      if (first.startSec >= windowEnd) break;

      const groupStart = first.startSec;
      const group: MusicNoteEvent[] = [];
      while (this.nextEventIndex < score.events.length) {
        const candidate = score.events[this.nextEventIndex];
        if (Math.abs(candidate.startSec - groupStart) > 0.001) break;
        group.push(candidate);
        this.nextEventIndex++;
      }
      this.scheduleGroup(synth, score, group, groupStart, position);
    }

    while (this.nextControlIndex < score.controls.length) {
      const control = score.controls[this.nextControlIndex];
      if (control.startSec >= windowEnd) break;
      this.nextControlIndex++;
      if (control.startSec + 0.02 < position) continue;
      const part = score.parts[control.partIndex];
      if (!part) continue;
      const delay = Math.max(0, (control.startSec - position) * 1000);
      this.setTimer(() => {
        synth.controllerChange(part.channel, 64, control.value);
      }, delay);
    }
  }

  private scheduleGroup(
    synth: WorkletSynthesizer,
    score: ParsedScore,
    group: readonly MusicNoteEvent[],
    groupStart: number,
    position: number,
  ): void {
    const jitter = groupJitter(groupStart);
    const delay = Math.max(0, (groupStart - position + jitter) * 1000);

    this.setTimer(() => {
      for (const event of group) {
        const part = score.parts[event.partIndex];
        if (!part) continue;
        const velocity = Math.round(clamp(event.velocity * velocityJitter(event), 0.01, 1) * 127);
        synth.noteOn(part.channel, event.midi, Math.max(1, velocity));
        const offDelay = Math.max(10, event.durSec * 1000);
        this.setTimer(() => {
          synth.noteOff(part.channel, event.midi);
        }, offDelay);
      }
    }, delay);
  }

  private setTimer(callback: () => void, delayMs: number): void {
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (!this.disposed) callback();
    }, delayMs);
    this.timers.add(id);
  }

  private clearScheduling(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const id of this.timers) clearTimeout(id);
    this.timers.clear();
  }

  private stopInternal(resetOffset: boolean): void {
    const position = this.positionSec;
    this.playing = false;
    this.clearScheduling();
    try {
      this.synth?.stopAll(true);
    } catch {
      // 合成器尚未就绪
    }
    this.offsetSec = resetOffset ? 0 : position;
    this.endCallback = null;
    this.generation++;
    if (this.score !== null && this.synth !== null) {
      try {
        this.resetPedals(this.synth, this.score);
      } catch {
        // 合成器尚未就绪
      }
    }
  }
}
