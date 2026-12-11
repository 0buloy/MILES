import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadKnowledgeDir, MemoryKnowledgeSearch } from '../src/knowledge.js';
import type { ModelClient, ModelRequest, ModelTurn } from '../src/llm.js';
import { MemoryRepository } from '../src/memoryRepo.js';
import { FakePlannerClient } from '../src/planner.js';
import type { SeedData } from '../src/seed.js';
import type { ToolDeps } from '../src/tools.js';
import type { Caller } from '../src/types.js';

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));

export function loadSeed(): SeedData {
  return JSON.parse(readFileSync(root('db/seed/phoenix-unicorn.json'), 'utf8')) as SeedData;
}

export const IDS = { maya: 'oid-maya', arjun: 'oid-arjun', lena: 'oid-lena', sam: 'oid-sam' } as const;
export const caller = (who: keyof typeof IDS): Caller => ({ aadObjectId: IDS[who] });

export function makeDeps(mutate?: (seed: SeedData) => void): ToolDeps & { planner: FakePlannerClient } {
  const seed = loadSeed();
  mutate?.(seed);
  const identities = Object.fromEntries(Object.entries(IDS).map(([alias, oid]) => [oid, alias]));
  return {
    repo: new MemoryRepository(seed, identities),
    knowledge: new MemoryKnowledgeSearch(loadKnowledgeDir(root('knowledge'))),
    planner: new FakePlannerClient(),
  };
}

/** A model that plays back scripted turns and records every request it receives. */
export class ScriptedModel implements ModelClient {
  readonly requests: ModelRequest[] = [];
  private i = 0;
  constructor(private readonly turns: Array<Omit<ModelTurn, 'responseId'>>) {}

  async respond(request: ModelRequest): Promise<ModelTurn> {
    this.requests.push(request);
    const turn = this.turns[this.i] ?? { text: 'done', calls: [] };
    this.i++;
    return { responseId: `resp-${this.i}`, ...turn };
  }
}

export const call = (name: string, args: unknown, id = name) => ({ callId: `call-${id}`, name, arguments: JSON.stringify(args) });
