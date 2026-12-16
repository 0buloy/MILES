import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InProcessToolExecutor } from '@miles/core';
import { startServer } from '@microsoft/agents-hosting-express';
import { createMilesApp, placeFrom } from '../src/app.js';
import { call, caller, IDS, makeDeps, ScriptedModel, unicornDraft, withUnicornPlan } from '../../../packages/core/test/helpers.js';

/**
 * Runs the real bot HTTP endpoint with a scripted model and in-memory data,
 * and captures what it sends back to a fake Bot Service connector.
 */
describe('bot endpoint (no Teams, no model key)', () => {
  const replies: Array<Record<string, any>> = [];
  let connector: Server;
  let connectorUrl = '';
  let botUrl = '';
  let bot: ReturnType<ReturnType<typeof startServer>['listen']> | undefined;

  const model = new ScriptedModel([
    { text: '', calls: [call('get_requirements', { projectId: 'PHX' })] },
    { text: '', calls: [call('trace_impact', { projectId: 'PHX', requirementId: 'REQ-PHX-04' })] },
    { text: '', calls: [call('propose_change', { projectId: 'PHX', title: 'Add single sign-on before go-live', customerText: 'Please add single sign-on before go-live.', candidateRequirementIds: ['REQ-PHX-04'] })] },
    { text: 'This change affects 3 tasks, 1 risk and 1 decision. A card will ask you to confirm.', calls: [] },
    // Second message: the Unicorn kickoff.
    { text: '', calls: [call('get_kickoff_inputs', { projectId: 'UNI' })] },
    { text: '', calls: [call('propose_kickoff', unicornDraft())] },
    { text: 'Kickoff draft ready: 7 items, including a prerequisite from lesson LES-001. A card lets you review and approve.', calls: [] },
  ]);
  let planner: ReturnType<typeof makeDeps>['planner'];

  beforeAll(async () => {
    connector = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (body) replies.push(JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: `reply-${replies.length}` }));
      });
    });
    await new Promise<void>((r) => connector.listen(0, r));
    connectorUrl = `http://127.0.0.1:${(connector.address() as AddressInfo).port}`;

    process.env.PORT = '0';
    const deps = makeDeps(withUnicornPlan);
    planner = deps.planner;
    const app = createMilesApp({ model, executor: new InProcessToolExecutor(deps) });
    // startServer also listens on PORT (0 = a free port); a second listener gives the test a known address.
    bot = startServer(app).listen(0);
    await new Promise<void>((r) => bot!.once('listening', () => r()));
    botUrl = `http://127.0.0.1:${(bot.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    bot?.close();
    connector.close();
  });

  it('answers Maya and sends the confirmation card', async () => {
    const activity = {
      type: 'message',
      id: 'act-1',
      channelId: 'msteams',
      serviceUrl: connectorUrl,
      from: { id: '29:maya', name: 'Maya Chen', aadObjectId: IDS.maya },
      recipient: { id: '28:miles', name: 'Miles' },
      conversation: { id: 'conv-1', conversationType: 'personal' },
      text: 'Contoso wants single sign-on added before go-live. What does it affect?',
    };
    const res = await fetch(`${botUrl}/api/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(activity) });
    expect(res.status).toBeLessThan(300);

    const texts = replies.filter((r) => r.type === 'message' && r.text).map((r) => r.text as string);
    expect(texts).toContain('This change affects 3 tasks, 1 risk and 1 decision. A card will ask you to confirm.');
    const card = replies.find((r) => r.attachments?.[0]?.contentType === 'application/vnd.microsoft.card.adaptive');
    expect(card?.attachments[0].content.actions[0]).toMatchObject({ type: 'Action.Execute', data: { changeId: 'CR-001', requirementId: 'REQ-PHX-04' } });
    expect(caller('maya').aadObjectId).toBe(IDS.maya);
  });

  const invoke = async (who: 'maya' | 'arjun' | 'lena', verb: string, data: Record<string, unknown>) => {
    const activity = {
      type: 'invoke',
      name: 'adaptiveCard/action',
      id: `inv-${who}-${verb}`,
      channelId: 'msteams',
      serviceUrl: connectorUrl,
      from: { id: `29:${who}`, name: who, aadObjectId: IDS[who] },
      recipient: { id: '28:miles', name: 'Miles' },
      conversation: { id: 'conv-1', conversationType: 'personal' },
      value: { action: { type: 'Action.Execute', verb, data } },
    };
    const res = await fetch(`${botUrl}/api/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(activity) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  it('turns Maya\'s confirmation into an impact card with Approve', async () => {
    const { status, body } = await invoke('maya', 'miles.confirmRequirement', { changeId: 'CR-001', requirementId: 'REQ-PHX-04' });
    expect(status).toBe(200);
    expect(body.type).toBe('application/vnd.microsoft.card.adaptive');
    expect(body.value.actions.map((a: { title: string }) => a.title)).toEqual(['Approve', 'Reject']);
  });

  it('refuses Arjun\'s Approve and lets Lena (deputy) approve', async () => {
    const denied = await invoke('arjun', 'miles.decideChange', { changeId: 'CR-001', decision: 'approve' });
    expect(JSON.stringify(denied.body)).toContain('Only the project manager or deputy');
    const ok = await invoke('lena', 'miles.decideChange', { changeId: 'CR-001', decision: 'approve' });
    expect(JSON.stringify(ok.body.value)).toContain('Approved by lena');
  });

  it('sends Maya the kickoff card, refuses Arjun, and creates only the ticked items', async () => {
    replies.length = 0;
    const activity = {
      type: 'message',
      id: 'act-2',
      channelId: 'msteams',
      serviceUrl: connectorUrl,
      from: { id: '29:maya', name: 'Maya Chen', aadObjectId: IDS.maya },
      recipient: { id: '28:miles', name: 'Miles' },
      conversation: { id: 'conv-1', conversationType: 'personal' },
      text: 'Kick off Project Unicorn from its proposal and bill of materials.',
    };
    const res = await fetch(`${botUrl}/api/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(activity) });
    expect(res.status).toBeLessThan(300);
    const card = replies.find((r) => r.attachments?.[0]?.contentType === 'application/vnd.microsoft.card.adaptive')?.attachments[0].content;
    expect(JSON.stringify(card)).toContain('From lesson LES-001 (Project Phoenix)');
    expect(card.actions[0]).toMatchObject({ verb: 'miles.decideKickoff', data: { kickoffId: 'KO-001', decision: 'approve' } });

    const denied = await invoke('arjun', 'miles.decideKickoff', { kickoffId: 'KO-001', decision: 'approve' });
    expect(JSON.stringify(denied.body)).toContain('Only the project manager or deputy');

    const ticks = { item_r1: 'true', item_r2: 'true', item_p1: 'true', item_t1: 'true', item_t2: 'true', item_t3: 'true', item_k1: 'false' };
    const ok = await invoke('maya', 'miles.decideKickoff', { kickoffId: 'KO-001', decision: 'approve', ...ticks });
    const done = JSON.stringify(ok.body.value);
    expect(done).toContain('Approved by maya');
    expect(done).toContain('PRE-UNI-01');
    expect(done).not.toContain('RSK-UNI-01');
    expect(planner.created.filter((t) => t.planId === 'plan-uni')).toHaveLength(4);
  });

  it('ignores channel messages that do not mention Miles', async () => {
    replies.length = 0;
    const activity = {
      type: 'message', id: '1765900000099', channelId: 'msteams', serviceUrl: connectorUrl,
      from: { id: '29:arjun', name: 'Arjun Rao', aadObjectId: IDS.arjun }, recipient: { id: '28:miles', name: 'Miles' },
      conversation: { id: '19:general@thread.tacv2;messageid=1765900000099', conversationType: 'channel' },
      channelData: { team: { aadGroupId: '00000000-0000-0000-0000-00000000a11c' }, channel: { id: '19:general@thread.tacv2' } },
      text: 'Lunch at 12?',
    };
    const res = await fetch(`${botUrl}/api/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(activity) });
    expect(res.status).toBeLessThan(300);
    expect(replies.filter((r) => r.type === 'message')).toHaveLength(0);
  });
});

describe('placeFrom', () => {
  const ctx = (conversationId: string, id: string) =>
    ({
      activity: {
        id,
        conversation: { id: conversationId, conversationType: 'channel' },
        channelData: { team: { aadGroupId: '00000000-0000-0000-0000-00000000a11c' }, channel: { id: '19:general@thread.tacv2' } },
      },
    }) as never;

  it('reads the channel for a new post and the thread for a reply', () => {
    expect(placeFrom(ctx('19:general@thread.tacv2;messageid=111', '111'))).toEqual({ teamGroupId: '00000000-0000-0000-0000-00000000a11c', channelId: '19:general@thread.tacv2' });
    expect(placeFrom(ctx('19:general@thread.tacv2;messageid=111', '222'))).toEqual({
      teamGroupId: '00000000-0000-0000-0000-00000000a11c', channelId: '19:general@thread.tacv2', threadId: '111',
    });
  });

  it('has no place in a personal chat', () => {
    expect(placeFrom({ activity: { id: '1', conversation: { id: 'a:1', conversationType: 'personal' } } } as never)).toBeUndefined();
  });
});
