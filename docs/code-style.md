# MOSS 代码规范

本规范适用于 MOSS 仓库中全部自有代码文件。所有规则均已通过根级 Prettier、ESLint 与 `scripts/check-style.mjs` 工具化；提交前应保证 `npm run verify` 通过。

## 一、适用范围

- 覆盖：`src/`、`electron/`、`scripts/`、`bin/`、`browser-extension/`、`UI/WebUI/`、`UI/TUI/`、`UI/ServerUI/`、`UI/GUI/` 中的自有代码文件：
  - `.ts`、`.tsx`、`.js`、`.jsx`、`.mjs`、`.cjs`、`.css`、`.html`，以及 `electron/gui/win32-devtools-icon.ps1`。
- 排除（不格式化、不翻译注释、不做风格检查）：
  - `node_modules/`、`dist/`、`UI/WebUI/dev-dist/`、`electron-dist/`、`release/`、`build/`、`.cache/`、`UI/TUI/.cache/`、`.git/`；
  - `.moss/`、`.trae/`、`.qoder/`、`.codebuddy/`、`.screenshots/`、`__system__/`、`tmp/`；
  - `研究/`、`prd/`、`Starter.txt`、`agent/`、`skills/`（内容资产/提示词库，不属于产品代码）；
  - 第三方 vendored 文件：`UI/WebUI/public/{draco,libarchive,spessasynth,soundfonts}/`、`UI/WebUI/src/styles/shadcn-tailwind.css`；
  - 依赖锁文件与配置文件（仅版本升级时同步 `package.json` / `package-lock.json`）。
- 不重命名运行时绑定名与框架入口（见「例外清单」）。

## 二、排版与编码

统一由根级 `.editorconfig`、`.prettierrc.json`、`.prettierignore` 定义：

- 编码：UTF-8 无 BOM；行尾 LF；文件末尾单个换行；无行尾空格。
- 缩进：2 空格；禁止 Tab 缩进。
- 语句结尾必须带分号；JS/TS 字符串使用单引号；JSX 属性使用双引号。
- 行宽上限 100；多行结构使用尾逗号（`trailingComma: "all"`）。
- 箭头函数参数始终带括号（`arrowParens: "always"`）。
- 常规注释与代码块之间保留一个空行；文件结尾不留多余空行。

### 文件头

- `.ts`、`.tsx`、`.js`、`.jsx`、`.mjs`、`.cjs` 首行（shebang 文件为第 2 行）必须是：
  ```ts
  // <仓库相对路径>
  ```
  例如：`// UI/WebUI/src/main.tsx`。可在其下追加模块职责说明。
- `.css` 首行使用 `/* <仓库相对路径> */` 或 `/* <仓库相对路径>` 开头的块注释。
- `.ps1` 首行使用 `# <仓库相对路径>`。
- `.html` 保持 `<!doctype html>` 在首行，不强制路径注释。
- 严禁保留 `// webui/...` 等迁移前旧路径（`dist/webui/` 为合法构建输出路径）。

## 三、命名规范

采用分层 kebab 方案：

| 类别 | 规则 | 示例 |
|---|---|---|
| React 组件文件 | `PascalCase.tsx` | `SettingsPage.tsx`、`AlertDialog.tsx` |
| Hooks | `useXxx.ts`（camelCase） | `useConfig.ts`、`useTheme.ts` |
| 其余 TS/JS/MJS/CJS 模块 | `kebab-case` | `theme-transition.ts`、`check-style.mjs` |
| 目录（源码内） | `kebab-case` | `side-panel`、`native-ts` |
| 测试文件 | `<模块名>.test.ts(x)` | `stream-buffer.test.ts` |
| 类型声明 | `<模块名>.d.ts` | `renderer-shims.d.ts` |
| 角色后缀 | `.worker.ts` | `highlight.worker.ts` |

- 单段小写文件名（如 `kernel.ts`、`paths.ts`、`moss.js`）属于合法 kebab 形式。
- 禁止非 hook 的多词 camelCase 模块文件名（如 `activityPrefs.ts`、`colorMix.ts`）、禁止 `sidePanel` / `Chat` 等混用目录名。
- 变量/函数使用 camelCase；类型/接口/组件使用 PascalCase；模块级常量使用 `UPPER_SNAKE_CASE`；布尔值以 `is/has/can/should` 等前缀表达。

### 例外清单

- 入口/配置/框架约定：`index.ts`、`main.ts`、`main.tsx`、`preload.ts`、`entry.tsx`、`ink.tsx`、`vite.config.ts`、`tool.json`、`manifest.json`。
- 运行时标识目录：`src/modules/tools/run_code/`、`src/modules/tools/use_command/`（工具/命令名由运行时决定）。
- 浏览器扩展清单引用文件：`browser-extension/{background,offscreen,popup}.{js,html,css}`。
- 顶层产品目录：`UI/WebUI`、`UI/TUI`、`UI/ServerUI`、`UI/GUI`。
- `.d.ts` 环境声明名与第三方类型文件名。

## 四、导入与模块规范

- TS/TSX 源码内统一使用**相对路径且不带脚本扩展名**：`./foo`、`../bar`；禁止 `@/`、`@gui`、`@core/`、`@utils/`、`@cli/`、`@plugins/` 等路径别名；导入 TS/TSX 模块时禁止显式 `.js`、`.jsx`、`.ts`、`.tsx`、`.cjs` 后缀。
  - 静态资源（CSS/JSON 等）保留其必要扩展名，如 `./styles/global.css`。
  - Vite/Node 配置从 TS 导入 Node 原生 ESM 脚本（如 `./scripts/copy-music-assets.mjs`）时保留 `.mjs` 扩展名（加载器要求）。
  - WebUI 的 `tsconfig.json`、`vite.config.ts`、`components.json` 保留 `@/*` 映射仅用于兼容后续 shadcn CLI；代码内禁止使用，生成后的组件需改为相对路径。
- Node 原生 ESM 脚本（`scripts/*.mjs`、`UI/TUI/scripts/*.mjs`、`UI/WebUI/scripts/*.mjs`）的相对导入必须显式带 `.mjs` 扩展名。
- Node 内置模块统一使用 `node:` 前缀：`node:fs`、`node:path`、`node:crypto` 等。
- 导入顺序（由 `eslint-plugin-simple-import-sort` 自动保持）：
  1. 副作用导入（CSS/全局补丁；保持原有相对顺序，置于文件顶部）；
  2. `node:` 内置模块；
  3. 第三方依赖包；
  4. 相对父目录导入（`../`）；
  5. 相对同级/索引导入（`./`）。
- 仅类型导入统一使用 `import type`；值与类型混合导入使用内联 `type`：
  ```ts
  import type { AppConfig } from './types';
  import { readFileSync, type Stats } from 'node:fs';
  ```
- 禁止循环依赖与跨层反向引用：UI 分层方向为 `components → hooks/store/lib → api → types`；后端模块通过内核服务契约（`ServiceRegistry` / `EventBus` / `src/modules/contracts.ts`）协作，不直接耦合其他模组内部实现。

## 五、TypeScript 规范

- 所有 TS 项目统一严格基线：`strict: true`、`noImplicitAny: true`、`strictNullChecks: true`、`noFallthroughCasesInSwitch: true`、`forceConsistentCasingInFileNames: true`、`skipLibCheck: true`、`esModuleInterop: true`；各运行时 `target` / `module` / `jsx` 保留既有差异。
- **禁止显式 `any`**：使用真实类型、泛型或 `unknown` + 类型收窄；`Bun.spawn` / `Bun.spawnSync` / `Bun.serve` 直接使用 `bun-types` 类型。
- **禁止 `@ts-ignore` / `@ts-nocheck`**：确需抑制时使用带原因说明的 `@ts-expect-error -- <原因>`；ESLint 强制描述长度。
- 禁止滥用 `as` 双重断言；仅允许在系统边界（外部 IO、第三方 SDK 反序列化）使用 `unknown` 收窄后再断言。
- 优先使用 `const`；避免 `var`；`switch` 不得意外贯穿（fallthrough）。
- 导入/导出模块保持纯类型或纯运行时职责清晰；不保留未使用的失效 lint 禁用指令。

## 六、注释规范

- 全部自有代码注释统一使用**中文**（包括 TUI `ink`、`native-ts` 等模块）；英文注释必须翻译为中文。
- JSDoc 标签保留英文（`@param`、`@returns`、`@throws`、`@deprecated`、`@example` 等），说明文字使用中文。
- 允许保留英文原文的内容：
  - 许可证/版权/SPDX/第三方归属声明；
  - 协议字段名、命令示例、URL、代码标识符、类型/函数名；
  - 字符串字面量（提示文案、日志、错误信息、测试数据）。
- 注释解释「为什么」而非复述代码；公共 API 使用 JSDoc 说明参数、返回值与异常。
- 禁止注释掉的死代码；禁止与实现矛盾的过期注释。

## 七、架构与导出规范

### 后端（`src/`）

- 模组目录：`src/modules/<kebab>/`，`index.ts` 默认导出实现 `Module` 契约的对象（`initialize` / `destroy` / 可选 `warmup`）；纯辅助逻辑放在同目录 kebab-case 文件中。
- 内置工具：`src/modules/tools/<tool>/`，包含 `tool.json` + `index.ts`（默认导出工具契约）；共享能力放 `shared/`。
- 类型契约：跨模组契约放 `src/modules/contracts.ts`；模组私有类型放各自 `types.ts`。
- 版本信息统一来自根 `package.json`：构建期常量使用 `src/core/app-version.ts` 的 `APP_VERSION`；CLI/`/api/version`/update 运行时读取 `package.json`。
- 除上述契约入口外，其余模块使用具名导出。

### 前端（`UI/`）

- 分层：`api/`（HTTP/WS 客户端与契约类型）、`types/`（跨页面共享类型，如 `src/types/api.ts`）、`lib/`（无 React 依赖工具函数，统一替代旧 `utils/`）、`hooks/`（业务 hooks `useXxx.ts`）、`store/`（全局状态，WebUI 使用 Zustand + IndexedDB）、`components/`（PascalCase 组件）、`i18n/`、`styles/`。
- TUI 采用 MOSS 原生分层：`api/`（HTTP/WS/协议/自举）、`store/prefs.ts`（本地偏好）、`view/`（原生运行时、事件模型、投影与视图契约）、`ink/`（终端渲染器）；`components/`/`screens/` 保持原界面样式与布局，不保留 adapter/ports 与 moss-adapter 层。
- React 组件、hooks、工具函数统一**具名导出**（`export function Foo`）；仅框架契约允许默认导出（Vite 配置、环境声明 `.d.ts`、后端模组/工具契约、沙箱运行时显式契约）。
- 组件文件单一职责；props 类型就近定义并显式标注；Hooks 遵循 React 规则，禁止条件调用。
- 样式：Tailwind CSS 4 + CSS 变量主题；全局样式放 `styles/`，组件级复杂样式放相邻 CSS/模块；不直接内联颜色值，使用既有设计令牌。

### Electron、脚本与浏览器扩展

- `electron/`：主进程/preload/GUI 辅助模块使用 kebab-case 文件名与具名导出；IPC 契约集中定义。
- `scripts/*.mjs`：Node ESM 脚本，kebab-case，保留 `.mjs` 导入扩展名；使用 `node:` 内置模块。
- `browser-extension/`：Manifest V3 文件命名遵守清单引用；保持浏览器扩展环境脚本约束（`background.js`/`offscreen.js`/`popup.js` 为经典脚本）。
- `UI/WebUI/compat/polyfills.js`：面向旧浏览器的 ES5 兼容补丁，保持 ES5 语法与 `'use strict'`。

## 八、测试规范

- 测试使用 `bun:test`，与源码同目录放置，命名 `<模块名>.test.ts(x)`。
- 测试名使用中文或描述性英文短句，结构遵循 Arrange-Act-Assert；每个测试只验证一个行为。
- 根测试运行：`npm test`；WebUI 测试运行：`bun test UI/WebUI/src`（需要 DOM 全局环境，可通过预加载脚本提供 `window`/`document` 桩）。

## 九、工具与门禁

| 命令 | 作用 |
|---|---|
| `npm run format` | Prettier 全量写入范围内代码文件 |
| `npm run format:check` | 校验排版是否全部符合规范 |
| `npm run lint` | ESLint 检查导入顺序、`import type`、`any`、`@ts-*` |
| `npm run lint:fix` | ESLint 自动修复可修复项 |
| `npm run style:check` | 自建硬约束检查（命名/文件头/编码/导入路径/注释语言/版本/旧路径） |
| `npm run typecheck` | 根 + WebUI + TUI + ServerUI + Electron 类型检查 |
| `npm run verify` | format:check + lint + style:check + typecheck + 构建（不打包）+ TUI 自检 |

CI（`.github/workflows/gui.yml`）在构建前执行 Typecheck 与 Style check；未通过不得合并/发布。

## 十、已知例外与工具兼容

- WebUI `@/*` 别名仅保留在 `tsconfig.json` / `vite.config.ts` / `components.json` 供 shadcn CLI，代码禁止使用。
- 运行时绑定名（扩展文件、入口文件、工具/命令目录名、资源环境声明名）不参与 kebab 重命名。
- `UI/TUI/scripts/render-regress.mjs` 中示例项目版本、协议/依赖版本、`config.version`、OpenAPI `info.version` 不属于应用版本，不随应用升级改动。
- 若 Prettier 对声明文件或沙箱内嵌模板产生破坏，使用文件级 `.prettierignore` / `prettier-ignore` 并在此登记。
