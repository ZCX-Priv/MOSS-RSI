// UI/TUI/src/view/themes.ts
// 主题宿主门面：MOSS 首版只提供内置主题（themeCatalog），没有插件运行时主题。
// 类型与 MOSS 的 `tuiThemes` 宿主同形，ThemeProvider/ThemePicker 的运行时快照
// 读取路径保持可用（空宿主 = 只有内置主题）。
import { type Theme, type ThemeColorKey } from '../theme';

/** 内置底版（运行时主题在其上覆盖颜色）。 */
type TuiThemeBase = 'light' | 'dark' | 'dark-ansi';

/** 运行时主题声明。 */
interface TuiThemeDescriptor {
  readonly name: string;
  readonly displayName?: string;
  readonly base: TuiThemeBase;
  readonly colors?: Readonly<Partial<Record<ThemeColorKey, string>>>;
}

/** 一条通过校验的运行时可注册主题。 */
export interface TuiThemeRegistration {
  readonly name: string;
  readonly displayName: string;
  readonly base: TuiThemeBase;
  readonly colors: Readonly<Partial<Theme>>;
}

/** 宿主读面。 */
export interface TuiThemeHost {
  register(descriptor: TuiThemeDescriptor): () => void;
  getSnapshot(): readonly TuiThemeRegistration[];
  resolve(name: string): Theme | undefined;
  subscribe(listener: () => void): () => void;
}
