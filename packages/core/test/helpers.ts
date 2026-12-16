import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MemoryChannelReader, type ChannelMessage } from '../src/channels.js';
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
    channels: new MemoryChannelReader((JSON.parse(readFileSync(root('db/seed/unicorn-channel.json'), 'utf8')) as { messages: ChannelMessage[] }).messages),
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

/** Unicorn starts empty in the seed (the kickoff creates its records); tests that need one Unicorn record add it. */
export function withUnicornRecords(seed: SeedData): void {
  seed.tasks.push({ id: 'TSK-UNI-01', projectId: 'UNI', title: 'Ship appliances to sites', status: 'not started', source: 'Unicorn plan' });
  seed.risks.push({ id: 'RSK-UNI-01', projectId: 'UNI', title: 'Site firewall changes not ready for installation', severity: 'high', source: 'Unicorn risk register' });
  seed.requirements.push({ id: 'REQ-UNI-01', projectId: 'UNI', title: 'Install network appliances at three sites', source: 'Unicorn Proposal v1, §2.1' });
}

/** Give Project Unicorn a Planner plan, so approvals create (fake) Planner tasks. */
export function withUnicornPlan(seed: SeedData): void {
  seed.projects.find((p) => p.id === 'UNI')!.plannerPlanId = 'plan-uni';
}

/** A valid kickoff draft for Project Unicorn, as the model would send it to propose_kickoff. */
export function unicornDraft() {
  return {
    projectId: 'UNI',
    items: [
      {
        ref: 'r1', kind: 'requirement', title: 'Install network appliances at Osaka, Pune and Lyon', source: 'Unicorn Proposal v1, "2.1 Installation"',
        links: [{ to: 't1', type: 'implemented_by' }, { to: 't2', type: 'implemented_by' }, { to: 'k1', type: 'has_risk' }],
      },
      { ref: 'r2', kind: 'requirement', title: 'Central monitoring dashboard', source: 'Unicorn Proposal v1, "2.2 Monitoring"', links: [{ to: 't3', type: 'implemented_by' }] },
      {
        ref: 'p1', kind: 'prerequisite', title: "Confirm firewall access with each site's IT team", detail: 'Request and confirm the management ports two weeks before installation.',
        source: 'Lessons library, LES-001', dueDate: '2027-03-29', links: [{ to: 't2', type: 'blocks' }, { to: 'LES-001', type: 'learned_from' }],
      },
      { ref: 't1', kind: 'task', title: 'Ship appliances to sites', source: 'Unicorn Bill of Materials v1, "BOM-1 Network appliances"', dueDate: '2027-03-22', links: [] },
      { ref: 't2', kind: 'task', title: 'Install appliances at Osaka', source: 'Unicorn Proposal v1, "2.3 Schedule"', dueDate: '2027-04-12', links: [] },
      { ref: 't3', kind: 'task', title: 'Activate monitoring licences', source: 'Unicorn Bill of Materials v1, "BOM-3 Monitoring licences"', dueDate: '2027-04-09', links: [] },
      { ref: 'k1', kind: 'risk', title: 'Site power feeds not ready', severity: 'medium', source: 'Unicorn Bill of Materials v1, "BOM-2 Rack and cabling kits"', links: [] },
    ],
  };
}

/** The Project Unicorn team and channel, as the bot reads them from a Teams activity. */
export const UNI_GROUP = '00000000-0000-0000-0000-00000000a11c';
export const unicornChannel = { teamGroupId: UNI_GROUP, channelId: '19:general@thread.tacv2' };

/** Unicorn with a team (group ID) and a Planner plan, so decisions can be captured in its channel. */
export function withUnicornTeam(seed: SeedData): void {
  withUnicornPlan(seed);
  seed.projects.find((p) => p.id === 'UNI')!.groupId = UNI_GROUP;
}
