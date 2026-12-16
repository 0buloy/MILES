import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelConfigFromEnv, modelConfigured } from '../src/config.js';
import { createOpenAIClient } from '../src/llm.js';

afterEach(() => vi.unstubAllGlobals());

describe('model settings', () => {
  it('needs a key for OpenAI', () => {
    expect(() => modelConfigFromEnv({ MODEL_PROVIDER: 'openai' })).toThrow(/MODEL_API_KEY/);
    expect(modelConfigured({ MODEL_PROVIDER: 'openai' })).toBe(false);
    expect(modelConfigured({ MODEL_API_KEY: 'k' })).toBe(true);
  });

  it('needs only an endpoint for Azure; no key means Microsoft Entra ID sign-in', () => {
    const cfg = modelConfigFromEnv({ MODEL_PROVIDER: 'azure', MODEL_ENDPOINT: 'https://x.openai.azure.com' });
    expect(cfg.apiKey).toBeUndefined();
    expect(modelConfigured({ MODEL_PROVIDER: 'azure', MODEL_ENDPOINT: 'https://x.openai.azure.com' })).toBe(true);
    expect(modelConfigured({ MODEL_PROVIDER: 'azure' })).toBe(false);
  });

  it('rejects unknown providers', () => {
    expect(() => modelConfigFromEnv({ MODEL_PROVIDER: 'other', MODEL_API_KEY: 'k' })).toThrow(/openai or azure/);
  });
});

describe('Azure OpenAI client', () => {
  it('sends a Microsoft Entra ID token as the bearer to the v1 endpoint', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
      return new Response(JSON.stringify({ object: 'list', data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    let calls = 0;
    const client = createOpenAIClient(
      { provider: 'azure', endpoint: 'https://miles-ai.openai.azure.com/', model: 'gpt-4.1-mini', embeddingModel: 'text-embedding-3-small' },
      async () => `entra-token-${++calls}`,
    );
    await client.models.list();
    expect(seen[0]).toEqual({ url: 'https://miles-ai.openai.azure.com/openai/v1/models', auth: 'Bearer entra-token-1' });
  });

  it('refuses OpenAI without a key', () => {
    expect(() => createOpenAIClient({ provider: 'openai', model: 'm', embeddingModel: 'e' })).toThrow(/MODEL_API_KEY/);
  });
});
