import { describe, expect, it } from 'vitest';
import { kickoffCard, kickoffDoneCard, selectedKickoffRefs, VERB_KICKOFF } from '../src/cards.js';
import { allocateIds } from '../src/repo.js';
import { AccessDeniedError } from '../src/roles.js';
import { MODEL_TOOL_NAMES, runCardAction, runModelTool, ToolInputError } from '../src/tools.js';
import type { KickoffDraft } from '../src/types.js';
import { caller, makeDeps, unicornDraft, withUnicornPlan, withUnicornRecords } from './helpers.js';

const propose = async (deps = makeDeps(withUnicornPlan), draft: unknown = unicornDraft()) =>
  (await runModelTool(deps, caller('maya'), 'propose_kickoff', draft)) as { kickoffId: string; counts: Record<string, number> };

const decide = (deps: ReturnType<typeof makeDeps>, args: Record<string, unknown>, who: 'maya' | 'arjun' | 'lena' = 'maya') =>
  runCardAction(deps, caller(who), 'decide_kickoff', args) as Promise<KickoffDraft>;

describe('kickoff inputs', () => {
  it('gives the project manager the documents, approved lessons and link rules', async () => {
    const out = (await runModelTool(makeDeps(), caller('maya'), 'get_kickoff_inputs', { projectId: 'UNI' })) as {
      project: { goLive: string };
      documents: Array<{ source: string }>;
      approvedLessons: Array<{ id: string; fromProject: string; product: string; phase: string }>;
      existingRecords: unknown[];
      linkRules: string[];
    };
    expect(out.project.goLive).toBe('2027-06-30');
    const sources = out.documents.map((d) => d.source);
    expect(sources).toContain('Unicorn Proposal v1, "2.1 Installation"');
    expect(sources).toContain('Unicorn Bill of Materials v1, "BOM-4 On-site installation services"');
    expect(sources.every((s) => s.startsWith('Unicorn'))).toBe(true);
    expect(out.approvedLessons).toEqual([expect.objectContaining({ id: 'LES-001', fromProject: 'Project Phoenix', product: 'Network appliance', phase: 'Installation' })]);
    expect(out.existingRecords).toEqual([]);
    expect(out.linkRules.length).toBeGreaterThan(0);
  });

  it('is for the project manager or deputy only', async () => {
    for (const who of ['arjun', 'sam', 'lena'] as const) {
      await expect(runModelTool(makeDeps(), caller(who), 'get_kickoff_inputs', { projectId: 'UNI' })).rejects.toBeInstanceOf(AccessDeniedError);
      await expect(runModelTool(makeDeps(), caller(who), 'propose_kickoff', unicornDraft())).rejects.toBeInstanceOf(AccessDeniedError);
    }
  });

  it('never offers the kickoff decision to the model', () => {
    expect(MODEL_TOOL_NAMES).toContain('propose_kickoff');
    expect(MODEL_TOOL_NAMES).not.toContain('decide_kickoff');
  });
});

describe('propose_kickoff', () => {
  it('stores a draft and writes no records', async () => {
    const deps = makeDeps(withUnicornPlan);
    const out = await propose(deps);
    expect(out.kickoffId).toBe('KO-001');
    expect(out.counts).toEqual({ requirement: 2, prerequisite: 1, task: 3, risk: 1 });
    expect(await deps.repo.getRecords('UNI', 'requirement')).toEqual([]);
    expect(deps.planner.created).toHaveLength(0);
  });

  it('lists every problem so the model can fix the draft in one go', async () => {
    const draft = unicornDraft();
    draft.items[0]!.links.push({ to: 'TSK-PHX-04', type: 'implemented_by' }); // another project's task
    draft.items[1]!.links = []; // t3 now has no reason
    draft.items[2]!.dueDate = '2027-08-01'; // after go-live
    draft.items.push({ ref: 'r3', kind: 'requirement', title: 'Lesson on a requirement', source: 'Lessons library', links: [{ to: 'LES-001', type: 'learned_from' }] });
    const err = await propose(makeDeps(), draft).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolInputError);
    const msg = (err as Error).message;
    expect(msg).toContain('"TSK-PHX-04" is not a ref in this draft');
    expect(msg).toContain('t3 (task "Activate monitoring licences") has no reason');
    expect(msg).toContain('after go-live');
    expect(msg).toContain('a requirement cannot have "learned_from" to a lesson');
  });

  it('accepts only approved lessons', async () => {
    const deps = makeDeps((s) => (s.lessons[0]!.status = 'draft'));
    await expect(propose(deps)).rejects.toThrow(/"LES-001" is not a ref in this draft, a record of UNI or an approved lesson/);
  });

  it('rejects duplicate refs, impossible dates and too many items', async () => {
    const draft = unicornDraft();
    draft.items[4]!.ref = 't1';
    await expect(propose(makeDeps(), draft)).rejects.toThrow(/"t1" is used twice/);
    const badDate = unicornDraft();
    badDate.items[3]!.dueDate = '2027-02-30';
    await expect(propose(makeDeps(), badDate)).rejects.toBeInstanceOf(ToolInputError);
    const big = unicornDraft();
    for (let i = 0; i < 30; i++) big.items.push({ ref: `x${i}`, kind: 'risk', title: `Risk ${i}`, source: 'Risk register', links: [] });
    await expect(propose(makeDeps(), big)).rejects.toBeInstanceOf(ToolInputError);
  });
});

describe('decide_kickoff', () => {
  it('creates the records, links and Planner tasks, each saying why it exists', async () => {
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps);
    const done = await decide(deps, { kickoffId, decision: 'approve' });

    expect(done.status).toBe('approved');
    expect(done.result?.ids).toEqual({
      r1: 'REQ-UNI-01', r2: 'REQ-UNI-02', p1: 'PRE-UNI-01', t1: 'TSK-UNI-01', t2: 'TSK-UNI-02', t3: 'TSK-UNI-03', k1: 'RSK-UNI-01',
    });
    expect(done.result).toMatchObject({ plannerTasks: 4, plannerFailures: 0 });

    const pre = (await runModelTool(deps, caller('maya'), 'get_record', { id: 'PRE-UNI-01' })) as {
      dueDate: string; plannerTaskId: string; linksTo: Array<{ id: string; linkType: string }>;
    };
    expect(pre.dueDate).toBe('2027-03-29');
    expect(pre.plannerTaskId).toMatch(/^fake-planner-task-/);
    expect(pre.linksTo.map((l) => `${l.linkType}:${l.id}`).sort()).toEqual(['blocks:TSK-UNI-02', 'learned_from:LES-001']);

    // A Unicorn-only member can still open the Phoenix lesson behind the prerequisite.
    await expect(runModelTool(deps, caller('arjun'), 'get_record', { id: 'LES-001' })).resolves.toMatchObject({ id: 'LES-001' });

    const install = deps.planner.created.find((t) => t.title.includes('TSK-UNI-02'))!;
    expect(install).toMatchObject({ planId: 'plan-uni', dueDate: '2027-04-12' });
    expect(install.notes).toContain('Needed for: REQ-UNI-01 Install network appliances at Osaka, Pune and Lyon');
    expect(install.notes).toContain('Must be done first: PRE-UNI-01');
    const prereq = deps.planner.created.find((t) => t.title.startsWith('Prerequisite:'))!;
    expect(prereq.notes).toContain('From lesson LES-001: Confirm firewall access two weeks before installation [Lessons library, LES-001]');
    expect(prereq.notes).toContain('approved by Maya Chen');

    const trace = (await runModelTool(deps, caller('arjun'), 'trace_impact', { projectId: 'UNI', requirementId: 'REQ-UNI-01' })) as { affected: Array<{ id: string }> };
    expect(trace.affected.map((a) => a.id).sort()).toEqual(['RSK-UNI-01', 'TSK-UNI-01', 'TSK-UNI-02']);
  });

  it('creates only the ticked items and drops links to the others', async () => {
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps);
    const done = await decide(deps, { kickoffId, decision: 'approve', selectedRefs: ['r1', 'r2', 'p1', 't1', 't2', 't3'] });
    expect(Object.keys(done.result!.ids)).not.toContain('k1');
    expect(await deps.repo.getRecords('UNI', 'risk')).toEqual([]);
    expect((await deps.repo.getLinks('REQ-UNI-01')).map((l) => l.type)).not.toContain('has_risk');
  });

  it('refuses a selection that leaves a task without its reason', async () => {
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps);
    await expect(decide(deps, { kickoffId, decision: 'approve', selectedRefs: ['r1', 'p1', 't1', 't2', 't3'] })).rejects.toThrow(/Activate monitoring licences/);
    expect((await deps.repo.getKickoffDraft(kickoffId))!.status).toBe('proposed');
  });

  it('lets only the project manager or deputy decide, once', async () => {
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps);
    await expect(decide(deps, { kickoffId, decision: 'approve' }, 'arjun')).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(decide(deps, { kickoffId, decision: 'approve' }, 'lena')).rejects.toBeInstanceOf(AccessDeniedError); // deputy on Phoenix only
    await decide(deps, { kickoffId, decision: 'approve' });
    await expect(decide(deps, { kickoffId, decision: 'approve' })).rejects.toThrow(/already approved/);
    expect(deps.planner.created).toHaveLength(4);
  });

  it('writes nothing on Reject', async () => {
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps);
    const done = await decide(deps, { kickoffId, decision: 'reject' });
    expect(done.status).toBe('rejected');
    expect(await deps.repo.getRecords('UNI', 'task')).toEqual([]);
    expect(deps.planner.created).toHaveLength(0);
  });

  it('keeps the records and reports it when Planner fails', async () => {
    const deps = makeDeps(withUnicornPlan);
    deps.planner.createTask = async () => {
      throw new Error('Planner is down');
    };
    const { kickoffId } = await propose(deps);
    const done = await decide(deps, { kickoffId, decision: 'approve' });
    expect(done.result).toMatchObject({ plannerTasks: 0, plannerFailures: 4 });
    expect(await deps.repo.getRecords('UNI', 'task')).toHaveLength(3);
    expect(JSON.stringify(kickoffDoneCard(done, 'Maya Chen', 'Project Unicorn'))).toContain('4 could not be created');
  });

  it('continues numbering after records a project already has', async () => {
    expect(allocateIds('UNI', [{ ref: 'a', kind: 'requirement' }, { ref: 'b', kind: 'requirement' }, { ref: 'c', kind: 'prerequisite' }], ['REQ-UNI-01', 'REQ-PHX-07', 'REQ-UNI-09'])).toEqual({
      a: 'REQ-UNI-10', b: 'REQ-UNI-11', c: 'PRE-UNI-01',
    });
    const deps = makeDeps((s) => { withUnicornRecords(s); withUnicornPlan(s); });
    const draft = unicornDraft();
    draft.items[0]!.links.push({ to: 'RSK-UNI-01', type: 'has_risk' }); // an existing record
    const { kickoffId } = await propose(deps, draft);
    const done = await decide(deps, { kickoffId, decision: 'approve' });
    expect(done.result!.ids.r1).toBe('REQ-UNI-02');
    expect((await deps.repo.getLinks('REQ-UNI-02')).some((l) => l.to === 'RSK-UNI-01')).toBe(true);
  });

  it('resets a project for the next demo and hands back its Planner tasks', async () => {
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps);
    await decide(deps, { kickoffId, decision: 'approve' });
    const reset = await deps.repo.resetProject('UNI');
    expect(reset.records).toBe(7);
    expect(reset.plannerTaskIds).toHaveLength(4);
    expect(await deps.repo.getKickoffDraft(kickoffId)).toBeNull();
    expect(await deps.repo.getRecord('LES-001')).not.toBeNull();
    expect(await deps.repo.getRecords('PHX', 'task')).toHaveLength(7);
  });
});

describe('kickoff cards', () => {
  it('shows a ticked box per item, the lesson it came from, and Approve only for approvers', async () => {
    const deps = makeDeps();
    const { kickoffId } = await propose(deps);
    const draft = (await runCardAction(deps, caller('maya'), 'get_kickoff', { kickoffId })) as KickoffDraft;
    const forPm = kickoffCard(draft, { canApprove: true, projectName: 'Project Unicorn', projectNames: { PHX: 'Project Phoenix' }, lessonProjects: { 'LES-001': 'PHX' } });
    const json = JSON.stringify(forPm);
    expect(json.match(/"Input.Toggle"/g)).toHaveLength(7);
    expect(json).toContain('From lesson LES-001 (Project Phoenix)');
    expect(json).toContain('due 2027-03-29');
    expect((forPm.actions as Array<{ verb: string; title: string }>).map((a) => `${a.verb}:${a.title}`)).toEqual([`${VERB_KICKOFF}:Approve selected`, `${VERB_KICKOFF}:Reject`]);

    const forMember = kickoffCard(draft, { canApprove: false, projectName: 'Project Unicorn' });
    expect(forMember.actions).toBeUndefined();
    expect(JSON.stringify(forMember)).not.toContain('Input.Toggle');
  });

  it('reads the ticked items from the action data Teams sends', () => {
    expect(selectedKickoffRefs({ kickoffId: 'KO-001', decision: 'approve', item_r1: 'true', item_k1: 'false', item_t1: 'true' })).toEqual(['r1', 't1']);
    expect(selectedKickoffRefs({ kickoffId: 'KO-001', decision: 'approve' })).toBeUndefined();
  });

  it('replaces the buttons with what was created', async () => {
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps);
    const done = await decide(deps, { kickoffId, decision: 'approve' });
    const c = kickoffDoneCard(done, 'Maya Chen', 'Project Unicorn');
    expect(c.actions).toBeUndefined();
    const json = JSON.stringify(c);
    expect(json).toContain('Approved by Maya Chen');
    expect(json).toContain('2 requirements, 1 prerequisites, 3 tasks, 1 risks');
    expect(json).toContain('PRE-UNI-01');
  });
});

describe('link normalization', () => {
  it('turns a task "implemented_by" its requirement into the right direction', async () => {
    const draft = unicornDraft();
    draft.items[1]!.links = []; // r2 no longer points to t3 ...
    draft.items[5]!.links = [{ to: 'r2', type: 'implemented_by' }]; // ... t3 points to r2 instead
    const deps = makeDeps(withUnicornPlan);
    const { kickoffId } = await propose(deps, draft);
    const stored = (await deps.repo.getKickoffDraft(kickoffId))!;
    expect(stored.items.find((i) => i.ref === 'r2')!.links).toEqual([{ to: 't3', type: 'implemented_by' }]);
    expect(stored.items.find((i) => i.ref === 't3')!.links).toEqual([]);
  });
});
