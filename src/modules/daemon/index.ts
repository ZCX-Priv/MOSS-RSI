// src/modules/daemon/index.ts
// 守护进程模块：运行时维护 PID 文件。
// 信号退出统一由 CLI 入口（src/cli/commands.ts startForeground cleanup）负责，
// 避免多个 SIGINT/SIGTERM 监听竞态导致 kernel.stop() 未完成就提前 process.exit。

import { t } from '../../core/i18n';
import type { Module, ModuleContext } from '../../core/types';
import { currentProcessIdentity, removePidFile, writePidFile } from '../../utils/pid';
import type { ServerInstanceLike } from '../contracts';

class DaemonModule implements Module {
  private ctx!: ModuleContext;

  async initialize(ctx: ModuleContext): Promise<void> {
    this.ctx = ctx;
    const cfg = ctx.config.getAppConfig();
    if (!cfg.daemon.enabled) {
      ctx.logger.info(t('daemon.disabledByConfig'));
      return;
    }

    // 等待 server 启动后写入带端口的 PID 文件
    // server 模块在 daemon 之前初始化，这里直接 resolve
    const server = ctx.services.tryResolve<ServerInstanceLike>('server.instance');
    const port = server?.port ?? cfg.server.port;

    writePidFile(ctx.env.pidFile, {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      port,
      ...currentProcessIdentity(),
    });

    ctx.logger.info(t('daemon.initialized'), {
      pid: process.pid,
      port,
      pidFile: ctx.env.pidFile,
    });
  }

  async destroy(): Promise<void> {
    removePidFile(this.ctx.env.pidFile);
    this.ctx.logger.info(t('daemon.stopped'));
  }
}

export default (): Module => new DaemonModule();
