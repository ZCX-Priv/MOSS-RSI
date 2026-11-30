// src/modules/computer/install-proxy.ts
// cua-driver 安装下载代理：官方 install.ps1 支持 CUA_DRIVER_RS_DOWNLOAD_BASE_URL，
// 我们把下载请求转到本地代理，边转发 GitHub Releases 响应边统计真实字节进度。

const GITHUB_RELEASES = 'https://github.com/trycua/cua/releases/download';

export interface InstallDownloadProgress {
  received: number;
  total: number;
  asset: string | null;
}

export interface InstallerProxy {
  baseUrl: string;
  stop: () => void;
}

function streamWithProgress(
  upstream: Response,
  asset: string,
  onProgress: (progress: InstallDownloadProgress) => void,
): Response {
  const total = Number(upstream.headers.get('content-length') ?? '0') || 0;
  const body = upstream.body;
  if (!body) {
    return new Response(null, { status: upstream.status });
  }
  let received = 0;
  const reader = body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      if (value) {
        received += value.byteLength;
        if (asset.toLowerCase().endsWith('.zip')) {
          onProgress({ received, total, asset });
        }
        controller.enqueue(value);
      }
    },
    cancel(reason) {
      void reader.cancel(reason);
    },
  });
  return new Response(stream, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
      ...(total > 0 ? { 'content-length': String(total) } : {}),
    },
  });
}

/** 启动本地下载代理；返回 baseUrl（供 CUA_DRIVER_RS_DOWNLOAD_BASE_URL 使用） */
export async function startInstallerProxy(
  onProgress: (progress: InstallDownloadProgress) => void,
): Promise<InstallerProxy> {
  let server: ReturnType<typeof Bun.serve> | null = null;
  let lastError = '';
  for (let port = 49200; port < 49300; port += 1) {
    try {
      server = Bun.serve({
        hostname: '127.0.0.1',
        port,
        async fetch(req) {
          const url = new URL(req.url);
          if (req.method !== 'GET' || !url.pathname.startsWith('/dl/')) {
            return new Response('Not Found', { status: 404 });
          }
          const suffix = url.pathname.slice('/dl/'.length);
          if (!suffix || suffix.includes('..')) {
            return new Response('Bad Request', { status: 400 });
          }
          const asset = decodeURIComponent(suffix);
          try {
            const upstream = await fetch(`${GITHUB_RELEASES}/${suffix}`, {
              redirect: 'follow',
            });
            if (!upstream.ok) {
              return new Response(`upstream ${upstream.status}`, { status: 502 });
            }
            return streamWithProgress(upstream, asset, onProgress);
          } catch (err) {
            return new Response(err instanceof Error ? err.message : String(err), {
              status: 502,
            });
          }
        },
      });
      break;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      server = null;
    }
  }
  if (!server) {
    throw new Error(`无法启动安装下载代理：${lastError || 'no free port'}`);
  }
  const port = server.port;
  return {
    baseUrl: `http://127.0.0.1:${port}/dl`,
    stop: () => {
      try {
        server?.stop(true);
      } catch {
        // ignore
      }
    },
  };
}
