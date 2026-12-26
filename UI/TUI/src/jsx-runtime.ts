// UI/TUI/src/jsx-runtime.ts
// 插件场景的宿主 JSX 工厂：重新导出 TUI 自己的
// react/jsx-runtime，因此插件针对此子路径编译的 JSX 会产生
// React 19 元素（`Symbol.for('react.transitional.element')`）——唯一
// 此应用 reconciler 接受的 element flavor。插件若打包自己的
// 较旧的 React 会发出 `Symbol.for('react.element')`，并在首次渲染时崩溃。
//
// 插件 tsconfig：
//   "jsx": "react-jsx",
//   "jsxImportSource": "@moss/tui"
//
// Hooks 仍来自场景 props 注入的 `React`——本模块
// 仅覆盖元素创建。
export * from 'react/jsx-runtime';
