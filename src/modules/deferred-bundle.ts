// src/modules/deferred-bundle.ts
// deferred 模块按需加载器：每个模块独立动态 import，未使用的模块代码不进入启动
// 静态闭包，也不会在 critical 就绪后被一次性全部求值/初始化。
//
// 历史实现把 11 个模块聚合成一个 599KB chunk 并全部预加载，导致 critical ready 后
// 事件循环仍被模块求值与初始化阻塞数秒（尤其冷盘/低配机）。这里改为按模块加载，
// 由 kernel.ensureModule(name) 在 idle 或首次路由/工具使用时触发。

import type { Module } from '../core/types';

export type DeferredModuleName =
  | 'remote'
  | 'computer'
  | 'browser'
  | 'update'
  | 'voice'
  | 'subagent'
  | 'im'
  | 'file-history'
  | 'daemon'
  | 'automation'
  | 'migration';

/** 按模块名动态 import 对应入口（每个 case 会被打包器拆成独立 chunk） */
export function loadDeferredModule(name: DeferredModuleName): Promise<{ default: () => Module }> {
  switch (name) {
    case 'remote':
      return import('./remote');
    case 'computer':
      return import('./computer');
    case 'browser':
      return import('./browser');
    case 'update':
      return import('./update');
    case 'voice':
      return import('./voice');
    case 'subagent':
      return import('./subagent');
    case 'im':
      return import('./im');
    case 'file-history':
      return import('./file-history');
    case 'daemon':
      return import('./daemon');
    case 'automation':
      return import('./automation');
    case 'migration':
      return import('./migration');
  }
}
