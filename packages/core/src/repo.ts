import type {
  ChangeRequest,
  Link,
  MemoryRecord,
  Project,
  ProjectRole,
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
