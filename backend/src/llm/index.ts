// Chat provider chosen by LLM_PROVIDER (SSM /stockai/{stage}/llm-provider), created once per cold start
// so the watsonx IAM token cache survives between invocations.
import { config, type Config } from '../lib/config';
import { createReplicate } from './replicate';
import { LLMError, type LLMProvider } from './types';
import { createWatsonx } from './watsonx';

export function createProvider(c: Config): LLMProvider {
  if (c.LLM_PROVIDER === 'replicate') {
    if (!c.REPLICATE_API_KEY) throw new LLMError('config', 'REPLICATE_API_KEY is not set');
    return createReplicate({ apiKey: c.REPLICATE_API_KEY, model: c.LLM_MODEL });
  }
  if (!c.WATSONX_API_KEY || !c.WATSONX_PROJECT_ID || !c.WATSONX_URL) {
    throw new LLMError('config', 'WATSONX_API_KEY, WATSONX_PROJECT_ID and WATSONX_URL must be set');
  }
  return createWatsonx({ apiKey: c.WATSONX_API_KEY, projectId: c.WATSONX_PROJECT_ID, url: c.WATSONX_URL, model: c.WATSONX_MODEL });
}

let provider: LLMProvider | undefined;

export function getProvider(): LLMProvider {
  provider ??= createProvider(config);
  return provider;
}

export type { LLMProvider } from './types';
