// src/modules/llm/providers/index.ts
// Provider 注册表。

import { t } from '../../../core/i18n';
import type { LLMProvider, ProviderFormat } from '../types';
import { AnthropicProvider } from './anthropic';
import { GeminiProvider } from './gemini';
import { OpenAIChatProvider } from './openai-chat';
import { OpenAIResponsesProvider } from './openai-responses';

const registry = new Map<ProviderFormat, LLMProvider>();

export function getProvider(format: ProviderFormat): LLMProvider {
  const cached = registry.get(format);
  if (cached) return cached;

  let provider: LLMProvider;
  switch (format) {
    case 'openai-chat':
      provider = new OpenAIChatProvider();
      break;
    case 'openai-responses':
      provider = new OpenAIResponsesProvider();
      break;
    case 'anthropic':
      provider = new AnthropicProvider();
      break;
    case 'gemini':
      provider = new GeminiProvider();
      break;
    default:
      throw new Error(t('llm.unknownProviderFormat', { format: String(format) }));
  }
  registry.set(format, provider);
  return provider;
}

export { OpenAIChatProvider, OpenAIResponsesProvider, AnthropicProvider, GeminiProvider };
