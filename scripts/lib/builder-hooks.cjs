// scripts/lib/builder-hooks.cjs
// electron-builder 打包钩子：仅在 MOSS_BUILD_HOOKS=1 时向 stdout 输出阶段标记行，
// 由 scripts/build.mjs 解析驱动打包进度条；其它调用方式零输出、无副作用。
// CommonJS：electron-builder 按 build/gui/app/package.json 的 type=commonjs 加载本模块。

'use strict';

function emit(event, payload) {
  if (process.env.MOSS_BUILD_HOOKS !== '1') return;
  try {
    process.stdout.write(`\n[moss-builder-hook] ${JSON.stringify({ event, ...payload })}\n`);
  } catch {
    // 进度标记写入失败不影响 electron-builder 正常打包
  }
}

module.exports = {
  beforePack(context) {
    emit('beforePack', { arch: context?.arch ?? null });
  },
  afterExtract(context) {
    emit('afterExtract', { arch: context?.arch ?? null });
  },
  afterPack(context) {
    emit('afterPack', { arch: context?.arch ?? null });
  },
  artifactBuildStarted(event) {
    emit('artifactBuildStarted', {
      target: event?.targetPresentableName ?? event?.target?.name ?? '',
      file: event?.file ?? '',
    });
  },
  artifactBuildCompleted(event) {
    emit('artifactBuildCompleted', {
      target: event?.target?.name ?? event?.targetPresentableName ?? '',
      file: event?.file ?? '',
    });
  },
};
