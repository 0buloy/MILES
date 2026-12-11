import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InProcessToolExecutor } from '@miles/core';
import { startServer } from '@microsoft/agents-hosting-express';
import { createMilesApp } from '../src/app.js';
import { call, caller, IDS, makeDeps, ScriptedModel } from '../../../packages/core/test/helpers.js';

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
  ]);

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
    const deps = makeDeps();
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

  const invoke = async (who: 'maya' | 'arjun' | 'lena', verb: string, data: Record<string, string>) => {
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
});
