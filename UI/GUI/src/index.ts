// UI/GUI/src/index.ts
// GUI 专属层入口：被 UI/WebUI 构建时通过 @gui 别名引入。

export { GuiTitlebar, type GuiTitlebarProps } from './titlebar/GuiTitlebar';
export {
  GUI_MENUS,
  GUI_RENDERER_ACTIONS,
  isRendererGuiAction,
  type GuiMenuId,
  type GuiMenuDefinition,
  type GuiMenuItem,
} from './titlebar/menus';
export {
  getGuiBridge,
  getGuiInfo,
  getGuiPlatform,
  isGuiRuntime,
  parseCssColorToHex,
  runMainGuiAction,
  syncGuiWindowChrome,
} from './bridge/gui-bridge';
export type { GuiAction, MossGuiApi, MossGuiInfo, MossGuiChromePayload } from './bridge/gui';
