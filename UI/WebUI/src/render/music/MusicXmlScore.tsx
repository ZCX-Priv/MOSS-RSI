// UI/WebUI/src/render/music/MusicXmlScore.tsx
// MusicXML 乐谱视图：OSMD 排版（懒加载）+ GeneralUser GS / SpessaSynth 播放。
//
// 顶栏：播放/停止、时间、小节、最右侧指示器开关；第二行是可拖动/点击的进度条。
// 指示器：OSMD 标准光标（音符高亮框），随播放/拖动/点谱同步。
// 点谱：点击 SVG 小节分组，按点击横向比例换算小节内时间跳转。
// 源码切换由外层（CodeBlock / MusicXmlViewer）提供。

import { Loader2, Pause, Play, ScanEye, Square, TriangleAlert } from 'lucide-react';
import type { OpenSheetMusicDisplay as OsmdInstance } from 'opensheetmusicdisplay';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Slider } from '../../components/ui/Slider';
import { cn } from '../../lib/utils';
import { useDarkMode } from '../core/useDarkMode';
import { musicXmlRootOf } from './detect';
import { type ParsedScore, parseMusicXmlForPlayback } from './parse';
import { ScorePlayer } from './synth';

type OsmdModule = typeof import('opensheetmusicdisplay');
/** OSMD 的构建产物是 UMD（只导出 default），dev 预构建可能提供命名导出：两种形态都兼容 */
type OsmdModuleInterop = OsmdModule & {
  default?: { OpenSheetMusicDisplay?: OsmdModule['OpenSheetMusicDisplay'] };
};

/** OSMD 处理上限（字符）：超出直接提示，避免主线程长时间排版 */
const MAX_SCORE_CHARS = 3_000_000;
/** 点谱时允许的指针移动阈值（px）：超过视为滚动，不跳转 */
const CLICK_DRAG_TOLERANCE_PX = 6;

interface MusicXmlScoreProps {
  xml: string;
  /** true：填满侧边栏高度；false：消息卡片默认最大高度 */
  fill?: boolean;
}

function formatTime(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function MusicXmlScore({ xml, fill = false }: MusicXmlScoreProps) {
  const { t } = useTranslation();
  const dark = useDarkMode();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const osmdRef = useRef<OsmdInstance | null>(null);
  const loadedRef = useRef(false);
  const playerRef = useRef<ScorePlayer | null>(null);

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [showIndicator, setShowIndicator] = useState(true);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState('');

  const positionRef = useRef(0);
  const showIndicatorRef = useRef(true);
  /** 光标 step 时间表：timeSec 为播放时间，step 为从 reset 起需要的 cursor.next() 次数 */
  const cursorTimesRef = useRef<Array<{ timeSec: number; step: number }>>([]);
  const cursorStepRef = useRef(0);
  const cursorFrameRef = useRef<number | null>(null);
  const playRequestRef = useRef(0);
  const scrubbingRef = useRef(false);
  const wasPlayingRef = useRef(false);
  const pointerDownRef = useRef<{ x: number; y: number } | null>(null);
  /** 当前渲染的小节 SVG 分组（用于点击命中测试） */
  const measureGroupsRef = useRef<Array<{ element: SVGGElement; index: number }>>([]);

  positionRef.current = position;
  showIndicatorRef.current = showIndicator;

  const tooLarge = xml.length > MAX_SCORE_CHARS;
  // OSMD 只支持 score-partwise：timewise 明确提示，不交给 OSMD 抛错
  const timewise = useMemo(() => musicXmlRootOf(xml) === 'score-timewise', [xml]);
  const parsed = useMemo<ParsedScore | null>(() => {
    if (tooLarge) return null;
    try {
      return parseMusicXmlForPlayback(xml);
    } catch {
      return null;
    }
  }, [xml, tooLarge]);

  // 主题在异步加载完成前可能变化：用 ref 取最新值
  const darkRef = useRef(dark);
  darkRef.current = dark;

  /** 把光标移到 sec 对应的最近 step；指示器关闭时不做任何事 */
  const syncCursorTo = useCallback((sec: number) => {
    const instance = osmdRef.current;
    if (instance === null || !loadedRef.current || !showIndicatorRef.current) return;
    const times = cursorTimesRef.current;
    if (times.length === 0) return;

    let low = 0;
    let high = times.length - 1;
    let target = 0;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (times[mid].timeSec <= sec + 0.03) {
        target = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    const targetStep = times[target].step;
    const cursor = instance.cursor;
    if (targetStep < cursorStepRef.current) {
      cursor.reset();
      cursorStepRef.current = 0;
    }
    if (cursorStepRef.current < targetStep) {
      // 与 cursor.next() 相同的步进语义；只 update 一次，避免大谱逐 step 生成光标图
      const iterator = cursor.Iterator;
      while (cursorStepRef.current < targetStep) {
        iterator.moveToNextVisibleVoiceEntry(false);
        cursorStepRef.current++;
      }
      cursor.update();
    }
  }, []);

  /** 显示/隐藏光标，并同步到当前位置 */
  const applyCursorVisibility = useCallback(
    (visible: boolean) => {
      const instance = osmdRef.current;
      if (instance === null || !loadedRef.current) return;
      const cursor = instance.cursor;
      if (visible && cursorTimesRef.current.length > 0) {
        cursor.show();
        cursor.CursorOptions = { ...cursor.CursorOptions, alpha: 0.22, follow: false };
        cursor.adjustToBackgroundColor();
        cursor.reset();
        cursorStepRef.current = 0;
        syncCursorTo(positionRef.current);
      } else {
        cursor.hide();
      }
    },
    [syncCursorTo],
  );

  /** 用 cursor 的 iterator 构建「光标 step → 秒」时间表；不触发视觉更新 */
  const buildCursorTimes = useCallback((instance: OsmdInstance, score: ParsedScore) => {
    try {
      const cursor = instance.cursor;
      // 与 iterator 的步进保持一致：不要跳过隐藏音符，否则 step 计数会错位
      cursor.SkipInvisibleNotes = false;
      cursor.reset();
      const iterator = cursor.Iterator;
      const steps: Array<{ timeSec: number; step: number }> = [];
      let step = 0;
      while (!iterator.EndReached) {
        const measureIndex = iterator.CurrentMeasureIndex;
        const relative = iterator.CurrentRelativeInMeasureTimestamp.RealValue;
        const bpm = score.measureBpm[measureIndex] ?? score.tempo;
        const sec = (score.measureStartsSec[measureIndex] ?? 0) + (relative * 240) / bpm;
        const last = steps[steps.length - 1];
        // 反复/跳转会让 source 时间倒退：丢弃这些 step，保持线性时间轴
        if (sec >= 0 && (last === undefined || sec >= last.timeSec - 0.001)) {
          steps.push({ timeSec: sec, step });
        }
        step++;
        // 与 Cursor.next() 保持一致：跳过隐藏声部，否则 step 计数会错位
        iterator.moveToNextVisibleVoiceEntry(false);
      }
      cursor.reset();
      cursorTimesRef.current = steps;
      cursorStepRef.current = 0;
    } catch {
      cursorTimesRef.current = [];
      cursorStepRef.current = 0;
    }
  }, []);

  /** 收集每个小节/谱表的 SVG 分组，供点谱定位做包围盒命中 */
  const tagMeasureGroups = useCallback((instance: OsmdInstance) => {
    try {
      // MeasureList 的第一维是小节，第二维是谱表（MeasureList[measure][staff]）
      const measureList = instance.GraphicSheet.MeasureList;
      const groups: Array<{ element: SVGGElement; index: number }> = [];
      for (let measureIndex = 0; measureIndex < measureList.length; measureIndex++) {
        const staffs = measureList[measureIndex];
        for (let staff = 0; staff < staffs.length; staff++) {
          const element = staffs[staff]?.getSVGGElement();
          if (element) groups.push({ element, index: measureIndex });
        }
      }
      measureGroupsRef.current = groups;
    } catch {
      // 尚未渲染完成
    }
  }, []);

  /** 渲染完成后刷新小节标记与光标（autoResize / 主题切换都会触发 OnRender） */
  const refreshAfterRender = useCallback(() => {
    if (cursorFrameRef.current !== null) cancelAnimationFrame(cursorFrameRef.current);
    cursorFrameRef.current = requestAnimationFrame(() => {
      cursorFrameRef.current = null;
      const instance = osmdRef.current;
      if (instance === null || !loadedRef.current) return;
      tagMeasureGroups(instance);
      applyCursorVisibility(showIndicatorRef.current);
    });
  }, [applyCursorVisibility, tagMeasureGroups]);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;

    if (tooLarge || timewise) {
      setStatus('error');
      setError('');
      return;
    }

    let cancelled = false;
    let instance: OsmdInstance | null = null;
    loadedRef.current = false;
    setStatus('loading');
    setError('');
    host.innerHTML = '';

    void (async () => {
      try {
        const osmdModule = (await import('opensheetmusicdisplay')) as OsmdModuleInterop;
        if (cancelled) return;
        const OpenSheetMusicDisplayCtor =
          osmdModule.OpenSheetMusicDisplay ?? osmdModule.default?.OpenSheetMusicDisplay;
        if (OpenSheetMusicDisplayCtor === undefined) {
          throw new Error('OpenSheetMusicDisplay export not found');
        }
        instance = new OpenSheetMusicDisplayCtor(host, {
          autoResize: true,
          backend: 'svg',
          darkMode: darkRef.current,
        });
        osmdRef.current = instance;
        instance.OnRender = () => {
          if (!loadedRef.current) return;
          refreshAfterRender();
        };
        // OSMD 把不以 '<' 开头的字符串当 URL：去掉 BOM 与前导空白
        await instance.load(xml.replace(/^\uFEFF/, '').trimStart());
        if (cancelled) return;
        // 加载期间可能切换过主题：按最新值再应用一次
        instance.setOptions({ darkMode: darkRef.current });
        instance.render();
        loadedRef.current = true;
        if (parsed !== null) buildCursorTimes(instance, parsed);
        tagMeasureGroups(instance);
        applyCursorVisibility(showIndicatorRef.current);
        setStatus('ready');
      } catch (err) {
        if (cancelled) return;
        setStatus('error');
        setError(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
      loadedRef.current = false;
      osmdRef.current = null;
      cursorTimesRef.current = [];
      cursorStepRef.current = 0;
      measureGroupsRef.current = [];
      if (cursorFrameRef.current !== null) {
        cancelAnimationFrame(cursorFrameRef.current);
        cursorFrameRef.current = null;
      }
      try {
        instance?.clear();
        instance?.dispose();
      } catch {
        // OSMD 已完成销毁
      }
      host.innerHTML = '';
    };
  }, [
    xml,
    tooLarge,
    timewise,
    parsed,
    applyCursorVisibility,
    buildCursorTimes,
    refreshAfterRender,
    tagMeasureGroups,
  ]);

  // 亮暗主题切换：只更新选项并重绘（OnRender 会刷新光标）
  useEffect(() => {
    const instance = osmdRef.current;
    if (instance === null || !loadedRef.current) return;
    try {
      instance.setOptions({ darkMode: dark });
      instance.render();
    } catch {
      // 主题重绘失败不影响已显示的谱面
    }
  }, [dark]);

  // 指示器开关
  useEffect(() => {
    const instance = osmdRef.current;
    if (instance === null || !loadedRef.current) return;
    applyCursorVisibility(showIndicator);
  }, [showIndicator, status, applyCursorVisibility]);

  // 谱面内容变化：停止播放、归零、清空光标时间表
  useEffect(() => {
    playRequestRef.current++;
    playerRef.current?.stop();
    setPlaying(false);
    setPosition(0);
    positionRef.current = 0;
    setAudioLoading(false);
    setAudioError('');
    cursorTimesRef.current = [];
    cursorStepRef.current = 0;
  }, [xml]);

  // 卸载：释放播放器与待执行的 rAF
  useEffect(
    () => () => {
      playRequestRef.current++;
      playerRef.current?.dispose();
      playerRef.current = null;
      if (cursorFrameRef.current !== null) cancelAnimationFrame(cursorFrameRef.current);
    },
    [],
  );

  // 播放中逐帧更新进度与指示器
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const loop = () => {
      const player = playerRef.current;
      if (player !== null) {
        const next = player.positionSec;
        setPosition(next);
        positionRef.current = next;
        syncCursorTo(next);
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [playing, syncCursorTo]);

  const startPlayback = useCallback(
    async (fromSec: number) => {
      if (parsed === null) return;
      let player = playerRef.current;
      if (player === null) {
        player = new ScorePlayer();
        playerRef.current = player;
      }
      const requestId = ++playRequestRef.current;
      setAudioLoading(true);
      setAudioError('');
      try {
        await player.play(parsed, fromSec, () => {
          setPlaying(false);
          setPosition(0);
          positionRef.current = 0;
          syncCursorTo(0);
        });
        if (requestId !== playRequestRef.current) return;
        setPlaying(true);
      } catch (err) {
        if (requestId !== playRequestRef.current) return;
        setPlaying(false);
        setAudioError(err instanceof Error ? err.message : String(err));
      } finally {
        setAudioLoading(false);
      }
    },
    [parsed, syncCursorTo],
  );

  const handleTogglePlayback = () => {
    if (parsed === null || audioLoading) return;
    if (playing) {
      const next = playerRef.current?.pause() ?? position;
      playRequestRef.current++;
      setPlaying(false);
      setPosition(next);
      positionRef.current = next;
      syncCursorTo(next);
      return;
    }
    const start = position >= parsed.durationSec - 0.01 ? 0 : position;
    void startPlayback(start);
  };

  const handleStop = () => {
    playRequestRef.current++;
    playerRef.current?.stop();
    setPlaying(false);
    setPosition(0);
    positionRef.current = 0;
    syncCursorTo(0);
  };

  const handleScrub = (value: number) => {
    if (parsed === null) return;
    if (!scrubbingRef.current) {
      scrubbingRef.current = true;
      wasPlayingRef.current = playing;
      if (playing) {
        playerRef.current?.pause();
        playRequestRef.current++;
        setPlaying(false);
      }
    }
    setPosition(value);
    positionRef.current = value;
    syncCursorTo(value);
  };

  const handleScrubCommit = (value: number) => {
    scrubbingRef.current = false;
    setPosition(value);
    positionRef.current = value;
    if (wasPlayingRef.current) {
      wasPlayingRef.current = false;
      void startPlayback(value);
    } else {
      playerRef.current?.seek(value);
      syncCursorTo(value);
    }
  };

  const seekTo = useCallback(
    (sec: number) => {
      if (parsed === null || audioLoading) return;
      const target = clamp(sec, 0, parsed.durationSec);
      setPosition(target);
      positionRef.current = target;
      playerRef.current?.seek(target);
      syncCursorTo(target);
    },
    [parsed, audioLoading, syncCursorTo],
  );

  const handleScoreClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (parsed === null || audioLoading) return;
    const down = pointerDownRef.current;
    pointerDownRef.current = null;
    if (
      down !== null &&
      Math.hypot(event.clientX - down.x, event.clientY - down.y) > CLICK_DRAG_TOLERANCE_PX
    ) {
      return;
    }
    // 包围盒命中：不依赖 SVG 元素是否接收 pointer-events，空白处也能定位
    let best: { index: number; ratio: number; area: number } | null = null;
    for (const group of measureGroupsRef.current) {
      const rect = group.element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      ) {
        continue;
      }
      const area = rect.width * rect.height;
      if (best === null || area < best.area) {
        best = {
          index: group.index,
          ratio: clamp((event.clientX - rect.left) / rect.width, 0, 0.999),
          area,
        };
      }
    }
    if (best === null) return;
    const start = parsed.measureStartsSec[best.index];
    if (start === undefined) return;
    const end = parsed.measureStartsSec[best.index + 1] ?? parsed.durationSec;
    seekTo(start + best.ratio * Math.max(0, end - start));
  };

  const measure = useMemo(() => {
    if (parsed === null || parsed.measureStartsSec.length === 0) return null;
    const starts = parsed.measureStartsSec;
    let low = 0;
    let high = starts.length - 1;
    let found = 0;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (starts[mid] <= position) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return { index: found + 1, total: starts.length };
  }, [parsed, position]);

  const duration = parsed?.durationSec ?? 0;
  const canPlay = parsed !== null;
  const indicatorAvailable = canPlay && status === 'ready';

  return (
    <div className={cn('flex min-h-0 flex-col', fill && 'h-full')}>
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 px-2 py-1.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleTogglePlayback}
            disabled={!canPlay || audioLoading}
            aria-label={playing ? t('preview.musicPause') : t('preview.musicPlay')}
            className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            {audioLoading ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : playing ? (
              <Pause className="size-3.5" />
            ) : (
              <Play className="size-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={handleStop}
            disabled={!canPlay || audioLoading || (!playing && position === 0)}
            aria-label={t('preview.musicStop')}
            className="flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Square className="size-3" />
          </button>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {t('preview.musicTime', {
              current: formatTime(position),
              total: formatTime(duration),
            })}
          </span>
          {measure !== null && (
            <span className="text-[11px] text-muted-foreground">
              {t('preview.musicMeasure', { index: measure.index, total: measure.total })}
            </span>
          )}
          <div className="flex-1" />
          <button
            type="button"
            onClick={() => setShowIndicator((value) => !value)}
            disabled={!indicatorAvailable}
            aria-pressed={showIndicator}
            aria-label={
              showIndicator ? t('preview.musicIndicatorHide') : t('preview.musicIndicatorShow')
            }
            title={
              showIndicator ? t('preview.musicIndicatorHide') : t('preview.musicIndicatorShow')
            }
            className={cn(
              'flex size-6 items-center justify-center rounded transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              showIndicator
                ? 'bg-muted text-primary-strong'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <ScanEye className="size-3.5" />
          </button>
        </div>
        <Slider
          aria-label={t('preview.musicSeek')}
          min={0}
          max={Math.max(duration, 0.01)}
          step={0.01}
          value={[position]}
          disabled={!canPlay || audioLoading}
          onValueChange={(values) => handleScrub(values[0] ?? 0)}
          onValueCommit={(values) => handleScrubCommit(values[0] ?? 0)}
          className="w-full"
        />
        {audioLoading && (
          <div className="text-[11px] text-muted-foreground">{t('preview.musicAudioLoading')}</div>
        )}
        {audioError !== '' && (
          <div className="break-all text-[11px] text-destructive">
            {t('preview.musicAudioFailed')}: {audioError}
          </div>
        )}
      </div>

      {!canPlay && (
        <div className="shrink-0 px-2 py-1 text-[11px] text-muted-foreground">
          {tooLarge ? t('preview.musicTooLarge') : t('preview.musicNoPlayback')}
        </div>
      )}

      <div
        className={cn(
          'relative min-h-0 flex-1 overflow-auto bg-background',
          !fill && 'max-h-[480px]',
        )}
        title={t('preview.musicCredit')}
      >
        <div
          ref={hostRef}
          className="min-w-[680px]"
          onPointerDown={(event) => {
            pointerDownRef.current = { x: event.clientX, y: event.clientY };
          }}
          onClick={handleScoreClick}
        />
        {status === 'loading' && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 bg-background/80 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('preview.musicLoading')}
          </div>
        )}
        {status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-background/90 px-4 text-center text-xs text-destructive">
            <TriangleAlert className="size-4" />
            <span>
              {tooLarge
                ? t('preview.musicTooLarge')
                : timewise
                  ? t('preview.musicTimewiseUnsupported')
                  : t('preview.musicRenderFailed')}
            </span>
            {error !== '' && (
              <span className="max-w-md break-all text-[11px] text-muted-foreground">{error}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
