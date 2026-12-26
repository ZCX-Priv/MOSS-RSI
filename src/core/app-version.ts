// src/core/app-version.ts
// 应用版本单一来源：直接读取根 package.json，构建时由打包器内联。

import pkg from '../../package.json';

export const APP_VERSION: string = typeof pkg.version === 'string' ? pkg.version.trim() : '0.0.0';
