// src/modules/server/routes/ui.test.ts
import { describe, expect, test } from 'bun:test';

import type { AppConfig } from '../../../core/types';
import type { UiKind } from '../../../core/ui-environment';
import type { HttpRequest, HttpResponse } from '../types';
import { createUiCapabilitiesHandler } from './ui';

function makeHandler(saved: UiKind | undefined, supported: UiKind[]) {
  const appConfig = { ui: saved ? { default: saved } : {} } as unknown as AppConfig;
  const config = { getAppConfig: () => appConfig };
  const cli = supported.includes('tui');
  const gui = supported.includes('gui');
  return createUiCapabilitiesHandler(config, () => ({ cli, gui, supported }));
}

async function call(
  handler: ReturnType<typeof createUiCapabilitiesHandler>,
): Promise<HttpResponse> {
  return handler({} as HttpRequest);
}

describe('GET /api/ui/capabilities', () => {
  test('只返回当前环境支持项并按优先级回退默认 UI', async () => {
    const response = await call(makeHandler('gui', ['tui', 'webui']));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      cli: true,
      gui: false,
      supported: ['tui', 'webui'],
      defaultUi: 'tui',
    });
  });

  test('保存的默认 UI 受支持时直接采用', async () => {
    const response = await call(makeHandler('webui', ['tui', 'gui', 'webui']));
    expect(response.body).toEqual({
      cli: true,
      gui: true,
      supported: ['tui', 'gui', 'webui'],
      defaultUi: 'webui',
    });
  });

  test('无任何支持环境时 defaultUi 为 null', async () => {
    const response = await call(makeHandler('gui', []));
    expect(response.body).toEqual({
      cli: false,
      gui: false,
      supported: [],
      defaultUi: null,
    });
  });
});
