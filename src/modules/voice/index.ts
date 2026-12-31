// src/modules/voice/index.ts
// Voice 模块入口：注册 VoiceServiceImpl 到 ServiceNames.VOICE_SERVICE。
//
// 语音输入默认关闭（appConfig.voice.enabled=false）；模块初始化只做轻量注册，
// sherpa-onnx 运行时异步预热（不阻塞内核启动与其他模块）。

import type { Module, ModuleContext } from '../../core/types';
import { ServiceNames } from '../../core/types';
import { VoiceServiceImpl } from './service';

class VoiceModule implements Module {
  private service: VoiceServiceImpl | null = null;

  async initialize(ctx: ModuleContext): Promise<void> {
    const service = new VoiceServiceImpl({
      logger: ctx.logger,
      config: ctx.config,
      dataDir: ctx.env.dataDir,
    });
    this.service = service;

    ctx.services.register(ServiceNames.VOICE_SERVICE, service, { scope: 'voice' });

    // 不在 initialize 同步扫描模型目录/加载运行时：日志只用轻量配置；
    // 运行时加载移到模块 warmup（首次 /api/voice/status 先快速返回）。
    ctx.logger.info('voice module initialized', {
      enabled: ctx.config.getAppConfig().voice?.enabled === true,
      modelsRoot: ctx.env.dataDir,
    });
  }

  /** 后台预热原生运行时（不阻塞模块初始化与首次状态查询） */
  async warmup(): Promise<void> {
    this.service?.warmup();
  }

  async destroy(): Promise<void> {
    this.service = null;
  }
}

export default (): Module => new VoiceModule();

export { VoiceServiceImpl } from './service';
export { VOICE_MODEL_CATALOG, defaultModelId, findModelDef } from './catalog';
export type {
  VoiceService,
  VoiceSession,
  VoiceStatus,
  VoiceModelStatus,
  VoiceResult,
  VoiceLocalEngine,
} from './types';
