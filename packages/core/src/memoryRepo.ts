import { allocateIds, MAX_TRACE_DEPTH, walkLinks, type MilesRepository } from './repo.js';
import { seedRecords, type SeedData } from './seed.js';
import type {
  ChangeRequest,
  KickoffDraft,
  Lesson,
  Link,
  LinkType,
  MemoryRecord,
  NewRecord,
  Project,
  ProjectRole,
  RecordKind,
  TraceRow,
  User,
} from './types.js';

/** In-memory project memory for tests and local development. */
export class MemoryRepository implements MilesRepository {
  private readonly records: Map<string, MemoryRecord>;
  private readonly links: Link[];
  private readonly changes = new Map<string, ChangeRequest>();
  private nextChange = 1;
  private readonly kickoffs = new Map<string, KickoffDraft>();
  private nextKickoff = 1;

  constructor(
    private readonly seed: SeedData,
    /** Maps a Microsoft Entra object ID to a seed user alias, e.g. { "<guid>": "maya" }. */
    private readonly identities: Record<string, string> = {},
  ) {
    this.records = new Map(seedRecords(seed).map((r) => [r.id, r]));
    this.links = [...seed.links];
  }

  async findUserByAadObjectId(aadObjectId: string): Promise<User | null> {
    const alias = this.identities[aadObjectId];
    const user = this.seed.users.find((u) => u.aadObjectId === aadObjectId || (alias && u.alias === alias));
    return user ? { ...user, aadObjectId } : null;
  }

  async getRoles(userId: string): Promise<ProjectRole[]> {
    return this.seed.roles.filter((r) => r.userId === userId);
  }

  async listProjects(): Promise<Project[]> {
    return this.seed.projects;
  }

  async getProject(projectId: string): Promise<Project | null> {
    return this.seed.projects.find((p) => p.id === projectId) ?? null;
  }

  async getRequirements(projectId: string): Promise<MemoryRecord[]> {
    return this.getRecords(projectId, 'requirement');
  }

  async getRecords(projectId: string, kind: Exclude<RecordKind, 'lesson'>): Promise<MemoryRecord[]> {
    return [...this.records.values()].filter((r) => r.kind === kind && r.projectId === projectId).sort((a, b) => a.id.localeCompare(b.id));
  }

  async getRecord(id: string): Promise<MemoryRecord | null> {
    return this.records.get(id) ?? null;
  }

  async getLinks(id: string): Promise<Link[]> {
    return this.links.filter((l) => l.from === id || l.to === id);
  }

  async traceImpact(projectId: string, requirementId: string, maxDepth = MAX_TRACE_DEPTH): Promise<TraceRow[]> {
    return walkLinks(requirementId, projectId, this.links, this.records, maxDepth);
  }

  async createChangeRequest(change: Omit<ChangeRequest, 'id' | 'createdAt'>): Promise<ChangeRequest> {
    const id = `CR-${String(this.nextChange++).padStart(3, '0')}`;
    const created: ChangeRequest = { ...change, id, createdAt: new Date().toISOString() };
    this.changes.set(id, created);
    return created;
  }

  async getChangeRequest(id: string): Promise<ChangeRequest | null> {
    return this.changes.get(id) ?? null;
  }

  async updateChangeRequest(id: string, patch: Partial<ChangeRequest>): Promise<ChangeRequest> {
    const current = this.changes.get(id);
    if (!current) throw new Error(`Change request ${id} not found.`);
    const updated = { ...current, ...patch, id: current.id, projectId: current.projectId };
    this.changes.set(id, updated);
    return updated;
  }

  async getLessons(): Promise<Lesson[]> {
    return this.seed.lessons
      .filter((l) => l.status === 'approved')
      .map((l) => ({ id: l.id, projectId: l.fromProjectId, title: l.title, detail: l.detail, product: l.product, phase: l.phase, issueType: l.issueType, source: l.source }));
  }

  async createKickoffDraft(draft: Omit<KickoffDraft, 'id' | 'createdAt'>): Promise<KickoffDraft> {
    const id = `${draft.purpose === 'decisions' ? 'DC' : 'KO'}-${String(this.nextKickoff++).padStart(3, '0')}`;
    const created: KickoffDraft = { ...structuredClone(draft), id, createdAt: new Date().toISOString() };
    this.kickoffs.set(id, created);
    return structuredClone(created);
  }

  async getKickoffDraft(id: string): Promise<KickoffDraft | null> {
    const d = this.kickoffs.get(id);
    return d ? structuredClone(d) : null;
  }

  async updateKickoffDraft(id: string, patch: Partial<Pick<KickoffDraft, 'status' | 'decidedBy' | 'decidedAt' | 'result'>>): Promise<KickoffDraft> {
    const current = this.kickoffs.get(id);
    if (!current) throw new Error(`Kickoff ${id} not found.`);
    const updated = { ...current, ...structuredClone(patch) };
    this.kickoffs.set(id, updated);
    return structuredClone(updated);
  }

  async createRecords(projectId: string, records: NewRecord[], links: Array<{ from: string; to: string; type: LinkType }>): Promise<Record<string, string>> {
    const ids = allocateIds(projectId, records, this.records.keys());
    const resolve = (x: string) => ids[x] ?? x;
    for (const l of links) {
      for (const end of [resolve(l.from), resolve(l.to)]) if (!this.records.has(end) && !Object.values(ids).includes(end)) throw new Error(`Link to unknown record ${end}.`);
    }
    for (const r of records) {
      const { ref: _ref, ...rest } = r;
      this.records.set(ids[r.ref]!, { ...rest, id: ids[r.ref]!, projectId });
    }
    for (const l of links) this.links.push({ from: resolve(l.from), to: resolve(l.to), type: l.type });
    return ids;
  }

  async setPlannerTaskId(recordId: string, plannerTaskId: string): Promise<void> {
    const r = this.records.get(recordId);
    if (r) this.records.set(recordId, { ...r, plannerTaskId });
  }

  async resetProject(projectId: string): Promise<{ records: number; plannerTaskIds: string[] }> {
    const doomed = [...this.records.values()].filter((r) => r.projectId === projectId && r.kind !== 'lesson');
    const ids = new Set(doomed.map((r) => r.id));
    for (const id of ids) this.records.delete(id);
    this.links.splice(0, this.links.length, ...this.links.filter((l) => !ids.has(l.from) && !ids.has(l.to)));
    for (const [k, d] of this.kickoffs) if (d.projectId === projectId) this.kickoffs.delete(k);
    for (const [k, c] of this.changes) if (c.projectId === projectId) this.changes.delete(k);
    return { records: doomed.length, plannerTaskIds: doomed.flatMap((r) => (r.plannerTaskId ? [r.plannerTaskId] : [])) };
  }
}
