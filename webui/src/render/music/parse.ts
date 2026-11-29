// render/music/parse.ts
// 播放用 MusicXML 解析：把音符转换为绝对时间轴上的事件，并解析乐器/通道/鼓/力度/踏板。
// 纯 DOM 实现，不依赖 OSMD；OSMD 负责排版，本模块负责发声与进度。
//
// 支持：音高/时值/休止/和弦/连音线/多声部 backup·forward/速度/移调/力度记号/延音踏板/GM 乐器。
// 不支持：score-timewise、反复与跳转、装饰音、渐强渐弱、曲中换音色。

export interface MusicPartInfo {
  id: string;
  name: string;
  /** GM program 0-127 */
  program: number;
  /** MIDI 通道 0-15；鼓固定 9 */
  channel: number;
  isDrum: boolean;
}

export interface MusicNoteEvent {
  /** 相对全曲起点的秒数 */
  startSec: number;
  /** 持续秒数（连音线已合并） */
  durSec: number;
  /** MIDI 音高（0-127） */
  midi: number;
  /** 0-1 力度 */
  velocity: number;
  /** 指向 ParsedScore.parts 的下标 */
  partIndex: number;
}

export interface MusicControlEvent {
  startSec: number;
  partIndex: number;
  /** 64 = sustain pedal */
  controller: number;
  value: number;
}

export interface ParsedScore {
  events: MusicNoteEvent[];
  controls: MusicControlEvent[];
  durationSec: number;
  /** 每个小节起点秒数，用于播放进度显示「第 N 小节」 */
  measureStartsSec: number[];
  /** 每小节起始时的 BPM，与 measureStartsSec 等长 */
  measureBpm: number[];
  parts: MusicPartInfo[];
  /** 曲首速度（BPM），仅用于展示 */
  tempo: number;
}

const STEP_SEMITONES: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};
const DEFAULT_TEMPO = 120;
const DEFAULT_VELOCITY = 0.8;
const MAX_EVENTS = 20_000;
const MAX_DURATION_SEC = 20 * 60;

/** 力度记号 → 0-1 力度 */
const DYNAMIC_VELOCITY: Record<string, number> = {
  ppp: 0.25,
  pp: 0.35,
  p: 0.45,
  mp: 0.55,
  mf: 0.65,
  f: 0.78,
  ff: 0.9,
  fff: 1,
  fp: 0.6,
  sf: 0.85,
  sfz: 0.9,
  sffz: 0.95,
};

/** part-name 关键词 → GM program（0-127）；顺序影响匹配优先级 */
const PROGRAM_BY_KEYWORD: ReadonlyArray<readonly [RegExp, number]> = [
  [/electric\s*piano|电钢|電鋼/i, 4],
  [/harpsichord|羽管|大键琴|大鍵琴/i, 6],
  [/bassoon|大管|巴松/i, 70],
  [/bass\s*clarinet|低音单簧管|低音單簧管/i, 71],
  [/bass\s*trombone|低音长号|低音長號/i, 57],
  [/bass\s*flute|低音长笛|低音長笛/i, 73],
  [/contrabass|double\s*bass|低音提琴/i, 43],
  [/bass|贝斯|貝斯|低音吉他/i, 32],
  [/guitar|吉他/i, 24],
  [/violin|小提琴/i, 40],
  [/viola|中提琴/i, 41],
  [/cello|大提琴/i, 42],
  [/timpani|定音鼓/i, 47],
  [/harp|竖琴|豎琴/i, 46],
  [/strings?|弦乐|弦樂/i, 48],
  [/brass|铜管|銅管/i, 61],
  [/choir|voice|合唱|人声|人聲/i, 52],
  [/trumpet|小号|小號/i, 56],
  [/trombone|长号|長號/i, 57],
  [/tuba|大号|大號/i, 58],
  [/horn|圆号|圓號/i, 60],
  [/sax|萨克斯|薩克斯/i, 65],
  [/oboe|双簧管|雙簧管/i, 68],
  [/clarinet|单簧管|單簧管/i, 71],
  [/flute|长笛|長笛/i, 73],
  [/marimba|马林巴|馬林巴/i, 12],
  [/xylophone|木琴/i, 13],
  [/synth|合成器/i, 80],
  [/organ|风琴|風琴|管风琴|管風琴/i, 16],
  [/piano|钢琴|鋼琴|grand|upright/i, 0],
];

/** 鼓组/无音高打击乐声部；不要把「定音鼓」等有音高打击乐误判为鼓组 */
const DRUM_NAME_RE =
  /drum\s*kit|drumset|drum\s*set|percussion|bass\s*drum|snare|cymbal|鼓组|鼓組|架子鼓|打击乐|打擊樂|大鼓|小鼓|镲|鑔|三角铁|三角鐵|^鼓$/i;

function directChild(el: Element, name: string): Element | null {
  for (const child of Array.from(el.children)) {
    if (child.nodeName === name) return child;
  }
  return null;
}

function textOf(el: Element | null): string {
  return el?.textContent?.trim() ?? '';
}

function numberFrom(el: Element | null, fallback: number): number {
  if (!el) return fallback;
  const value = Number(textOf(el));
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function inferProgram(partName: string): number {
  for (const [re, program] of PROGRAM_BY_KEYWORD) {
    if (re.test(partName)) return program;
  }
  return 0;
}

/** 检查 note 的直接/后代 tie 或 tied 标记 */
function hasTie(note: Element, type: 'start' | 'stop'): boolean {
  for (const el of Array.from(note.getElementsByTagName('tie'))) {
    if (el.getAttribute('type') === type) return true;
  }
  for (const el of Array.from(note.getElementsByTagName('tied'))) {
    if (el.getAttribute('type') === type) return true;
  }
  return false;
}

function pitchToMidi(pitch: Element, transpose: number): number | null {
  const semitone = STEP_SEMITONES[textOf(directChild(pitch, 'step')).toUpperCase()];
  if (semitone === undefined) return null;
  const alter = numberFrom(directChild(pitch, 'alter'), 0);
  const octave = numberFrom(directChild(pitch, 'octave'), 4);
  return Math.round(12 * (octave + 1) + semitone + alter + transpose);
}

/** 小节速度：优先 <sound tempo>，其次 <metronome><per-minute>；无标记返回 null */
function tempoOfMeasure(measure: Element): number | null {
  const sound = measure.querySelector('sound[tempo]');
  const tempo = Number(sound?.getAttribute('tempo') ?? '');
  if (Number.isFinite(tempo) && tempo > 0) return tempo;
  const perMinute = measure.querySelector('metronome > per-minute');
  const bpm = Number(textOf(perMinute));
  if (Number.isFinite(bpm) && bpm > 0) return bpm;
  return null;
}

/** 从 direction 读力度（sound dynamics 优先，其次 dynamics 记号） */
function dynamicOfDirection(direction: Element): number | null {
  const sound = directChild(direction, 'sound');
  const soundDynamics = Number(sound?.getAttribute('dynamics') ?? '');
  if (Number.isFinite(soundDynamics) && soundDynamics > 0) {
    return clamp(soundDynamics / 100, 0.05, 1);
  }
  const dynamics = direction.querySelector('dynamics');
  if (dynamics === null) return null;
  for (const mark of Array.from(dynamics.children)) {
    const value = DYNAMIC_VELOCITY[mark.nodeName];
    if (value !== undefined) return value;
  }
  const other = textOf(dynamics.querySelector('other-dynamics')).toLowerCase();
  return DYNAMIC_VELOCITY[other] ?? null;
}

/** 延音踏板：start/change → 127，stop → 0 */
function pedalValueOfDirection(direction: Element): number | null {
  const pedal = direction.querySelector('pedal');
  if (pedal === null) return null;
  const type = pedal.getAttribute('type');
  if (type === 'start' || type === 'change') return 127;
  if (type === 'stop') return 0;
  return null;
}

interface PartState {
  divisions: number;
  transpose: number;
  /** 当前力度（由 <dynamics> 更新） */
  dynamicVelocity: number;
  /** 跨小节连音线：音高 → 已开始的事件 */
  openTies: Map<number, MusicNoteEvent>;
  /** 鼓：MusicXML instrument id → MIDI 音高 */
  drumMap: Map<string, number>;
}

interface PartDraft {
  id: string;
  name: string;
  program: number;
  channel?: number;
  isDrum: boolean;
  drumMap: Map<string, number>;
}

/** 读 part-list：名称、GM program、通道、鼓映射 */
function parsePartList(doc: Document): Map<string, PartDraft> {
  const out = new Map<string, PartDraft>();
  const root = doc.documentElement;
  if (!root) return out;
  const partList = Array.from(root.children).find((el) => el.nodeName === 'part-list');
  if (!partList) return out;

  for (const scorePart of Array.from(partList.children)) {
    if (scorePart.nodeName !== 'score-part') continue;
    const id = scorePart.getAttribute('id') ?? '';
    if (id === '') continue;
    const name = textOf(directChild(scorePart, 'part-name'));
    const midiInstruments = Array.from(scorePart.children).filter(
      (el) => el.nodeName === 'midi-instrument',
    );
    const primary = midiInstruments[0] ?? null;

    const programText = Number(textOf(primary ? directChild(primary, 'midi-program') : null));
    const channelText = Number(textOf(primary ? directChild(primary, 'midi-channel') : null));
    const drumMap = new Map<string, number>();
    for (const midi of midiInstruments) {
      const instrumentId = midi.getAttribute('id');
      const unpitched = Number(textOf(directChild(midi, 'midi-unpitched')));
      if (instrumentId && Number.isFinite(unpitched) && unpitched > 0) {
        drumMap.set(instrumentId, clamp(unpitched - 1, 0, 127));
      }
    }

    const channel =
      Number.isFinite(channelText) && channelText >= 1 && channelText <= 16
        ? channelText - 1
        : undefined;
    const isDrum = channel === 9 || DRUM_NAME_RE.test(name) || drumMap.size > 0;
    const program =
      isDrum
        ? 0
        : Number.isFinite(programText) && programText >= 1 && programText <= 128
          ? programText - 1
          : inferProgram(name);

    out.set(id, { id, name: name || `Part ${out.size + 1}`, program, channel, isDrum, drumMap });
  }
  return out;
}

/** 建立 parts 数组并分配通道 */
function buildParts(partElements: Element[], partList: Map<string, PartDraft>): MusicPartInfo[] {
  const drafts: PartDraft[] = partElements.map((part, index) => {
    const id = part.getAttribute('id') ?? `P${index + 1}`;
    const info = partList.get(id);
    if (info) return info;
    return {
      id,
      name: `Part ${index + 1}`,
      program: 0,
      isDrum: false,
      drumMap: new Map<string, number>(),
    };
  });

  const usedChannels = new Set<number>();
  let nextChannel = 0;
  return drafts.map((draft) => {
    let channel = draft.channel;
    const isDrum = draft.isDrum || channel === 9;
    if (isDrum) {
      channel = 9;
    } else if (channel === undefined || usedChannels.has(channel)) {
      // 未指定或显式通道已被占用（不同乐器的声部共用通道会互相覆盖音色）：重新分配
      // 跳过鼓通道 9；全占用时复用 0
      let candidate = nextChannel;
      let guard = 0;
      while ((candidate === 9 || usedChannels.has(candidate)) && guard < 32) {
        candidate = (candidate + 1) % 16;
        guard++;
      }
      channel = candidate;
      nextChannel = (candidate + 1) % 16;
    }
    usedChannels.add(channel ?? 0);
    return {
      id: draft.id,
      name: draft.name,
      program: isDrum ? 0 : draft.program,
      channel: channel ?? 0,
      isDrum,
    };
  });
}

/**
 * 处理单个 part 的单个小节，返回本小节占用的四分音符数。
 * startSec 为该小节在所有 part 共享时间轴上的起点。
 */
function processMeasure(
  measure: Element,
  state: PartState,
  startSec: number,
  bpm: number,
  partIndex: number,
  events: MusicNoteEvent[],
  controls: MusicControlEvent[],
): number {
  const secPerQuarter = 60 / bpm;
  let cursor = 0; // 小节内位置（divisions 单位）
  let maxCursor = 0;
  let lastNoteStartSec = startSec;

  for (const child of Array.from(measure.children)) {
    if (events.length >= MAX_EVENTS) break;

    switch (child.nodeName) {
      case 'attributes': {
        const divisions = directChild(child, 'divisions');
        if (divisions) {
          const value = numberFrom(divisions, state.divisions);
          if (value > 0) state.divisions = value;
        }
        const transpose = directChild(child, 'transpose');
        const chromatic = transpose ? directChild(transpose, 'chromatic') : null;
        if (chromatic) state.transpose = numberFrom(chromatic, state.transpose);
        break;
      }
      case 'direction': {
        const dynamic = dynamicOfDirection(child);
        if (dynamic !== null) state.dynamicVelocity = dynamic;
        const pedal = pedalValueOfDirection(child);
        if (pedal !== null) {
          controls.push({
            startSec: startSec + (cursor / state.divisions) * secPerQuarter,
            partIndex,
            controller: 64,
            value: pedal,
          });
        }
        break;
      }
      case 'backup': {
        cursor = Math.max(0, cursor - numberFrom(directChild(child, 'duration'), 0));
        break;
      }
      case 'forward': {
        cursor += numberFrom(directChild(child, 'duration'), 0);
        if (cursor > maxCursor) maxCursor = cursor;
        break;
      }
      case 'note': {
        const isGrace = directChild(child, 'grace') !== null;
        const isChord = directChild(child, 'chord') !== null;
        const isRest = directChild(child, 'rest') !== null;
        const isCue = directChild(child, 'cue') !== null;
        const pitchEl = directChild(child, 'pitch');
        const unpitchedEl = directChild(child, 'unpitched');
        const duration = numberFrom(directChild(child, 'duration'), 0);
        const durSec = (duration / state.divisions) * secPerQuarter;
        const noteStartSec = isChord
          ? lastNoteStartSec
          : startSec + (cursor / state.divisions) * secPerQuarter;

        // 装饰音不占时值；和弦不推进游标
        if (!isGrace && !isChord) {
          cursor += duration;
          if (cursor > maxCursor) maxCursor = cursor;
          lastNoteStartSec = noteStartSec;
        }

        if (isRest || isCue || isGrace || durSec <= 0) break;

        let midi: number | null = null;
        if (pitchEl !== null) {
          midi = pitchToMidi(pitchEl, state.transpose);
        } else if (unpitchedEl !== null) {
          const instrumentId = directChild(child, 'instrument')?.getAttribute('id') ?? '';
          midi = state.drumMap.get(instrumentId) ?? null;
        }
        if (midi === null || midi < 0 || midi > 127) break;

        const velocity = clamp(
          numberFrom(directChild(child, 'velocity'), state.dynamicVelocity * 100) / 100,
          0.05,
          1,
        );
        const tieStop = pitchEl !== null && hasTie(child, 'stop');
        const tieStart = pitchEl !== null && hasTie(child, 'start');
        const open = state.openTies.get(midi);
        let event: MusicNoteEvent;
        if (tieStop && open) {
          event = open;
          event.durSec = Math.max(event.durSec, noteStartSec + durSec - event.startSec);
        } else {
          event = { startSec: noteStartSec, durSec, midi, velocity, partIndex };
          events.push(event);
        }
        if (tieStart) state.openTies.set(midi, event);
        else if (tieStop) state.openTies.delete(midi);
        break;
      }
      default:
        break;
    }
  }

  return maxCursor / state.divisions;
}

/** 解析失败、非 score-partwise、无可播放音符时返回 null */
export function parseMusicXmlForPlayback(xml: string): ParsedScore | null {
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(xml, 'application/xml');
  } catch {
    return null;
  }
  if (doc.getElementsByTagName('parsererror').length > 0) return null;

  const root = doc.documentElement;
  if (!root || root.nodeName !== 'score-partwise') return null;

  const partElements = Array.from(root.children).filter((el) => el.nodeName === 'part');
  if (partElements.length === 0) return null;

  const partList = parsePartList(doc);
  const parts = buildParts(partElements, partList);
  const measuresByPart = partElements.map((part) =>
    Array.from(part.children).filter((el) => el.nodeName === 'measure'),
  );
  const measureCount = Math.max(...measuresByPart.map((measures) => measures.length));
  if (measureCount === 0) return null;

  const states: PartState[] = parts.map((part) => ({
    divisions: 1,
    transpose: 0,
    dynamicVelocity: DEFAULT_VELOCITY,
    openTies: new Map<number, MusicNoteEvent>(),
    drumMap: partList.get(part.id)?.drumMap ?? new Map<string, number>(),
  }));

  const events: MusicNoteEvent[] = [];
  const controls: MusicControlEvent[] = [];
  const measureStartsSec: number[] = [];
  const measureBpm: number[] = [];
  let bpm = DEFAULT_TEMPO;
  let firstTempo: number | null = null;
  let timelineSec = 0;

  for (let index = 0; index < measureCount; index++) {
    if (timelineSec >= MAX_DURATION_SEC || events.length >= MAX_EVENTS) break;

    // 速度标记可能只出现在某个声部：按声部顺序取第一个有效值
    let nextTempo: number | null = null;
    for (const measures of measuresByPart) {
      const measure = measures[index];
      if (!measure) continue;
      nextTempo = tempoOfMeasure(measure);
      if (nextTempo !== null) break;
    }
    if (nextTempo !== null) bpm = nextTempo;
    if (firstTempo === null) firstTempo = bpm;
    measureStartsSec.push(timelineSec);
    measureBpm.push(bpm);

    // 小节时值取所有声部的最大值：避免首声部空小节导致后续小节起点重叠
    let measureQuarters = 0;
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const measure = measuresByPart[partIndex][index];
      if (!measure) continue;
      const quarters = processMeasure(
        measure,
        states[partIndex],
        timelineSec,
        bpm,
        partIndex,
        events,
        controls,
      );
      measureQuarters = Math.max(measureQuarters, quarters);
    }
    timelineSec += measureQuarters * (60 / bpm);
  }

  if (events.length === 0) return null;
  events.sort((a, b) => a.startSec - b.startSec || a.midi - b.midi);
  controls.sort((a, b) => a.startSec - b.startSec);

  const durationSec = events.reduce(
    (max, event) => Math.max(max, event.startSec + event.durSec),
    timelineSec,
  );
  return {
    events,
    controls,
    durationSec,
    measureStartsSec,
    measureBpm,
    parts,
    tempo: firstTempo ?? DEFAULT_TEMPO,
  };
}
