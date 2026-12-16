import { kickoffCounts, lessonsOf } from './kickoff.js';
import type { ChangeRequest, DraftKind, KickoffDraft, KickoffItem, MemoryRecord } from './types.js';

/** Adaptive Card JSON (schema 1.5, Universal Actions). */
export type AdaptiveCard = Record<string, unknown> & { type: 'AdaptiveCard' };

const card = (body: unknown[], actions: unknown[] = []): AdaptiveCard => ({
  type: 'AdaptiveCard',
  $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
  version: '1.5',
  body,
  ...(actions.length ? { actions } : {}),
});

const text = (t: string, extra: Record<string, unknown> = {}) => ({ type: 'TextBlock', text: t, wrap: true, ...extra });

export const VERB_CONFIRM = 'miles.confirmRequirement';
export const VERB_DECIDE = 'miles.decideChange';
export const VERB_KICKOFF = 'miles.decideKickoff';

/** Input ID of an item's tick box on the kickoff card. */
export const KICKOFF_TOGGLE_PREFIX = 'item_';

/** Step 1: the PM confirms which requirement a change touches. Sent only to someone who can approve. */
export function confirmRequirementCard(change: ChangeRequest, candidates: MemoryRecord[]): AdaptiveCard {
  return card(
    [
      text(`Proposed change ${change.id}`, { weight: 'Bolder', size: 'Medium' }),
      text(change.title),
      { type: 'Container', style: 'emphasis', items: [text(change.sourceText, { isSubtle: true, size: 'Small' })] },
      text('Which requirement does this change touch?', { weight: 'Bolder', spacing: 'Medium' }),
      ...candidates.map((r) => text(`**${r.id}** ${r.title} — _${r.source}_`, { size: 'Small' })),
    ],
    candidates.map((r) => ({
      type: 'Action.Execute',
      title: `Confirm ${r.id}`,
      verb: VERB_CONFIRM,
      data: { changeId: change.id, requirementId: r.id },
    })),
  );
}

/**
 * Step 2: the impact and the decision. Approve and Reject appear only when `canApprove`;
 * the server checks the role again when a button is pressed.
 */
export function proposalCard(change: ChangeRequest, explanation: string, canApprove: boolean): AdaptiveCard {
  const rows = change.impact ?? [];
  const facts = (['task', 'risk', 'decision'] as const).map((k) => ({
    title: `${k[0]!.toUpperCase()}${k.slice(1)}s`,
    value: String(rows.filter((r) => r.record.kind === k).length),
  }));
  return card(
    [
      text(`Impact of ${change.id}: ${change.title}`, { weight: 'Bolder', size: 'Medium' }),
      text(`Requirement ${change.requirementId}`, { isSubtle: true, spacing: 'None' }),
      { type: 'FactSet', facts },
      text(explanation),
      ...(canApprove ? [] : [text('Read-only: only the project manager or deputy can approve.', { isSubtle: true, size: 'Small' })]),
    ],
    canApprove
      ? [
          { type: 'Action.Execute', title: 'Approve', style: 'positive', verb: VERB_DECIDE, data: { changeId: change.id, decision: 'approve' } },
          { type: 'Action.Execute', title: 'Reject', verb: VERB_DECIDE, data: { changeId: change.id, decision: 'reject' } },
        ]
      : [],
  );
}

/** Replaces the proposal card after a decision, so nobody can press Approve twice. */
export function decisionCard(change: ChangeRequest, deciderName: string): AdaptiveCard {
  const approved = change.status === 'approved';
  return card([
    text(`${change.id}: ${change.title}`, { weight: 'Bolder' }),
    text(`${approved ? '✅ Approved' : '❌ Rejected'} by ${deciderName}${change.decidedAt ? ` on ${change.decidedAt.slice(0, 10)}` : ''}.`),
    ...(approved
      ? [text(change.plannerTaskId ? 'A Microsoft Planner task was created for this change.' : 'Recorded. No Planner plan is linked to this project yet.', { isSubtle: true, size: 'Small' })]
      : []),
  ]);
}

const KIND_HEADINGS: Array<[DraftKind, string]> = [
  ['requirement', 'Requirements'],
  ['prerequisite', 'Prerequisites'],
  ['task', 'Tasks'],
  ['risk', 'Risks'],
  ['decision', 'Decisions'],
];

/** The headings a draft shows: a kickoff's four kinds, or decisions. */
const headingsFor = (draft: KickoffDraft) => KIND_HEADINGS.filter(([k]) => (draft.purpose === 'decisions' ? k === 'decision' : k !== 'decision'));

/** Why an item exists, in words: what points to it in the draft and what it was learned from. */
function itemReason(item: KickoffItem, items: KickoffItem[], projectNames: Record<string, string>, lessonProjects: Record<string, string>): string {
  const parts: string[] = [];
  if (item.kind === 'decision') {
    const affects = item.links.map((l) => l.to);
    return affects.length ? `Affects ${affects.join(', ')}` : 'Not linked to a task or requirement';
  }
  for (const other of items) {
    for (const l of other.links) {
      if (l.to !== item.ref) continue;
      if (l.type === 'implemented_by') parts.push(`implements "${other.title}"`);
      if (l.type === 'blocks') parts.push(`after "${other.title}"`);
      if (l.type === 'has_risk') parts.push(`risk to "${other.title}"`);
    }
  }
  const blocks = item.links.filter((l) => l.type === 'blocks').map((l) => items.find((i) => i.ref === l.to)?.title ?? l.to);
  if (blocks.length) parts.push(`before ${blocks.map((t) => `"${t}"`).join(', ')}`);
  for (const lessonId of lessonsOf(item)) {
    const from = lessonProjects[lessonId];
    parts.push(`**From lesson ${lessonId}${from ? ` (${projectNames[from] ?? from})` : ''}**`);
  }
  return parts.join('; ');
}

/**
 * The kickoff review card: every drafted item with a tick box (ticked), why it exists and its source.
 * Approve and Reject appear only when `canApprove`; the server checks the role again on every press.
 */
export function kickoffCard(
  draft: KickoffDraft,
  opts: { canApprove: boolean; projectName: string; projectNames?: Record<string, string>; lessonProjects?: Record<string, string> },
): AdaptiveCard {
  const counts = kickoffCounts(draft.items);
  const decisions = draft.purpose === 'decisions';
  const body: unknown[] = [
    text(decisions ? `Decisions captured ${draft.id}: ${opts.projectName}` : `Kickoff draft ${draft.id}: ${opts.projectName}`, { weight: 'Bolder', size: 'Medium' }),
    text(
      decisions
        ? 'Review the decisions Miles found in this discussion. Untick anything that was not really decided, then approve. Decision records are created and linked only after you approve.'
        : 'Review the items. Untick anything you do not want, then approve. Records and Microsoft Planner tasks are created only after you approve.',
      { isSubtle: true, size: 'Small' },
    ),
    ...(decisions ? [] : [{ type: 'FactSet', facts: headingsFor(draft).map(([k, h]) => ({ title: h, value: String(counts[k]) })) }]),
  ];
  for (const [kind, heading] of headingsFor(draft)) {
    const items = draft.items.filter((i) => i.kind === kind);
    if (!items.length) continue;
    body.push(text(heading, { weight: 'Bolder', spacing: 'Medium' }));
    for (const item of items) {
      const reason = itemReason(item, draft.items, opts.projectNames ?? {}, opts.lessonProjects ?? {});
      const meta = [
        item.severity ? `${item.severity} severity` : '',
        item.dueDate ? `due ${item.dueDate}` : '',
        item.decidedOn ? `decided ${item.decidedOn}` : '',
        item.sourceUrl ? `[${item.source}](${item.sourceUrl})` : item.source,
      ].filter(Boolean).join(' · ');
      body.push({
        type: 'Container',
        spacing: 'Small',
        items: [
          opts.canApprove
            ? { type: 'Input.Toggle', id: `${KICKOFF_TOGGLE_PREFIX}${item.ref}`, title: item.title, value: 'true', valueOn: 'true', valueOff: 'false', wrap: true }
            : text(`• ${item.title}`),
          ...(item.kind === 'decision' && item.detail ? [text(item.detail, { size: 'Small', spacing: 'None' })] : []),
          ...(reason ? [text(reason, { size: 'Small', spacing: 'None' })] : []),
          text(`_${meta}_`, { size: 'Small', isSubtle: true, spacing: 'None' }),
        ],
      });
    }
  }
  if (!opts.canApprove) body.push(text(`Read-only: only the project manager or deputy can approve ${decisions ? 'decisions' : 'a kickoff'}.`, { isSubtle: true, size: 'Small' }));
  return card(
    body,
    opts.canApprove
      ? [
          { type: 'Action.Execute', title: 'Approve selected', style: 'positive', verb: VERB_KICKOFF, data: { kickoffId: draft.id, decision: 'approve' } },
          { type: 'Action.Execute', title: 'Reject', verb: VERB_KICKOFF, data: { kickoffId: draft.id, decision: 'reject' } },
        ]
      : [],
  );
}

/** The refs left ticked, from the values Microsoft Teams merges into an Action.Execute's data. */
export function selectedKickoffRefs(data: Record<string, unknown>): string[] | undefined {
  const toggles = Object.entries(data).filter(([k]) => k.startsWith(KICKOFF_TOGGLE_PREFIX));
  if (toggles.length === 0) return undefined;
  return toggles.filter(([, v]) => v === 'true' || v === true).map(([k]) => k.slice(KICKOFF_TOGGLE_PREFIX.length));
}

/** Replaces the kickoff card after a decision, so nobody can approve twice. Lists what was created. */
export function kickoffDoneCard(draft: KickoffDraft, deciderName: string, projectName: string): AdaptiveCard {
  const label = draft.purpose === 'decisions' ? 'Decisions' : 'Kickoff';
  if (draft.status !== 'approved') {
    return card([
      text(`${label} ${draft.id}: ${projectName}`, { weight: 'Bolder' }),
      text(`❌ Rejected by ${deciderName}${draft.decidedAt ? ` on ${draft.decidedAt.slice(0, 10)}` : ''}. Nothing was created.`),
    ]);
  }
  const ids = draft.result?.ids ?? {};
  const created = draft.items.filter((i) => ids[i.ref]);
  const counts = kickoffCounts(created);
  const summary = headingsFor(draft).filter(([k]) => counts[k] > 0).map(([k, h]) => `${counts[k]} ${h.toLowerCase()}`).join(', ');
  const notes = draft.result?.plannerNotesUpdated ?? 0;
  const planner = draft.purpose === 'decisions'
    ? `${notes ? `${notes} Microsoft Planner task${notes === 1 ? '' : 's'} now mention the decision in their notes.` : 'No linked task has a Planner task to update.'}${draft.result?.plannerFailures ? ` ${draft.result.plannerFailures} could not be updated.` : ''}`
    : draft.result
    ? draft.result.plannerFailures
      ? `${draft.result.plannerTasks} Microsoft Planner tasks created; ${draft.result.plannerFailures} could not be created (try again later or add them by hand).`
      : draft.result.plannerTasks
        ? `${draft.result.plannerTasks} Microsoft Planner tasks created, each saying why it exists.`
        : 'No Planner plan is linked to this project yet, so no Planner tasks were created.'
    : '';
  return card([
    text(`${label} ${draft.id}: ${projectName}`, { weight: 'Bolder' }),
    text(`✅ Approved by ${deciderName}${draft.decidedAt ? ` on ${draft.decidedAt.slice(0, 10)}` : ''}. Created ${summary}.`),
    ...(planner ? [text(planner, { isSubtle: true, size: 'Small' })] : []),
    ...created.map((i) => text(`**${ids[i.ref]}** ${i.title}`, { size: 'Small', spacing: 'None' })),
  ]);
}
