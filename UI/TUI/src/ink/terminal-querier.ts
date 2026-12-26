// UI/TUI/src/ink/terminal-querier.ts
/**
 * 查询终端并等待响应，无需超时机制。
 *
 * 终端查询（DECRQM、DA1、OSC 11 等）与键盘输入共享
 * stdin 流。响应序列在语法上可与按键事件区分，
 * 因此输入解析器能识别它们并分发到这里。
 *
 * 为避免超时，每批查询以 DA1 哨兵（CSI c）结尾——
 * 自 VT100 以来的每个终端都会响应 DA1，且终端
 * 按顺序回答查询。因此：若你的查询响应先于 DA1 到达，
 * 说明终端支持它；若 DA1 先到，则不支持。
 *
 * 用法：
 *   const [sync, grapheme] = await Promise.all([
 *     querier.send(decrqm(2026)),
 *     querier.send(decrqm(2027)),
 *     querier.flush(),
 *   ])
 *   // sync 和 grapheme 是 DECRPM 响应，若不支持则为 undefined
 */

import type { TerminalResponse } from './parse-keypress';
import { csi } from './termio/csi';
import { osc } from './termio/osc';

/** 一个终端查询：出站请求序列，配对一个
 *  能识别预期入站响应的匹配器。由 `decrqm()`、
 *  `oscColor()`、`kittyKeyboard()` 等构建。 */
export type TerminalQuery<T extends TerminalResponse = TerminalResponse> = {
  /** 要写入 stdout 的转义序列 */
  request: string;
  /** 识别入站流中的预期响应 */
  match: (r: TerminalResponse) => r is T;
  /** 可应答此查询的响应类型，与 `match` 分开声明
   *  （谓词无法被内省）。输入解析器通过
   *  {@link TerminalQuerier.pendingResponseTypes} 读取它，将
   *  有歧义的回复尾部绑定到实际等待应答的查询上。 */
  responseType: TerminalResponse['type'];
};

type DecrpmResponse = Extract<TerminalResponse, { type: 'decrpm' }>;
type Da1Response = Extract<TerminalResponse, { type: 'da1' }>;
type KittyGraphicsResponse = Extract<TerminalResponse, { type: 'kittyGraphics' }>;
type TerminalPixelSizeResponse = Extract<TerminalResponse, { type: 'terminalPixelSize' }>;
type CursorPosResponse = Extract<TerminalResponse, { type: 'cursorPosition' }>;
type OscResponse = Extract<TerminalResponse, { type: 'osc' }>;
type XtversionResponse = Extract<TerminalResponse, { type: 'xtversion' }>;

// -- 查询构建器 --

/**
 * DECRQM：请求 DEC 私有模式状态（CSI ? mode $ p）。
 * 终端以 DECRPM（CSI ? mode ; status $ y）回复或忽略。
 * @param mode - 要查询的 DEC 私有模式编号。
 * @returns 响应为 mode 的 DECRPM 回复的查询。
 */
export function decrqm(mode: number): TerminalQuery<DecrpmResponse> {
  return {
    request: csi(`?${mode}$p`),
    match: (r): r is DecrpmResponse => r.type === 'decrpm' && r.mode === mode,
    responseType: 'decrpm',
  };
}

/**
 * 用一个透明的 1×1 RGBA 像素查询 Kitty 图形协议的直接数据
 * 支持。终端会在回复中回显图像 id。
 */
export function kittyGraphics(imageId: number): TerminalQuery<KittyGraphicsResponse> {
  const id = Number.isSafeInteger(imageId) && imageId > 0 ? imageId : 31;
  return {
    // 不带 zlib 的探测：某些终端接受这个极小的压缩像素
    // 但在解压更大的有效渲染器上传时会崩溃。
    request: `\u001b_Gi=${id},s=1,v=1,a=q,t=d,f=32;AAAAAA==\u001b\\`,
    match: (r): r is KittyGraphicsResponse => r.type === 'kittyGraphics' && r.imageId === id,
    responseType: 'kittyGraphics',
  };
}

/** XTWINOPS：查询单个终端单元格的物理像素尺寸。 */
export function terminalCellSizePixels(): TerminalQuery<TerminalPixelSizeResponse> {
  return {
    request: csi('16t'),
    match: (r): r is TerminalPixelSizeResponse =>
      r.type === 'terminalPixelSize' && r.scope === 'cell',
    responseType: 'terminalPixelSize',
  };
}

/** XTWINOPS：查询终端文本区域的物理像素尺寸。 */
export function terminalWindowSizePixels(): TerminalQuery<TerminalPixelSizeResponse> {
  return {
    request: csi('14t'),
    match: (r): r is TerminalPixelSizeResponse =>
      r.type === 'terminalPixelSize' && r.scope === 'window',
    responseType: 'terminalPixelSize',
  };
}

/**
 * DECXCPR：请求光标位置并带上 DEC 私有标记（CSI ? 6 n）。
 * 终端以 CSI ? row ; col [ ; page ] R 回复。`?` 标记至关重要 ——
 * 普通的 DSR 形式（CSI 6 n → CSI row;col R）会与
 * 修饰过的 F3 键（Shift+F3 = CSI 1;2 R 等）产生歧义。
 * @returns 一个其响应为光标位置回复的查询。
 */
export function cursorPosition(): TerminalQuery<CursorPosResponse> {
  return {
    request: csi('?6n'),
    match: (r): r is CursorPosResponse => r.type === 'cursorPosition',
    responseType: 'cursorPosition',
  };
}

/**
 * OSC 动态颜色查询（例如 OSC 11 查询背景色，OSC 10 查询前景色）。
 * `?` 数据槽请求终端回复当前值。
 * @param code - 要查询的 OSC 颜色码（10 = 前景色，11 = 背景色，等等）。
 * @returns 响应为 OSC 颜色回复的查询。
 */
export function oscColor(code: number): TerminalQuery<OscResponse> {
  return {
    request: osc(code, '?'),
    match: (r): r is OscResponse => r.type === 'osc' && r.code === code,
    responseType: 'osc',
  };
}

/**
 * XTVERSION：请求终端名称/版本（CSI > 0 q）。
 * 终端以 DCS > | name ST 回复（例如 "xterm.js(5.5.0)"），或忽略。
 * 这能穿透 SSH——查询通过 pty 传输，而不是环境变量，
 * 因此即使 TERM_PROGRAM 未被转发，也能识别 *客户端* 终端。
 * 用于检测 xterm.js 以进行滚轮滚动补偿。
 * @returns 一个响应为 XTVERSION 回复的查询。
 */
export function xtversion(): TerminalQuery<XtversionResponse> {
  return {
    request: csi('>0q'),
    match: (r): r is XtversionResponse => r.type === 'xtversion',
    responseType: 'xtversion',
  };
}

// -- 查询器 --

/** 哨兵请求序列（DA1）。保持内部使用；由 flush() 写出。 */
const SENTINEL = csi('c');

type Pending =
  | {
      kind: 'query';
      match: (r: TerminalResponse) => boolean;
      responseType: TerminalResponse['type'];
      resolve: (r: TerminalResponse | undefined) => void;
      releaseRawMode: () => void;
    }
  | { kind: 'sentinel'; resolve: (attributes?: Da1Response) => void; releaseRawMode: () => void };

/**
 * 向 stdout 发送终端查询并解析其响应，使用
 * flush() 哨兵屏障，使查询永不会超时。
 */
export class TerminalQuerier {
  /**
   * 按发送顺序交错排列的查询与哨兵队列。终端
   * 按顺序响应，因此每个 flush() 屏障只排空在其之前入队的
   * 查询——来自独立调用方的并发批次保持隔离。
   */
  private queue: Pending[] = [];

  /**
   * 由 dispose() 设置。dispose 后的 send()/flush() 不得触碰
   * 终端：它们会在退出漏斗的清理已恢复规范模式之后
   * 重新启用原始模式（holdRawMode）并发出查询字节——
   * 回复随后会泄漏到 shell 中（#507）。解析为
   * "no answer" 使调用方的 .then() 链保持惰性而非挂起。
   */
  private disposed = false;
  private suspended = false;

  constructor(
    private stdout: NodeJS.WriteStream,
    private setRawMode?: (enabled: boolean) => void,
  ) {}

  /** 终端查询 I/O 是否因外部进程交接而暂停。 */
  get isSuspended(): boolean {
    return this.suspended;
  }

  /**
   * 供输入解析器使用的在途证据（只读观察）：当至少一个查询
   * 或 flush 哨兵仍在等待其回复时为 true。
   * 纯观察性质——不改变队列语义。
   */
  get hasPending(): boolean {
    return this.queue.length > 0;
  }

  /**
   * 供输入解析器使用的在途证据（只读观察）：仍在等待回复的查询的
   * 响应类型；当 flush() 哨兵仍未闭合时还包括 `da1`
   * （DA1 是解除该等待的回复）。
   *
   * 有意将其绑定到查询生命周期。一个“最近发送过某些东西”的布尔值
   * 会让任意近期查询为可能根本不属于任何查询的字节授权认领，
   * 因此解析器接收的是预期类型：只有当回复尾部的形状能够补全为
   * 其中一种类型时才会被认领，而由哨兵解除的查询在其 promise
   * 落定的瞬间就停止计数。纯粹是观察性的——队列语义
   * 不受影响。
   */
  get pendingResponseTypes(): ReadonlySet<TerminalResponse['type']> {
    const types = new Set<TerminalResponse['type']>();
    for (const pending of this.queue) {
      if (pending.kind === 'query') types.add(pending.responseType);
      else types.add('da1');
    }
    return types;
  }

  private holdRawMode(): () => void {
    this.setRawMode?.(true);
    return () => this.setRawMode?.(false);
  }

  /**
   * 发送查询并等待其响应。
   *
   * 当 `query.match` 匹配到传入的 TerminalResponse 时以该响应
   * resolve；若在任何匹配响应之前到达 flush() 哨兵，
   * 则以 `undefined` resolve（意味着终端忽略了该查询）。
   *
   * 永不 reject；永不自行超时。如果你从不调用 flush()
   * 且终端不响应，promise 会保持挂起。
   * @param query - 要发送并等待响应的查询。
   * @returns 匹配的响应；若终端在下一个 flush() 哨兵之前
   *   未作答则为 undefined。
   */
  send<T extends TerminalResponse>(query: TerminalQuery<T>): Promise<T | undefined> {
    if (this.disposed || this.suspended) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      this.queue.push({
        kind: 'query',
        match: query.match,
        responseType: query.responseType,
        resolve: (r) => resolve(r as T | undefined),
        releaseRawMode: this.holdRawMode(),
      });
      this.stdout.write(query.request);
    });
  }

  /** 注册一个有界查询，其请求将被插入到有序帧中。
   * 调用方必须立即写出请求，或在帧被放弃时取消它。
   */
  prepare<T extends TerminalResponse>(
    query: TerminalQuery<T>,
    timeoutMs: number,
  ): {
    request: string;
    response: Promise<T | undefined>;
    cancel: () => void;
  } {
    if (this.disposed || this.suspended) {
      return { request: '', response: Promise.resolve(undefined), cancel: () => {} };
    }
    let cancel = () => {};
    const response = new Promise<T | undefined>((resolve) => {
      const release = this.holdRawMode();
      const pending: Pending = {
        kind: 'query',
        match: query.match,
        responseType: query.responseType,
        resolve: (r) => resolve(r as T | undefined),
        releaseRawMode: () => {
          clearTimeout(timer);
          release();
        },
      };
      cancel = () => {
        const index = this.queue.indexOf(pending);
        if (index < 0) return;
        this.queue.splice(index, 1);
        pending.resolve(undefined);
        pending.releaseRawMode();
      };
      const timer = setTimeout(cancel, timeoutMs);
      timer.unref?.();
      this.queue.push(pending);
    });
    return { request: query.request, response, cancel: () => cancel() };
  }

  /**
   * 发送 DA1 哨兵。在 DA1 响应到达时解析。
   *
   * 副作用：DA1 到达时所有仍挂起的查询都会以 `undefined`
   * 解析（终端未响应 → 不支持
   * 该查询）。这是使 send() 无需超时的屏障。
   *
   * 没有挂起查询时也可安全调用——仍会等待一次往返。
   */
  flush(): Promise<void>;
  flush(options: { attributes: true }): Promise<Da1Response | undefined>;
  flush(options?: { attributes: true }): Promise<void | Da1Response> {
    if (this.disposed || this.suspended) return Promise.resolve();
    return new Promise((resolve) => {
      this.queue.push({
        kind: 'sentinel',
        resolve: (attributes) => resolve(options?.attributes ? attributes : undefined),
        releaseRawMode: this.holdRawMode(),
      });
      this.stdout.write(SENTINEL);
    });
  }

  /** 当其所属应用卸载时，解析并释放所有待处理查询。 */
  dispose(): void {
    this.disposed = true;
    this.suspended = true;
    this.drainPending();
  }

  /**
   * 接收未应答任何待处理查询的响应——例如在未抑制失败时
   * 发送的放置命令所引出的 Kitty 图形错误。
   */
  onUnsolicited: ((r: TerminalResponse) => void) | undefined = undefined;

  /**
   * 派发从 stdin 解析出的响应。由 App.tsx 的
   * processKeysInBatch 对每个 `kind: 'response'` 项调用。
   *
   * 匹配策略：
   * - 首先，尝试匹配一个待处理查询（FIFO，首个匹配胜出）。
   *   这允许调用方在想要 DA1 参数时显式 send(da1())——单独一次 DA1 写入
   *   意味着终端会发送*两个* DA1 响应。第一个匹配显式查询；
   *   第二个（未匹配）触发哨兵。
   * - 否则，如果这是 DA1，则触发*第一个*待处理哨兵：
   *   以 undefined 结算该哨兵之前排队的任何查询
   *   （终端回答了 DA1 却没有回答它们 → 不支持），
   *   并通知其 flush() 完成。仅排空到第一个哨兵，可在多个调用方
   *   有并发查询在途时保持后续批次完整。
   * - 未经请求的响应（无匹配、无哨兵）在设置了
   *   {@link onUnsolicited} 时发送给它，否则丢弃。
   * @param r - 从 stdin 解析出的响应。
   */
  onResponse(r: TerminalResponse): void {
    if (this.suspended) return;
    const idx = this.queue.findIndex((p) => p.kind === 'query' && p.match(r));
    if (idx !== -1) {
      const [q] = this.queue.splice(idx, 1);
      if (q?.kind === 'query') {
        q.resolve(r);
        q.releaseRawMode();
      }
      return;
    }

    if (r.type === 'da1') {
      const s = this.queue.findIndex((p) => p.kind === 'sentinel');
      if (s === -1) {
        this.onUnsolicited?.(r);
        return;
      }
      for (const p of this.queue.splice(0, s + 1)) {
        if (p.kind === 'query') p.resolve(undefined);
        else p.resolve(r);
        p.releaseRawMode();
      }
      return;
    }
    this.onUnsolicited?.(r);
  }

  /**
   * 在 stdin 交给其他进程之前结算未完成的查询。
   * 一旦子进程拥有终端，它们的回复便无法再可靠路由；
   * 之后的查询在交接后仍可用。
   */
  suspend(): void {
    if (this.disposed) return;
    this.suspended = true;
    this.drainPending();
  }

  /** 在调用方的终端回复隔离结束后恢复查询。 */
  resume(): void {
    if (!this.disposed) this.suspended = false;
  }

  private drainPending(): void {
    for (const pending of this.queue.splice(0)) {
      if (pending.kind === 'query') pending.resolve(undefined);
      else pending.resolve();
      pending.releaseRawMode();
    }
  }
}
