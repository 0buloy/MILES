import type {
  ChangeRequest,
  KickoffDraft,
  DraftKind,
  Lesson,
  Link,
  LinkType,
  MemoryRecord,
  Project,
  ProjectRole,
  NewRecord,
  RecordKind,
  TraceRow,
  User,
} from './types.js';

/** Maximum number of links an impact trace follows from the starting requirement. */
export const MAX_TRACE_DEPTH = 4;

/**
 * Project memory. Implemented by MemoryRepository (tests, local dev) and
 * SqlRepository (Azure SQL; the trace is the recursive query in db/trace.sql).
 */
export interface MilesRepository {
  findUserByAadObjectId(aadObjectId: string): Promise<User | null>;
  getRoles(userId: string): Promise<ProjectRole[]>;
  listProjects(): Promise<Project[]>;
  getProject(projectId: string): Promise<Project | null>;
  getRequirements(projectId: string): Promise<MemoryRecord[]>;
  /** Requirements, decisions, tasks or risks of one project (lessons are not per project). */
  getRecords(projectId: string, kind: Exclude<RecordKind, 'lesson'>): Promise<MemoryRecord[]>;
  getRecord(id: string): Promise<MemoryRecord | null>;
  /** Links into and out of one record (e.g. which requirement a task implements). */
  getLinks(id: string): Promise<Link[]>;
  traceImpact(projectId: string, requirementId: string, maxDepth?: number): Promise<TraceRow[]>;
  createChangeRequest(change: Omit<ChangeRequest, 'id' | 'createdAt'>): Promise<ChangeRequest>;
  getChangeRequest(id: string): Promise<ChangeRequest | null>;
  updateChangeRequest(id: string, patch: Partial<Omit<ChangeRequest, 'id' | 'projectId' | 'createdAt'>>): Promise<ChangeRequest>;
  /** Approved lessons from every project, with their product, phase and issue-type tags. */
  getLessons(): Promise<Lesson[]>;
  createKickoffDraft(draft: Omit<KickoffDraft, 'id' | 'createdAt'>): Promise<KickoffDraft>;
  getKickoffDraft(id: string): Promise<KickoffDraft | null>;
  updateKickoffDraft(id: string, patch: Partial<Pick<KickoffDraft, 'status' | 'decidedBy' | 'decidedAt' | 'result'>>): Promise<KickoffDraft>;
  /**
   * Writes new records of one project with the next free IDs (REQ-UNI-01, PRE-UNI-01, …) and their links,
   * all or nothing. Links may name a new record by its ref or an existing record by its ID. Returns ref → ID.
   */
  createRecords(projectId: string, records: NewRecord[], links: Array<{ from: string; to: string; type: LinkType }>): Promise<Record<string, string>>;
  setPlannerTaskId(recordId: string, plannerTaskId: string): Promise<void>;
  /**
   * Demo reset: deletes a project's records, their links, its kickoff drafts and change requests.
   * Lessons stay. Returns the Planner task IDs that belonged to the deleted records, for the caller to delete.
   */
  resetProject(projectId: string): Promise<{ records: number; plannerTaskIds: string[] }>;
}

/** ID prefixes by kind, e.g. REQ-UNI-01. */
export const ID_PREFIX: Record<DraftKind, string> = { requirement: 'REQ', prerequisite: 'PRE', task: 'TSK', risk: 'RSK', decision: 'DEC' };

/** Next free IDs for new records, given the IDs a project already uses. Numbers are two digits or more. */
export function allocateIds(projectId: string, records: Array<Pick<NewRecord, 'ref' | 'kind'>>, existingIds: Iterable<string>): Record<string, string> {
  const next = new Map<string, number>();
  for (const id of existingIds) {
    const m = /^([A-Z]+)-([A-Za-z0-9_]+)-(\d+)$/.exec(id);
    if (!m || m[2] !== projectId) continue;
    next.set(m[1]!, Math.max(next.get(m[1]!) ?? 1, Number(m[3]) + 1));
  }
  const ids: Record<string, string> = {};
  for (const r of records) {
    const prefix = ID_PREFIX[r.kind];
    const n = next.get(prefix) ?? 1;
    next.set(prefix, n + 1);
    ids[r.ref] = `${prefix}-${projectId}-${String(n).padStart(2, '0')}`;
  }
  return ids;
}

/**
 * Breadth-first walk over outgoing links, the in-memory twin of db/trace.sql.
 * Each record appears once, at its shortest depth; links leaving the project are ignored.
 */
export function walkLinks(
  startId: string,
  projectId: string,
  links: Link[],
  records: Map<string, MemoryRecord>,
  maxDepth = MAX_TRACE_DEPTH,
): TraceRow[] {
  const seen = new Set<string>([startId]);
  const rows: TraceRow[] = [];
  let frontier = [startId];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const parentId of frontier) {
      for (const link of links) {
        if (link.from !== parentId || seen.has(link.to)) continue;
        const record = records.get(link.to);
        if (!record || record.projectId !== projectId) continue;
        seen.add(link.to);
        rows.push({ record, depth, parentId, viaLink: link.type });
        next.push(link.to);
      }
    }
    frontier = next;
  }
  return rows;
}

/** Counts of a trace by kind, used in summaries and evals. */
export function summarizeTrace(rows: TraceRow[]): Record<'task' | 'risk' | 'decision', string[]> {
  const out = { task: [] as string[], risk: [] as string[], decision: [] as string[] };
  for (const row of rows) {
    const kind = row.record.kind;
    if (kind === 'task' || kind === 'risk' || kind === 'decision') out[kind].push(row.record.id);
  }
  return out;
}
