/** Project roles. PMO approves lessons; admins have no project role at all. */
export type Role = 'pm' | 'deputy' | 'member' | 'pmo';

/** Kinds of record held in project memory. A prerequisite is something that must be true before a task can start. */
export type RecordKind = 'requirement' | 'decision' | 'prerequisite' | 'task' | 'risk' | 'lesson';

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
  /** Tasks and prerequisites: when it is due (YYYY-MM-DD). */
  dueDate?: string;
  /** Tasks and prerequisites: the Microsoft Planner task created for it. */
  plannerTaskId?: string;
}

/** An approved lesson from an earlier project, tagged so a kickoff can find it. */
export interface Lesson {
  id: string;
  /** The project the lesson was learned on. */
  projectId: string;
  title: string;
  detail: string;
  product: string;
  phase: string;
  issueType: string;
  source: string;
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

/** Kinds a kickoff can draft. Decisions come from meetings (feature 3), lessons from the PMO. */
export type KickoffKind = 'requirement' | 'prerequisite' | 'task' | 'risk';

/** One drafted record. `ref` names it inside the draft (e.g. "r1") until approval gives it a real ID. */
export interface KickoffItem {
  ref: string;
  kind: KickoffKind;
  title: string;
  detail?: string;
  /** The document section or lesson it comes from, cited on the card and in Planner. */
  source: string;
  severity?: 'low' | 'medium' | 'high';
  dueDate?: string;
  /** Outgoing links: to another ref in the draft, an existing record of the project, or an approved lesson. */
  links: Array<{ to: string; type: LinkType }>;
}

export type KickoffStatus = 'proposed' | 'approved' | 'rejected';

/** What an approved kickoff created. */
export interface KickoffResult {
  /** Draft ref → record ID. */
  ids: Record<string, string>;
  plannerTasks: number;
  plannerFailures: number;
}

export interface KickoffDraft {
  id: string;
  projectId: string;
  status: KickoffStatus;
  items: KickoffItem[];
  proposedBy: string;
  decidedBy?: string | null;
  decidedAt?: string | null;
  result?: KickoffResult | null;
  createdAt: string;
}

/** A new record to write, with its outgoing links, as an approved kickoff creates them. */
export interface NewRecord {
  ref: string;
  kind: KickoffKind;
  title: string;
  detail?: string;
  source: string;
  severity?: string;
  dueDate?: string;
  status?: string;
}
