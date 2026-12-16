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

/** Where a message was sent in Microsoft Teams. Filled in by the bot from the activity, never by the model. */
export interface TeamsPlace {
  /** The team's Microsoft 365 group ID (a GUID). */
  teamGroupId: string;
  /** The channel's ID, e.g. 19:…@thread.tacv2. */
  channelId: string;
  /** Set when the message was a reply in a thread: the thread's root message ID. */
  threadId?: string;
}

/** Who is asking. Always taken from the Microsoft Teams activity, never from model output. */
export interface Caller {
  aadObjectId: string;
  displayName?: string;
  /** The channel the person asked in, if they asked in a team channel. */
  place?: TeamsPlace;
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

/** Kinds a kickoff can draft. Lessons come from the PMO. */
export type KickoffKind = 'requirement' | 'prerequisite' | 'task' | 'risk';

/** Kinds a draft can hold: a kickoff's kinds, or decisions captured from a channel. */
export type DraftKind = KickoffKind | 'decision';

/** What a draft is for. Both are reviewed and approved on the same kind of card. */
export type DraftPurpose = 'kickoff' | 'decisions';

/** One drafted record. `ref` names it inside the draft (e.g. "r1") until approval gives it a real ID. */
export interface KickoffItem {
  ref: string;
  kind: DraftKind;
  title: string;
  detail?: string;
  /** The document section or lesson it comes from, cited on the card and in Planner. */
  source: string;
  severity?: 'low' | 'medium' | 'high';
  dueDate?: string;
  /** Decisions: when it was decided (YYYY-MM-DD). */
  decidedOn?: string;
  /** Decisions: a link to the channel message it was decided in. */
  sourceUrl?: string;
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
  /** Decisions: existing Planner tasks whose notes now mention the decision. */
  plannerNotesUpdated?: number;
}

export interface KickoffDraft {
  id: string;
  /** Kickoff drafts are KO-nnn, decision drafts DC-nnn. Older rows have no purpose: they are kickoffs. */
  purpose: DraftPurpose;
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
  kind: DraftKind;
  title: string;
  detail?: string;
  source: string;
  severity?: string;
  dueDate?: string;
  decidedOn?: string;
  status?: string;
}
