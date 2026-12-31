#!/usr/bin/env bun
// src/main.ts
// MOSS CLI 入口。
// 先导入 boot-clock 记录进程早期时刻，再动态导入 CLI：避免 version/help/status/stop
// 这类命令加载整个 kernel 模块图，同时让 startup-profiler 能看到 CLI/kernel 的 import 耗时。

import { markBoot } from './core/boot-clock';

async function main(): Promise<void> {
  markBoot('main.moduleEval');
  markBoot('cli.import.start');
  const { parseArgs, runCommand } = await import('./cli/commands');
  markBoot('cli.import.end');
  const parsed = parseArgs(process.argv);
  const code = await runCommand(parsed);
  if (code !== 0) {
    process.exit(code);
  }
  // 0 退出码：start --foreground 保持运行（不退出），其他命令成功完成
  // start --foreground 的 runCommand 返回永不 resolve 的 Promise，不会走到这里
}

main().catch((err) => {
  console.error('Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
