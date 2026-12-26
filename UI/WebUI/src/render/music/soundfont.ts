// UI/WebUI/src/render/music/soundfont.ts
// GeneralUser GS 音色与 SpessaSynth AudioWorklet 的资源定位/加载。
//
// 音色文件由 UI/WebUI/scripts/copy-music-assets.mjs 在 dev/build 前复制到 public/：
//   public/soundfonts/generaluser/p000.sf3 … p127.sf3 / drums.sf3
//   public/spessasynth/spessasynth_processor.min.js
//
// 只加载乐谱实际用到的 GM program；不把 128 个音色全部塞进浏览器。

import type { WorkletSynthesizer } from 'spessasynth_lib';

import type { ParsedScore } from './parse';

const BASE = import.meta.env.BASE_URL;

export const SPESSASYNTH_WORKLET_URL = `${BASE}spessasynth/spessasynth_processor.min.js`;

function soundfontProgramUrl(program: number): string {
  const safe = Math.max(0, Math.min(127, Math.round(program)));
  return `${BASE}soundfonts/generaluser/p${String(safe).padStart(3, '0')}.sf3`;
}

function soundfontDrumsUrl(): string {
  return `${BASE}soundfonts/generaluser/drums.sf3`;
}

/**
 * 压缩字节缓存：addSoundBank 会 detach 传入的 ArrayBuffer，
 * 因此调用方每次都必须传 buffer.slice(0)，不能把缓存本身直接交出去。
 */
const bankCache = new Map<string, Promise<ArrayBuffer>>();

function fetchBank(url: string): Promise<ArrayBuffer> {
  let pending = bankCache.get(url);
  if (pending === undefined) {
    pending = fetch(url).then((resp) => {
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${url}`);
      return resp.arrayBuffer();
    });
    bankCache.set(url, pending);
    // 失败后允许重试
    void pending.catch(() => bankCache.delete(url));
  }
  return pending;
}

/** 加载乐谱实际用到的 program 与鼓 bank；loaded 记录已加载的 bank id */
export async function ensureSoundfontBanks(
  synth: WorkletSynthesizer,
  score: ParsedScore,
  loaded: Set<string>,
): Promise<void> {
  const programs = new Set<number>();
  let needDrums = false;

  for (const event of score.events) {
    const part = score.parts[event.partIndex];
    if (!part) continue;
    if (part.isDrum) needDrums = true;
    else programs.add(part.program);
  }

  const jobs: Promise<void>[] = [];
  for (const program of programs) {
    const id = `gm-${program}`;
    if (loaded.has(id)) continue;
    jobs.push(
      fetchBank(soundfontProgramUrl(program)).then(async (buffer) => {
        await synth.soundBankManager.addSoundBank(buffer.slice(0), id);
        loaded.add(id);
      }),
    );
  }
  if (needDrums && !loaded.has('drums')) {
    jobs.push(
      fetchBank(soundfontDrumsUrl()).then(async (buffer) => {
        await synth.soundBankManager.addSoundBank(buffer.slice(0), 'drums');
        loaded.add('drums');
      }),
    );
  }

  await Promise.all(jobs);
}
