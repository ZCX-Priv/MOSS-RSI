// UI/ServerUI/vite.config.ts
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const backendPort = process.env.MOSS_BACKEND_PORT ?? '7766';
const backendHttp = `http://127.0.0.1:${backendPort}`;
const backendWs = `ws://127.0.0.1:${backendPort}`;

// ServerUI 构建产物输出到项目根 dist/server-ui/
// base 使用 /server-ui/：同时兼容后端 /server-ui/ 托管与 Electron 自定义协议 moss-server-ui://
export default defineConfig({
  base: '/server-ui/',
  plugins: [react()],
  build: {
    outDir: resolve(ROOT, '..', '..', 'dist', 'server-ui'),
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
    assetsDir: 'assets',
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': { target: backendHttp, changeOrigin: true },
      '/ws': { target: backendWs, ws: true },
    },
  },
});
