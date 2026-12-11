import type { ChangeRequest, MemoryRecord } from './types.js';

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
