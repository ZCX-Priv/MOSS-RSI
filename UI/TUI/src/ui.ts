// UI/TUI/src/ui.ts
/**
 * 为 MOSS 设置主题的公共渲染表面。
 *
 * `Box` 和 `Text` 是本地渲染器的主题感知包装，因此
 * 组件可以一致地使用 `color="subtle"` 风格的语义主题键。
 */
export { wrappedRender as render, renderSync, createRoot } from './ink/root';
export type { RenderOptions, Instance, Root } from './ink/root';
export { ThemeProvider, useTheme } from './components/design-system/ThemeProvider';
export { ThemedBox as Box } from './components/design-system/ThemedBox';
export { ThemedText as Text } from './components/design-system/ThemedText';
export { InputCaret } from './components/design-system/InputCaret';
export { Spacer } from './ink/components/Spacer';
export { Newline, type Props as NewlineProps } from './ink/components/Newline';
export { NoSelect } from './ink/components/NoSelect';
export { Image, type ImageProps } from './ink/components/Image';
export type { TerminalImageSource } from './ink/terminal-image';
export { AlternateScreen } from './ink/components/AlternateScreen';
export { ScrollBox, type ScrollBoxProps, type ScrollBoxHandle } from './ink/components/ScrollBox';
export { useInput } from './ink/hooks/useInput';
export { useDeclaredCursor, useNativeCursor } from './ink/hooks/useDeclaredCursor';
export { useCopyOnSelect } from './ink/hooks/useCopyOnSelect';
export { useStdin } from './ink/hooks/useStdin';
export { useApp } from './ink/hooks/useApp';
export { useAnimationFrame } from './ink/hooks/useAnimationFrame';
export { useTerminalSize } from './ink/hooks/useTerminalSize';
export {
  useTerminalImages,
  useTerminalImageCapability,
  useTerminalImageCellSize,
  useTerminalImageProtocol,
} from './ink/hooks/useTerminalImages';
export { useBlink } from './hooks/useBlink';
export { Ansi } from './ink/Ansi';
export type { Key } from './ink/events/input-event';
