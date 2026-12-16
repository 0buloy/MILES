import { z } from 'zod';
import type { MilesRepository } from './repo.js';
import type { KickoffItem, KickoffKind, Lesson, LinkType, MemoryRecord, Project } from './types.js';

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

/** Which links a drafted item may have: from kind → link type → kinds it may point to. */
const LINK_RULES: Record<KickoffKind, Partial<Record<LinkType, Array<KickoffKind | 'lesson'>>>> = {
  requirement: { implemented_by: ['task'], has_risk: ['risk'] },
  prerequisite: { blocks: ['task'], has_risk: ['risk'], learned_from: ['lesson'] },
  task: { blocks: ['task'], has_risk: ['risk'], learned_from: ['lesson'] },
  risk: { learned_from: ['lesson'] },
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
type Target = { kind: KickoffKind | 'lesson' | MemoryRecord['kind'] };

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
      if (!allowed.includes(target.kind as KickoffKind | 'lesson')) {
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

/** Counts by kind, for answers and cards. */
export function kickoffCounts(items: KickoffItem[]): Record<KickoffKind, number> {
  const counts: Record<KickoffKind, number> = { requirement: 0, prerequisite: 0, task: 0, risk: 0 };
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
