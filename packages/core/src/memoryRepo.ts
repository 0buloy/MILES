import { MAX_TRACE_DEPTH, walkLinks, type MilesRepository } from './repo.js';
import { seedRecords, type SeedData } from './seed.js';
import type { ChangeRequest, Link, MemoryRecord, Project, ProjectRole, RecordKind, TraceRow, User } from './types.js';

/** In-memory project memory for tests and local development. */
export class MemoryRepository implements MilesRepository {
  private readonly records: Map<string, MemoryRecord>;
  private readonly changes = new Map<string, ChangeRequest>();
  private nextChange = 1;

  constructor(
    private readonly seed: SeedData,
    /** Maps a Microsoft Entra object ID to a seed user alias, e.g. { "<guid>": "maya" }. */
    private readonly identities: Record<string, string> = {},
  ) {
    this.records = new Map(seedRecords(seed).map((r) => [r.id, r]));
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
    return this.seed.links.filter((l) => l.from === id || l.to === id);
  }

  async traceImpact(projectId: string, requirementId: string, maxDepth = MAX_TRACE_DEPTH): Promise<TraceRow[]> {
    return walkLinks(requirementId, projectId, this.seed.links, this.records, maxDepth);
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
}
