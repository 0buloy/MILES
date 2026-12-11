import { describe, expect, it } from 'vitest';
import { confirmRequirementCard, decisionCard, proposalCard, VERB_CONFIRM, VERB_DECIDE } from '../src/cards.js';
import { runCardAction, runModelTool } from '../src/tools.js';
import { caller, makeDeps } from './helpers.js';

async function confirmedChange() {
  const deps = makeDeps();
  const { changeId } = (await runModelTool(deps, caller('maya'), 'propose_change', { projectId: 'PHX', title: 'SSO', customerText: 'Add SSO', candidateRequirementIds: ['REQ-PHX-04', 'REQ-PHX-02'] })) as { changeId: string };
  return { deps, change: await runCardAction(deps, caller('maya'), 'confirm_requirement', { changeId, requirementId: 'REQ-PHX-04' }) };
}

describe('cards', () => {
  it('offers one confirm button per candidate requirement', async () => {
    const { deps, change } = await confirmedChange();
    const reqs = await deps.repo.getRequirements('PHX');
    const c = confirmRequirementCard(change, reqs.filter((r) => change.candidateRequirementIds.includes(r.id)));
    const actions = c.actions as Array<{ verb: string; data: { requirementId: string } }>;
    expect(actions.map((a) => a.data.requirementId).sort()).toEqual(['REQ-PHX-02', 'REQ-PHX-04']);
    expect(actions.every((a) => a.verb === VERB_CONFIRM)).toBe(true);
  });

  it('shows Approve and Reject only to someone who can approve', async () => {
    const { change } = await confirmedChange();
    const forPm = proposalCard(change, 'explanation', true);
    expect((forPm.actions as Array<{ verb: string }>).map((a) => a.verb)).toEqual([VERB_DECIDE, VERB_DECIDE]);
    const forMember = proposalCard(change, 'explanation', false);
    expect(forMember.actions).toBeUndefined();
    expect(JSON.stringify(forMember)).toContain('Read-only');
  });

  it('counts affected items by kind', async () => {
    const { change } = await confirmedChange();
    const facts = (proposalCard(change, 'x', true).body as Array<{ type: string; facts?: Array<{ title: string; value: string }> }>).find((b) => b.type === 'FactSet')!.facts;
    expect(facts).toEqual([{ title: 'Tasks', value: '3' }, { title: 'Risks', value: '1' }, { title: 'Decisions', value: '1' }]);
  });

  it('replaces the buttons with the decision', async () => {
    const { deps, change } = await confirmedChange();
    const approved = await runCardAction(deps, caller('maya'), 'decide_change', { changeId: change.id, decision: 'approve' });
    const c = decisionCard(approved, 'Maya Chen');
    expect(c.actions).toBeUndefined();
    expect(JSON.stringify(c)).toContain('Approved by Maya Chen');
  });
});
