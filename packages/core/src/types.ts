/** Project roles. PMO approves lessons; admins have no project role at all. */
export type Role = 'pm' | 'deputy' | 'member' | 'pmo';

/** Kinds of record held in project memory. */
export type RecordKind = 'requirement' | 'decision' | 'task' | 'risk' | 'lesson';

export type LinkType = 'implemented_by' | 'decided_by' | 'blocks' | 'has_risk' | 'learned_from';

export interface User {
  id: string;
  displayName: string;
  alias: string;
  /** Microsoft Entra object ID; filled in by scripts/setup-tenant.ts for the demo tenant. */
  aadObjectId?: string | null;
}

export interface Project {
  id: string;
  name: string;
  customer: string;
  mailbox: string;
  goLive: string;
  /** Microsoft 365 group and Microsoft Planner plan, filled in by setup. */
  groupId?: string | null;
  plannerPlanId?: string | null;
}

export interface ProjectRole {
  /** A project ID, or '*' for a cross-project role such as PMO. */
  projectId: string;
  userId: string;
  role: Role;
}

export interface MemoryRecord {
  id: string;
  kind: RecordKind;
  projectId: string;
  title: string;
  detail?: string;
  /** Where the record comes from, cited in explanations. */
  source: string;
  status?: string;
  severity?: string;
  decidedOn?: string;
}

export interface Link {
  from: string;
  to: string;
  type: LinkType;
}

/** One row of an impact trace: a record reached from the starting requirement. */
export interface TraceRow {
  record: MemoryRecord;
  depth: number;
  /** The record this one was reached from, and how. */
  parentId: string;
  viaLink: LinkType;
}

export type ChangeStatus = 'proposed' | 'confirmed' | 'approved' | 'rejected';

export interface ChangeRequest {
  id: string;
  projectId: string;
  title: string;
  /** The customer's words, kept as data. */
  sourceText: string;
  candidateRequirementIds: string[];
  requirementId?: string | null;
  status: ChangeStatus;
  impact?: TraceRow[] | null;
  explanation?: string | null;
  proposedBy: string;
  confirmedBy?: string | null;
  decidedBy?: string | null;
  decidedAt?: string | null;
  plannerTaskId?: string | null;
  createdAt: string;
}

/** Who is asking. Always taken from the Microsoft Teams activity, never from model output. */
export interface Caller {
  aadObjectId: string;
  displayName?: string;
}

/** A caller resolved against project memory. */
export interface ResolvedCaller {
  user: User;
  roles: ProjectRole[];
}

export interface KnowledgeHit {
  id: string;
  projectId: string;
  title: string;
  content: string;
  source: string;
  score: number;
}
