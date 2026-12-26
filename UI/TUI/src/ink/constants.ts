// UI/TUI/src/ink/constants.ts
/** 用于渲染节流与动画的共享帧间隔（约 60fps）。 */
export const FRAME_INTERVAL_MS = 16;

/**
 * 滚动排空帧的在途 pty 门限阈值（字节）。当 stdout 中未刷新
 * 输出超过此值时，排空帧会暂缓，而不是在缓慢的 ConPTY/ssh 链路上
 * 叠加延迟。大小设为一个全屏差异之上（100 列时约 4KB），
 * 因此门限只会在真正积压时触发，绝不会因单个
 * 在途帧触发。
 */
export const PTY_BACKLOG_BYTES = 8192;
