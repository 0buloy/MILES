import type { Link, MemoryRecord, Project, ProjectRole, User } from './types.js';

/** Shape of db/seed/*.json, the single source for the in-memory store and db/seed.sql. */
export interface SeedData {
  users: User[];
  projects: Project[];
  roles: ProjectRole[];
  requirements: Array<Omit<MemoryRecord, 'kind'>>;
  decisions: Array<Omit<MemoryRecord, 'kind'>>;
  tasks: Array<Omit<MemoryRecord, 'kind'>>;
  risks: Array<Omit<MemoryRecord, 'kind'>>;
  lessons: Array<{
    id: string;
    fromProjectId: string;
    title: string;
    detail: string;
    product: string;
    phase: string;
    issueType: string;
    approvedBy: string | null;
    status: string;
    source: string;
  }>;
  links: Link[];
}

/** All records of a seed, tagged with their kind. Lessons belong to the project they came from. */
export function seedRecords(seed: SeedData): MemoryRecord[] {
  return [
    ...seed.requirements.map((r) => ({ ...r, kind: 'requirement' as const })),
    ...seed.decisions.map((r) => ({ ...r, kind: 'decision' as const })),
    ...seed.tasks.map((r) => ({ ...r, kind: 'task' as const })),
    ...seed.risks.map((r) => ({ ...r, kind: 'risk' as const })),
    ...seed.lessons.map((l) => ({
      id: l.id,
      kind: 'lesson' as const,
      projectId: l.fromProjectId,
      title: l.title,
      detail: l.detail,
      source: l.source,
      status: l.status,
    })),
  ];
}
