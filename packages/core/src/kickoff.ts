import { z } from 'zod';
import type { MilesRepository } from './repo.js';
import type { DraftKind, KickoffItem, Lesson, LinkType, MemoryRecord, Project } from './types.js';

/** Most items in one kickoff draft: enough for a proposal and bill of materials, small enough to review on a card. */
export const MAX_KICKOFF_ITEMS = 30;

const ref = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'not a real date');

export const kickoffItemSchema = z.object({
  ref: ref.describe('Short name for the item inside this draft, e.g. "r1", "p1", "t1". Links use it.'),
  kind: z.enum(['requirement', 'prerequisite', 'task', 'risk']),
  title: z.string().min(3).max(200),
  detail: z.string().max(1000).optional(),
  source: z.string().min(2).max(200).describe('The document section or lesson it comes from, e.g. "Unicorn Proposal v1, \\"2.1 Installation\\"" or "Lessons library, LES-001".'),
  severity: z.enum(['low', 'medium', 'high']).optional().describe('Risks only.'),
  dueDate: isoDate.optional().describe('YYYY-MM-DD, tasks and prerequisites only, on or before go-live.'),
  links: z
    .array(z.object({ to: ref, type: z.enum(['implemented_by', 'blocks', 'has_risk', 'learned_from']) }))
    .max(10)
    .default([])
    .describe('Outgoing links: to a ref in this draft, an existing record of the project, or an approved lesson ID.'),
});

/** Most decisions captured from one channel or thread at a time. */
export const MAX_DECISION_ITEMS = 15;

export const decisionItemSchema = z.object({
  ref: ref.describe('Short name for the decision inside this draft, e.g. "d1".'),
  title: z.string().min(3).max(200).describe('The decision as a statement, e.g. "Install Lyon before Pune".'),
  detail: z.string().max(1000).optional().describe('Why, and who decided, in one or two sentences.'),
  decidedOn: isoDate.describe('The date of the message where it was agreed (YYYY-MM-DD).'),
  source: z.string().min(2).max(200).describe('Where it was decided, e.g. "Project Unicorn channel General, Maya Chen, 2026-12-16".'),
  sourceUrl: z.string().max(1000).optional().describe('The webUrl of the message, from get_channel_discussion.'),
  affects: z.array(ref).max(10).default([]).describe('IDs of existing requirements or tasks of the project this decision changes or explains.'),
});

/** A decision as the model sends it, before it becomes a draft item. */
export type DecisionInput = z.infer<typeof decisionItemSchema>;

/** Decisions are stored as draft items whose decided_by links point from each affected record to the decision. */
export function decisionToItem(d: DecisionInput): KickoffItem {
  return {
    ref: d.ref,
    kind: 'decision',
    title: d.title,
    source: d.source,
    decidedOn: d.decidedOn,
    ...(d.detail ? { detail: d.detail } : {}),
    ...(d.sourceUrl ? { sourceUrl: d.sourceUrl } : {}),
    links: [...new Set(d.affects)].map((to) => ({ to, type: 'decided_by' as const })),
  };
}

/** Which links a drafted item may have: from kind → link type → kinds it may point to. */
const LINK_RULES: Record<DraftKind, Partial<Record<LinkType, Array<DraftKind | 'lesson'>>>> = {
  requirement: { implemented_by: ['task'], has_risk: ['risk'] },
  prerequisite: { blocks: ['task'], has_risk: ['risk'], learned_from: ['lesson'] },
  task: { blocks: ['task'], has_risk: ['risk'], learned_from: ['lesson'] },
  risk: { learned_from: ['lesson'] },
  // Stored the other way round: the affected requirement or task is "decided_by" the decision.
  decision: {},
};

/**
 * Turns links written from the wrong end into the right direction, e.g. a task "implemented_by" its
 * requirement becomes the requirement "implemented_by" the task. Only between items of the same draft,
 * and only when the reversed link is allowed and the original is not.
 */
export function normalizeKickoffLinks(items: KickoffItem[]): KickoffItem[] {
  const byRef = new Map(items.map((i) => [i.ref, i]));
  const out = items.map((i) => ({ ...i, links: [] as KickoffItem['links'] }));
  const outByRef = new Map(out.map((i) => [i.ref, i]));
  for (const item of items) {
    for (const link of item.links) {
      const target = byRef.get(link.to);
      const forward = target ? (LINK_RULES[item.kind][link.type] ?? []).includes(target.kind) : true;
      const reverse = target && (LINK_RULES[target.kind][link.type] ?? []).includes(item.kind);
      const [from, to] = !forward && reverse ? [outByRef.get(target.ref)!, item.ref] : [outByRef.get(item.ref)!, link.to];
      if (!from.links.some((l) => l.to === to && l.type === link.type)) from.links.push({ to, type: link.type });
    }
  }
  return out;
}

/** Plain-language link rules, given to the model with the kickoff inputs. */
export const KICKOFF_LINK_RULES = [
  'requirement implemented_by task (every task needs a requirement or a prerequisite pointing to it)',
  'prerequisite blocks task (the prerequisite must be done before the task starts)',
  'requirement, prerequisite or task has_risk risk',
  'prerequisite, task or risk learned_from lesson (for anything taken from an approved lesson; cite the lesson as the source)',
];

/** A link target: a ref in the draft, an existing record of the project, or an approved lesson. */
type Target = { kind: DraftKind | 'lesson' | MemoryRecord['kind'] };

export interface KickoffContext {
  project: Project;
  lessons: Lesson[];
  repo: MilesRepository;
}

/**
 * Checks a drafted kickoff before it is stored. Returns the problems found (empty when valid),
 * so the model can fix them all in one retry.
 */
export async function kickoffProblems(items: KickoffItem[], ctx: KickoffContext): Promise<string[]> {
  const problems: string[] = [];
  if (items.length === 0) problems.push('The draft has no items.');
  for (const item of items) if (item.kind === 'decision') problems.push(`${item.ref}: decisions are captured from a channel with propose_decisions, not in a kickoff.`);
  if (items.length > MAX_KICKOFF_ITEMS) problems.push(`The draft has ${items.length} items; the most is ${MAX_KICKOFF_ITEMS}. Merge small items.`);

  const byRef = new Map<string, KickoffItem>();
  for (const item of items) {
    if (byRef.has(item.ref)) problems.push(`The ref "${item.ref}" is used twice.`);
    byRef.set(item.ref, item);
  }
  const lessons = new Map(ctx.lessons.map((l) => [l.id, l]));

  const targetOf = async (to: string): Promise<Target | null> => {
    const own = byRef.get(to);
    if (own) return { kind: own.kind };
    if (lessons.has(to)) return { kind: 'lesson' };
    const rec = await ctx.repo.getRecord(to);
    if (rec && rec.projectId === ctx.project.id && rec.kind !== 'lesson') return { kind: rec.kind };
    return null;
  };

  for (const item of items) {
    if (item.dueDate && (item.kind === 'requirement' || item.kind === 'risk')) problems.push(`${item.ref}: only tasks and prerequisites have a due date.`);
    if (item.dueDate && item.dueDate > ctx.project.goLive) problems.push(`${item.ref}: due date ${item.dueDate} is after go-live (${ctx.project.goLive}).`);
    if (item.severity && item.kind !== 'risk') problems.push(`${item.ref}: only risks have a severity.`);
    for (const link of item.links) {
      const target = await targetOf(link.to);
      if (!target) {
        problems.push(`${item.ref}: link target "${link.to}" is not a ref in this draft, a record of ${ctx.project.id} or an approved lesson.`);
        continue;
      }
      const allowed = LINK_RULES[item.kind][link.type] ?? [];
      if (!allowed.includes(target.kind as DraftKind | 'lesson')) {
        problems.push(
          `${item.ref}: a ${item.kind} cannot have "${link.type}" to a ${target.kind}. Put each link on the item it starts from (e.g. a requirement's links hold { to: "<task ref>", type: "implemented_by" }). Rules: ${KICKOFF_LINK_RULES.join('; ')}.`,
        );
      }
    }
  }
  problems.push(...tasksWithoutReason(items).map((t) => `${t.ref} (task "${t.title}") has no reason: link a requirement to it with implemented_by, or a prerequisite with blocks.`));
  return problems;
}

/** Tasks no requirement or prerequisite in the draft points to. Every task Miles creates must say why it exists. */
export function tasksWithoutReason(items: KickoffItem[]): KickoffItem[] {
  const reasons = new Set<string>();
  for (const item of items) {
    for (const link of item.links) {
      if ((item.kind === 'requirement' && link.type === 'implemented_by') || (item.kind === 'prerequisite' && link.type === 'blocks')) reasons.add(link.to);
    }
  }
  return items.filter((i) => i.kind === 'task' && !reasons.has(i.ref));
}

/**
 * Checks captured decisions: each affects only existing requirements or tasks of the project,
 * was decided on a real date that is not in the future, and links only to a Teams message.
 */
export async function decisionProblems(
  items: KickoffItem[],
  ctx: { project: Project; repo: MilesRepository; today: string; inChannel: boolean },
): Promise<string[]> {
  const problems: string[] = [];
  const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const existing = await ctx.repo.getRecords(ctx.project.id, 'decision');
  const existingTitles = new Map(existing.map((r) => [norm(r.title), r.id]));
  if (items.length === 0) problems.push('There are no decisions to store.');
  if (items.length > MAX_DECISION_ITEMS) problems.push(`There are ${items.length} decisions; the most is ${MAX_DECISION_ITEMS}.`);
  const refs = new Set<string>();
  for (const item of items) {
    if (refs.has(item.ref)) problems.push(`The ref "${item.ref}" is used twice.`);
    refs.add(item.ref);
    if (item.decidedOn && item.decidedOn > ctx.today) problems.push(`${item.ref}: decidedOn ${item.decidedOn} is in the future.`);
    if (item.sourceUrl && !/^https:\/\/teams\.microsoft\.com\//.test(item.sourceUrl)) problems.push(`${item.ref}: sourceUrl must be the message's webUrl from get_channel_discussion.`);
    // Outside a channel there is no channel to read: a decision can only come from a discussion pasted into the chat.
    if (!ctx.inChannel && (item.sourceUrl || !/^pasted by\b/i.test(item.source))) {
      problems.push(`${item.ref}: outside a channel, decisions can only come from a discussion pasted into this chat (source "Pasted by <person>, <date>", no sourceUrl). Do not draft decisions from records or earlier answers; ask the person to @mention Miles in the channel or paste the discussion.`);
    }
    const same = existingTitles.get(norm(item.title)) ?? existing.find((r) => item.sourceUrl && r.detail?.includes(item.sourceUrl))?.id;
    if (same) problems.push(`${item.ref}: this decision is already recorded as ${same}. Leave it out.`);
    for (const link of item.links) {
      const rec = await ctx.repo.getRecord(link.to);
      if (!rec || rec.projectId !== ctx.project.id || (rec.kind !== 'requirement' && rec.kind !== 'task')) {
        problems.push(`${item.ref}: "${link.to}" is not a requirement or task of ${ctx.project.id}. Use IDs from list_records.`);
      }
    }
  }
  return problems;
}

/** Counts by kind, for answers and cards. */
export function kickoffCounts(items: KickoffItem[]): Record<DraftKind, number> {
  const counts: Record<DraftKind, number> = { requirement: 0, prerequisite: 0, task: 0, risk: 0, decision: 0 };
  for (const i of items) counts[i.kind]++;
  return counts;
}

/** The lesson IDs an item was taken from. */
export function lessonsOf(item: KickoffItem): string[] {
  return item.links.filter((l) => l.type === 'learned_from').map((l) => l.to);
}

/**
 * Microsoft Planner notes for a created task or prerequisite: why it exists, with sources,
 * so anyone opening the task in Planner sees the reason without asking.
 */
export function plannerNotes(opts: {
  item: KickoffItem;
  id: string;
  items: KickoffItem[];
  ids: Record<string, string>;
  lessons: Lesson[];
  kickoffId: string;
  approvedBy: string;
  approvedOn: string;
}): string {
  const { item, items, ids } = opts;
  const lines = [`${opts.id}: ${item.title}`];
  if (item.detail) lines.push(item.detail);
  lines.push(`Source: ${item.source}`);
  const why = items.flatMap((other) =>
    other.links
      .filter((l) => l.to === item.ref && ids[other.ref])
      .map((l) => `- ${l.type === 'blocks' ? 'Must be done first' : 'Needed for'}: ${ids[other.ref]} ${other.title} [${other.source}]`),
  );
  if (why.length) lines.push('Why this task exists:', ...why);
  const blocks = item.links.filter((l) => l.type === 'blocks').map((l) => ids[l.to] ?? l.to);
  if (blocks.length) lines.push(`Must be done before: ${blocks.join(', ')}`);
  for (const lessonId of lessonsOf(item)) {
    const lesson = opts.lessons.find((l) => l.id === lessonId);
    if (lesson) lines.push(`From lesson ${lesson.id}: ${lesson.title} [${lesson.source}]`);
  }
  lines.push(`Created by Miles from kickoff ${opts.kickoffId}, approved by ${opts.approvedBy} on ${opts.approvedOn}.`);
  return lines.join('\n');
}
