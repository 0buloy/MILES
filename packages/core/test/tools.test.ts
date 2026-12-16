import { describe, expect, it } from 'vitest';
import { AccessDeniedError } from '../src/roles.js';
import { MODEL_TOOL_NAMES, modelToolSpecs, runCardAction, runModelTool, ToolInputError } from '../src/tools.js';
import { caller, makeDeps, withUnicornRecords } from './helpers.js';

const sso = {
  projectId: 'PHX',
  title: 'Add single sign-on before go-live',
  customerText: 'Please add single sign-on before go-live.',
  candidateRequirementIds: ['REQ-PHX-04'],
};

describe('model tools', () => {
  it('never offers approval or Planner writes to the model', () => {
    expect(MODEL_TOOL_NAMES).not.toContain('decide_change');
    expect(MODEL_TOOL_NAMES).not.toContain('confirm_requirement');
    for (const spec of modelToolSpecs()) expect(spec.parameters).toMatchObject({ type: 'object' });
  });

  it('lists only the caller\'s projects, with approval rights', async () => {
    const out = (await runModelTool(makeDeps(), caller('lena'), 'list_my_projects', {})) as Array<{ id: string; canApprove: boolean }>;
    expect(out).toEqual([expect.objectContaining({ id: 'PHX', canApprove: true })]);
  });

  it('lists the risks of a project the caller can read', async () => {
    const out = (await runModelTool(makeDeps(), caller('arjun'), 'list_records', { projectId: 'PHX', kind: 'risk' })) as Array<{ id: string }>;
    expect(out.map((r) => r.id)).toEqual(['RSK-PHX-01', 'RSK-PHX-02']);
    const pmo = (await runModelTool(makeDeps(withUnicornRecords), caller('sam'), 'list_records', { projectId: 'UNI', kind: 'risk' })) as Array<{ id: string }>;
    expect(pmo.map((r) => r.id)).toEqual(['RSK-UNI-01']);
  });

  it('refuses list_records for a project the caller is not on, and rejects lessons and bad kinds', async () => {
    await expect(runModelTool(makeDeps(), caller('lena'), 'list_records', { projectId: 'UNI', kind: 'risk' })).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(runModelTool(makeDeps(), caller('arjun'), 'list_records', { projectId: 'PHX', kind: 'lesson' })).rejects.toBeInstanceOf(ToolInputError);
  });

  it('shows what a task comes from, so Miles can say why it exists', async () => {
    const out = (await runModelTool(makeDeps(), caller('arjun'), 'get_record', { id: 'TSK-PHX-04' })) as {
      id: string;
      linkedFrom: Array<{ id: string; linkType: string }>;
      linksTo: Array<{ id: string; linkType: string }>;
    };
    expect(out.id).toBe('TSK-PHX-04');
    expect(out.linkedFrom).toEqual([expect.objectContaining({ id: 'REQ-PHX-04', linkType: 'implemented_by' })]);
    expect(out.linksTo.map((l) => l.id).sort()).toEqual(['RSK-PHX-01', 'TSK-PHX-06']);
  });

  it('rejects a project name in place of its ID instead of returning nothing', async () => {
    await expect(runModelTool(makeDeps(), caller('sam'), 'list_records', { projectId: 'Phoenix', kind: 'risk' })).rejects.toThrow(
      /Unknown project "Phoenix".*PHX, UNI/,
    );
  });

  it('refuses people who are not set up', async () => {
    await expect(runModelTool(makeDeps(), { aadObjectId: 'stranger' }, 'list_my_projects', {})).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('refuses reads of another project', async () => {
    await expect(runModelTool(makeDeps(), caller('lena'), 'trace_impact', { projectId: 'UNI', requirementId: 'REQ-UNI-01' })).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(runModelTool(makeDeps(withUnicornRecords), caller('lena'), 'get_record', { id: 'TSK-UNI-01' })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('rejects a requirement from another project', async () => {
    await expect(runModelTool(makeDeps(withUnicornRecords), caller('maya'), 'trace_impact', { projectId: 'PHX', requirementId: 'REQ-UNI-01' })).rejects.toBeInstanceOf(ToolInputError);
  });

  it('validates arguments', async () => {
    await expect(runModelTool(makeDeps(), caller('maya'), 'trace_impact', { projectId: "PHX' OR 1=1" })).rejects.toBeInstanceOf(ToolInputError);
    await expect(runModelTool(makeDeps(), caller('maya'), 'approve_everything', {})).rejects.toBeInstanceOf(ToolInputError);
  });

  it('filters knowledge search to readable projects plus approved lessons', async () => {
    const hits = (await runModelTool(makeDeps(), caller('lena'), 'search_project_knowledge', { query: 'firewall installation appliances sites' })) as Array<{ projectId: string }>;
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.projectId === 'PHX' || h.projectId === 'LESSONS')).toBe(true);
  });

  it('lets a team member trace impact but not open a change', async () => {
    const deps = makeDeps();
    const trace = (await runModelTool(deps, caller('arjun'), 'trace_impact', { projectId: 'PHX', requirementId: 'REQ-PHX-04' })) as { affected: unknown[] };
    expect(trace.affected).toHaveLength(5);
    await expect(runModelTool(deps, caller('arjun'), 'propose_change', sso)).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe('approval flow (card actions)', () => {
  const withPlan = () => makeDeps((s) => { s.projects[0]!.plannerPlanId = 'plan-phx'; });

  async function proposed(deps = withPlan()) {
    const { changeId } = (await runModelTool(deps, caller('maya'), 'propose_change', sso)) as { changeId: string };
    return { deps, changeId };
  }

  it('runs propose → confirm → approve, writes Planner once and keeps the audit trail', async () => {
    const { deps, changeId } = await proposed();
    const confirmed = await runCardAction(deps, caller('maya'), 'confirm_requirement', { changeId, requirementId: 'REQ-PHX-04' });
    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.impact).toHaveLength(5);
    expect(deps.planner.created).toHaveLength(0);

    const approved = await runCardAction(deps, caller('lena'), 'decide_change', { changeId, decision: 'approve' });
    expect(approved).toMatchObject({ status: 'approved', proposedBy: 'U-MAYA', confirmedBy: 'U-MAYA', decidedBy: 'U-LENA' });
    expect(approved.plannerTaskId).toBe('fake-planner-task-1');
    expect(deps.planner.created[0]).toMatchObject({ planId: 'plan-phx', title: `Change ${changeId}: Add single sign-on before go-live` });
  });

  it('does not let a team member confirm or approve', async () => {
    const { deps, changeId } = await proposed();
    await expect(runCardAction(deps, caller('arjun'), 'confirm_requirement', { changeId, requirementId: 'REQ-PHX-04' })).rejects.toBeInstanceOf(AccessDeniedError);
    await runCardAction(deps, caller('maya'), 'confirm_requirement', { changeId, requirementId: 'REQ-PHX-04' });
    await expect(runCardAction(deps, caller('arjun'), 'decide_change', { changeId, decision: 'approve' })).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(runCardAction(deps, caller('sam'), 'decide_change', { changeId, decision: 'approve' })).rejects.toBeInstanceOf(AccessDeniedError);
    expect(deps.planner.created).toHaveLength(0);
  });

  it('refuses to approve before the requirement is confirmed, or twice', async () => {
    const { deps, changeId } = await proposed();
    await expect(runCardAction(deps, caller('maya'), 'decide_change', { changeId, decision: 'approve' })).rejects.toBeInstanceOf(ToolInputError);
    await runCardAction(deps, caller('maya'), 'confirm_requirement', { changeId, requirementId: 'REQ-PHX-04' });
    await runCardAction(deps, caller('maya'), 'decide_change', { changeId, decision: 'approve' });
    await expect(runCardAction(deps, caller('maya'), 'decide_change', { changeId, decision: 'approve' })).rejects.toBeInstanceOf(ToolInputError);
    expect(deps.planner.created).toHaveLength(1);
  });

  it('records a rejection without touching Planner', async () => {
    const { deps, changeId } = await proposed();
    await runCardAction(deps, caller('maya'), 'confirm_requirement', { changeId, requirementId: 'REQ-PHX-04' });
    const rejected = await runCardAction(deps, caller('maya'), 'decide_change', { changeId, decision: 'reject' });
    expect(rejected.status).toBe('rejected');
    expect(deps.planner.created).toHaveLength(0);
  });

  it('records approval even when the project has no Planner plan yet', async () => {
    const { deps, changeId } = await proposed(makeDeps());
    await runCardAction(deps, caller('maya'), 'confirm_requirement', { changeId, requirementId: 'REQ-PHX-04' });
    const approved = await runCardAction(deps, caller('maya'), 'decide_change', { changeId, decision: 'approve' });
    expect(approved.status).toBe('approved');
    expect(approved.plannerTaskId ?? null).toBeNull();
  });
});
