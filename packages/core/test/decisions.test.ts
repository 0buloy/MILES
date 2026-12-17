import { describe, expect, it } from 'vitest';
import { kickoffCard, kickoffDoneCard } from '../src/cards.js';
import { fromGraphMessages, messageText } from '../src/channels.js';
import { AccessDeniedError } from '../src/roles.js';
import { MODEL_TOOL_NAMES, runCardAction, runModelTool, ToolInputError } from '../src/tools.js';
import type { Caller, KickoffDraft } from '../src/types.js';
import { caller, makeDeps, unicornChannel, unicornDraft, withUnicornTeam } from './helpers.js';

const inChannel = (who: Parameters<typeof caller>[0], threadId?: string): Caller => ({
  ...caller(who),
  place: { ...unicornChannel, ...(threadId ? { threadId } : {}) },
});

/** Unicorn after an approved kickoff: REQ-UNI-01/02, PRE-UNI-01, TSK-UNI-01..03 (with Planner tasks), RSK-UNI-01. */
async function afterKickoff() {
  const deps = makeDeps(withUnicornTeam);
  const { kickoffId } = (await runModelTool(deps, caller('maya'), 'propose_kickoff', unicornDraft())) as { kickoffId: string };
  await runCardAction(deps, caller('maya'), 'decide_kickoff', { kickoffId, decision: 'approve' });
  return deps;
}

const decisions = {
  projectId: 'UNI',
  openPoints: ['Spare power supplies: order now or after Osaka? To discuss Thursday.'],
  decisions: [
    {
      ref: 'd1', title: 'Install Lyon before Pune', detail: 'Lyon on 3 May 2027, Pune on 24 May 2027, because of the firewall change windows. Decided by Maya Chen.',
      decidedOn: '2026-12-14', source: 'Project Unicorn channel, Maya Chen, 2026-12-14', sourceUrl: 'https://teams.microsoft.com/l/message/19:general@thread.tacv2/1765900000002',
      affects: ['TSK-UNI-02'],
    },
    {
      ref: 'd2', title: 'One central dashboard only, read-only access for the Contoso NOC', decidedOn: '2026-12-15',
      source: 'Project Unicorn channel, Maya Chen, 2026-12-15', affects: ['REQ-UNI-02', 'TSK-UNI-03'],
    },
  ],
};

describe('get_channel_discussion', () => {
  it('list_my_projects marks the project whose team channel the message came from', async () => {
    const deps = makeDeps(withUnicornTeam);
    const inTeam = (await runModelTool(deps, inChannel('arjun'), 'list_my_projects', {})) as Array<{ id: string; askedFromThisTeam?: boolean }>;
    expect(inTeam.filter((p) => p.askedFromThisTeam).map((p) => p.id)).toEqual(['UNI']);
    const personal = (await runModelTool(deps, caller('arjun'), 'list_my_projects', {})) as Array<{ askedFromThisTeam?: boolean }>;
    expect(personal.some((p) => p.askedFromThisTeam)).toBe(false);
  });

  it('reads the channel the person asked in, for a project member', async () => {
    const deps = makeDeps(withUnicornTeam);
    const out = (await runModelTool(deps, inChannel('arjun'), 'get_channel_discussion', { projectId: 'UNI' })) as { scope: string; messages: Array<{ from: string; text: string }> };
    expect(out.scope).toBe('channel');
    expect(out.messages).toHaveLength(6);
    expect(out.messages[1]).toMatchObject({ from: 'Maya Chen' });
  });

  it('reads only the thread when asked in a thread', async () => {
    const out = (await runModelTool(makeDeps(withUnicornTeam), inChannel('maya', '1765900000003'), 'get_channel_discussion', { projectId: 'UNI' })) as { scope: string; messages: unknown[] };
    expect(out).toMatchObject({ scope: 'thread' });
    expect(out.messages).toHaveLength(2);
  });

  it('needs a channel of that project\'s own team, and project membership', async () => {
    await expect(runModelTool(makeDeps(withUnicornTeam), caller('maya'), 'get_channel_discussion', { projectId: 'UNI' })).rejects.toThrow(/asks me in that channel/);
    await expect(runModelTool(makeDeps(withUnicornTeam), inChannel('maya'), 'get_channel_discussion', { projectId: 'PHX' })).rejects.toThrow(/not in the Project Phoenix team/);
    await expect(runModelTool(makeDeps(withUnicornTeam), inChannel('lena'), 'get_channel_discussion', { projectId: 'UNI' })).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe('propose_decisions and approval', () => {
  it('stores a decision draft for the project manager and writes nothing yet', async () => {
    const deps = await afterKickoff();
    const out = (await runModelTool(deps, inChannel('maya'), 'propose_decisions', decisions)) as { draftId: string; decisions: number };
    expect(out).toMatchObject({ draftId: 'DC-002', decisions: 2 });
    expect(await deps.repo.getRecords('UNI', 'decision')).toEqual([]);
  });

  it('is for the project manager or deputy only, and never offered to the model as a decision', async () => {
    const deps = await afterKickoff();
    await expect(runModelTool(deps, inChannel('arjun'), 'propose_decisions', decisions)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(MODEL_TOOL_NAMES).toContain('propose_decisions');
    expect(MODEL_TOOL_NAMES).not.toContain('decide_kickoff');
  });

  it('rejects invented records, other projects\' records, future dates and foreign links', async () => {
    const deps = await afterKickoff();
    const bad = structuredClone(decisions);
    bad.decisions[0]!.affects = ['TSK-UNI-99', 'TSK-PHX-04', 'RSK-UNI-01'];
    bad.decisions[1]!.decidedOn = '2099-01-01';
    bad.decisions[0]!.sourceUrl = 'https://evil.example/x';
    const err = await runModelTool(deps, inChannel('maya'), 'propose_decisions', bad).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolInputError);
    const msg = (err as Error).message;
    for (const part of ['"TSK-UNI-99" is not a requirement or task', '"TSK-PHX-04"', '"RSK-UNI-01"', 'in the future', 'sourceUrl']) expect(msg).toContain(part);
  });

  it('refuses decisions that are already recorded, by title or by message link', async () => {
    const deps = await afterKickoff();
    const { draftId } = (await runModelTool(deps, inChannel('maya'), 'propose_decisions', decisions)) as { draftId: string };
    await runCardAction(deps, caller('maya'), 'decide_kickoff', { kickoffId: draftId, decision: 'approve' });
    const again = structuredClone(decisions);
    again.decisions[0]!.title = 'Lyon goes first, then Pune'; // reworded, same message link
    const err = await runModelTool(deps, inChannel('maya'), 'propose_decisions', again).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolInputError);
    expect((err as Error).message).toContain('d1: this decision is already recorded as DEC-UNI-01');
    expect((err as Error).message).toContain('d2: this decision is already recorded as DEC-UNI-02');
  });

  it('outside a channel, takes decisions only from a pasted discussion', async () => {
    const deps = await afterKickoff();
    const err = await runModelTool(deps, caller('maya'), 'propose_decisions', decisions).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolInputError);
    expect((err as Error).message).toContain('outside a channel, decisions can only come from a discussion pasted into this chat');
    const pasted = { projectId: 'UNI', openPoints: [], decisions: [{ ref: 'd1', title: 'Install Lyon before Pune', decidedOn: '2026-12-14', source: 'Pasted by Maya Chen, 2026-12-16', affects: ['TSK-UNI-02'] }] };
    expect(await runModelTool(deps, caller('maya'), 'propose_decisions', pasted)).toMatchObject({ decisions: 1 });
  });

  it('on approval creates linked decision records and adds them to the tasks\' Planner notes', async () => {
    const deps = await afterKickoff();
    const { draftId } = (await runModelTool(deps, inChannel('maya'), 'propose_decisions', decisions)) as { draftId: string };
    const done = (await runCardAction(deps, caller('maya'), 'decide_kickoff', { kickoffId: draftId, decision: 'approve' })) as KickoffDraft;
    expect(done.result?.ids).toEqual({ d1: 'DEC-UNI-01', d2: 'DEC-UNI-02' });
    expect(done.result?.plannerNotesUpdated).toBe(2); // TSK-UNI-02 and TSK-UNI-03 have Planner tasks; REQ-UNI-02 has none

    const dec = (await runModelTool(deps, caller('arjun'), 'get_record', { id: 'DEC-UNI-01' })) as { decidedOn: string; detail: string; linkedFrom: Array<{ id: string; linkType: string }> };
    expect(dec.decidedOn).toBe('2026-12-14');
    expect(dec.detail).toContain('Message: https://teams.microsoft.com/');
    expect(dec.linkedFrom).toEqual([expect.objectContaining({ id: 'TSK-UNI-02', linkType: 'decided_by' })]);

    // "Why does this task look like this?" now reaches the decision, and the impact trace includes it.
    const task = (await runModelTool(deps, caller('arjun'), 'get_record', { id: 'TSK-UNI-03' })) as { linksTo: Array<{ id: string }> };
    expect(task.linksTo.map((l) => l.id)).toContain('DEC-UNI-02');
    const trace = (await runModelTool(deps, caller('arjun'), 'trace_impact', { projectId: 'UNI', requirementId: 'REQ-UNI-02' })) as { affected: Array<{ id: string }> };
    expect(trace.affected.map((a) => a.id)).toEqual(expect.arrayContaining(['TSK-UNI-03', 'DEC-UNI-02']));

    const note = deps.planner.appended.find((n) => n.text.includes('DEC-UNI-01'))!;
    expect(note.text).toContain('Decision DEC-UNI-01 (2026-12-14): Install Lyon before Pune');
    expect(note.text).toContain('approved by Maya Chen');

    const json = JSON.stringify(kickoffDoneCard(done, 'Maya Chen', 'Project Unicorn'));
    expect(json).toContain('Decisions DC-002');
    expect(json).toContain('2 decisions');
    expect(json).toContain('2 Microsoft Planner tasks now mention the decision');
  });

  it('creates only the ticked decisions; Reject creates none', async () => {
    const deps = await afterKickoff();
    const a = (await runModelTool(deps, inChannel('maya'), 'propose_decisions', decisions)) as { draftId: string };
    const done = (await runCardAction(deps, caller('maya'), 'decide_kickoff', { kickoffId: a.draftId, decision: 'approve', selectedRefs: ['d2'] })) as KickoffDraft;
    expect(done.result?.ids).toEqual({ d2: 'DEC-UNI-01' });
    const onlyD1 = { ...decisions, decisions: [decisions.decisions[0]!] };
    const b = (await runModelTool(deps, inChannel('maya'), 'propose_decisions', onlyD1)) as { draftId: string };
    await runCardAction(deps, caller('maya'), 'decide_kickoff', { kickoffId: b.draftId, decision: 'reject' });
    expect(await deps.repo.getRecords('UNI', 'decision')).toHaveLength(1);
    await expect(runCardAction(deps, caller('arjun'), 'decide_kickoff', { kickoffId: b.draftId, decision: 'approve' })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('shows decisions on the review card with what they affect and a link to the message', async () => {
    const deps = await afterKickoff();
    const { draftId } = (await runModelTool(deps, inChannel('maya'), 'propose_decisions', decisions)) as { draftId: string };
    const draft = (await runCardAction(deps, caller('maya'), 'get_kickoff', { kickoffId: draftId })) as KickoffDraft;
    const json = JSON.stringify(kickoffCard(draft, { canApprove: true, projectName: 'Project Unicorn' }));
    expect(json).toContain('Decisions captured DC-002');
    expect(json).toContain('Affects REQ-UNI-02, TSK-UNI-03');
    expect(json).toContain('decided 2026-12-14');
    expect(json).toContain('](https://teams.microsoft.com/l/message/');
    expect(json).not.toContain('Prerequisites');
    expect(json.match(/"Input.Toggle"/g)).toHaveLength(2);
  });
});

describe('channel messages from Microsoft Graph', () => {
  it('keeps people\'s messages and replies as plain text, newest last, within the time window', () => {
    const msg = (id: string, at: string, html: string, extra: Record<string, unknown> = {}) => ({
      id, messageType: 'message', createdDateTime: at, from: { user: { displayName: 'Maya Chen' } },
      body: { contentType: 'html', content: html }, webUrl: `https://teams.microsoft.com/l/message/x/${id}`, ...extra,
    });
    const out = fromGraphMessages(
      [
        msg('2', '2026-12-15T10:00:00Z', '<p>Agreed: <b>one</b> dashboard &amp; read-only NOC access</p>', {
          replies: [msg('3', '2026-12-15T11:00:00Z', '<at id="0">Miles</at> capture the decisions')],
        }),
        msg('1', '2026-11-01T10:00:00Z', '<p>too old</p>'),
        { ...msg('4', '2026-12-15T12:00:00Z', 'bot'), from: { application: { displayName: 'Miles' } } },
        { ...msg('5', '2026-12-15T12:00:00Z', 'x'), messageType: 'systemEventMessage' },
      ],
      '2026-12-01T00:00:00Z',
      100,
    );
    expect(out.map((m) => m.id)).toEqual(['2', '3']);
    expect(out[0]!.text).toBe('Agreed: one dashboard & read-only NOC access');
    expect(out[1]).toMatchObject({ replyTo: '2', text: '@Miles capture the decisions' });
    expect(messageText('a  b', 'text')).toBe('a b');
  });
});
