import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ClientSecretCredential } from '@azure/identity';
import { GraphChannelReader, MemoryChannelReader, type ChannelMessage } from './channels.js';
import { GraphClient } from './graph.js';
import { AzureKnowledgeSearch, loadKnowledgeDir, MemoryKnowledgeSearch, type KnowledgeSearch } from './knowledge.js';
import { createOpenAIClient, OpenAIEmbedder, OpenAIModelClient, type ModelClient, type ModelConfig } from './llm.js';
import { MemoryRepository } from './memoryRepo.js';
import { FakePlannerClient, GraphPlannerClient, type PlannerClient } from './planner.js';
import type { MilesRepository } from './repo.js';
import type { SeedData } from './seed.js';
import { SqlRepository, sqlConfig } from './sqlRepo.js';
import type { ToolDeps } from './tools.js';

type Env = Record<string, string | undefined>;

function need(env: Env, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`Missing setting ${name}. See docs/setup.md.`);
  return v;
}

export function modelConfigFromEnv(env: Env = process.env): ModelConfig {
  const provider = (env.MODEL_PROVIDER ?? 'openai') as ModelConfig['provider'];
  if (provider !== 'openai' && provider !== 'azure') throw new Error('MODEL_PROVIDER must be openai or azure.');
  return {
    provider,
    // Azure: no key means Microsoft Entra ID sign-in (the app's managed identity).
    ...(provider === 'openai' ? { apiKey: need(env, 'MODEL_API_KEY') } : env.MODEL_API_KEY ? { apiKey: env.MODEL_API_KEY } : {}),
    model: env.MODEL_NAME ?? 'gpt-4.1-mini',
    embeddingModel: env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
    ...(env.MODEL_ENDPOINT ? { endpoint: env.MODEL_ENDPOINT } : {}),
  };
}

/** True when settings are present for a model: an OpenAI key, or an Azure endpoint (key optional). */
export function modelConfigured(env: Env = process.env): boolean {
  return (env.MODEL_PROVIDER ?? 'openai') === 'azure' ? !!env.MODEL_ENDPOINT : !!env.MODEL_API_KEY;
}

export function modelFromEnv(env: Env = process.env): ModelClient {
  const cfg = modelConfigFromEnv(env);
  return new OpenAIModelClient(createOpenAIClient(cfg), cfg.model);
}

/**
 * Builds the tool dependencies.
 * MILES_DATA=memory (default): seed JSON + knowledge/ folder + fake Planner — no Azure needed.
 * MILES_DATA=azure: Azure SQL + Azure AI Search + Microsoft Graph.
 */
export async function toolDepsFromEnv(env: Env = process.env): Promise<ToolDeps> {
  const mode = env.MILES_DATA ?? 'memory';
  if (mode === 'memory') {
    // Relative to the working directory: the repo root locally, the app folder in Azure (bundles copy both in).
    const seedPath = resolve(env.MILES_SEED ?? 'db/seed/phoenix-unicorn.json');
    const knowledgeDir = resolve(env.MILES_KNOWLEDGE ?? 'knowledge');
    const seed = JSON.parse(readFileSync(seedPath, 'utf8')) as SeedData;
    const identities = env.MILES_IDENTITIES ? (JSON.parse(env.MILES_IDENTITIES) as Record<string, string>) : {};
    const channelPath = resolve(env.MILES_CHANNEL ?? 'db/seed/unicorn-channel.json');
    const messages = existsSync(channelPath) ? (JSON.parse(readFileSync(channelPath, 'utf8')) as { messages: ChannelMessage[] }).messages : [];
    return {
      repo: new MemoryRepository(seed, identities),
      knowledge: new MemoryKnowledgeSearch(loadKnowledgeDir(knowledgeDir)),
      planner: new FakePlannerClient(),
      channels: new MemoryChannelReader(messages),
    };
  }
  if (mode !== 'azure') throw new Error('MILES_DATA must be memory or azure.');

  const repo: MilesRepository = await SqlRepository.connect(sqlConfig(need(env, 'SQL_SERVER'), need(env, 'SQL_DATABASE')));
  const modelCfg = modelConfigFromEnv(env);
  const knowledge: KnowledgeSearch = new AzureKnowledgeSearch(
    need(env, 'SEARCH_ENDPOINT'),
    env.SEARCH_INDEX ?? 'miles-knowledge',
    need(env, 'SEARCH_API_KEY'),
    new OpenAIEmbedder(createOpenAIClient(modelCfg), modelCfg.embeddingModel),
  );
  const graph = new GraphClient(new ClientSecretCredential(need(env, 'GRAPH_TENANT_ID'), need(env, 'GRAPH_CLIENT_ID'), need(env, 'GRAPH_CLIENT_SECRET')));
  const planner: PlannerClient = new GraphPlannerClient(graph);
  return { repo, knowledge, planner, channels: new GraphChannelReader(graph) };
}
