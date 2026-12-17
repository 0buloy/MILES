/**
 * Live end-to-end harness: the real bot code (createMilesApp) with the live Azure OpenAI model and the
 * live Miles tools (Azure Functions -> Azure SQL, AI Search, Planner), as the demo users. A fake Bot
 * Service connector captures the replies. Only Teams rendering and Bot Service sign-in are not covered.
 *
 * The demo users' and the demo channel's IDs are not in this public repo. They come from MILES_E2E_IDS
 * (JSON, kept in Key Vault as the secret e2e-ids). See e2e/live/README.md.
 */
import './fresh-core.mts'; // first: refuse a stale @miles/core build
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Caller, ToolExecutor } from '../../packages/core/src/index.ts';
import { createMilesApp } from '../../apps/bot/src/app.ts';

const ids = JSON.parse(process.env.MILES_E2E_IDS ?? 'null') as null | {
  users: Record<'maya' | 'lena' | 'arjun' | 'sam', string>;
  unicorn?: { teamGroupId: string; channelId: string };
};
if (!ids?.users) throw new Error('Set MILES_E2E_IDS (see e2e/live/README.md).');
for (const v of ['TOOLS_URL', 'TOOLS_KEY', 'MODEL_PROVIDER', 'MODEL_ENDPOINT']) if (!process.env[v]) throw new Error(`Set ${v} (see e2e/live/README.md).`);

export const OID = ids.users;
export const UNICORN = ids.unicorn;
export type Who = keyof typeof OID;

const req = createRequire(fileURLToPath(new URL('../../apps/bot/package.json', import.meta.url)));
const { startServer } = await import(pathToFileURL(req.resolve('@microsoft/agents-hosting-express')).href);
// The same @miles/core copy the bot code uses, so error classes match as in the deployed bundle.
const { HttpToolExecutor, modelFromEnv } = await import(pathToFileURL(req.resolve('@miles/core')).href);

// Every tool call the bot makes, per turn.
let toolLog: string[] = [];
export const http = new HttpToolExecutor(process.env.TOOLS_URL!, process.env.TOOLS_KEY!);
const executor: ToolExecutor = {
  async executeTool(caller: Caller, name: string, args: unknown) {
    toolLog.push(`${name}(${JSON.stringify(args)})`);
    try { return await http.executeTool(caller, name, args); } catch (e) { toolLog.push(`  -> ${(e as Error).name}: ${(e as Error).message}`); throw e; }
  },
  async executeAction(caller: Caller, name: string, args: unknown) {
    toolLog.push(`card:${name}(${JSON.stringify(args)})`);
    return http.executeAction(caller, name, args);
  },
};

const replies: Array<Record<string, any>> = [];
const connector = createServer((rq, rs) => {
  let b = '';
  rq.on('data', (c) => (b += c));
  rq.on('end', () => { if (b) replies.push(JSON.parse(b)); rs.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: `r${replies.length}` })); });
});
await new Promise<void>((r) => connector.listen(0, r));
const connectorUrl = `http://127.0.0.1:${(connector.address() as AddressInfo).port}`;

process.env.PORT = '0';
const app = createMilesApp({ model: modelFromEnv(), executor });
const bot = startServer(app).listen(0);
await new Promise<void>((r) => bot.once('listening', () => r()));
const botUrl = `http://127.0.0.1:${(bot.address() as AddressInfo).port}`;

let n = 0;
/** A message from a demo user: a personal chat, or (inChannel) an @mention in the Unicorn demo channel. */
export async function ask(who: Who, text: string, inChannel = false) {
  replies.length = 0; toolLog = []; ++n;
  const activity: any = { type: 'message', id: `17659${n}`, channelId: 'msteams', serviceUrl: connectorUrl,
    from: { id: `29:${who}`, name: who, aadObjectId: OID[who] }, recipient: { id: '28:miles', name: 'Miles' },
    conversation: { id: `conv-${who}-${n}`, conversationType: 'personal' }, text };
  if (inChannel) {
    if (!UNICORN) throw new Error('MILES_E2E_IDS has no unicorn channel.');
    activity.conversation = { id: UNICORN.channelId, conversationType: 'channel', isGroup: true };
    activity.channelData = { team: { id: '19:teamthread@thread.tacv2', aadGroupId: UNICORN.teamGroupId }, channel: { id: UNICORN.channelId } };
    activity.text = `<at>Miles</at> ${text}`;
    activity.entities = [{ type: 'mention', mentioned: { id: '28:miles', name: 'Miles' }, text: '<at>Miles</at>' }];
  }
  const res = await fetch(`${botUrl}/api/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(activity) });
  const texts = replies.filter((r) => r.type === 'message' && r.text).map((r) => String(r.text));
  const cards = replies.flatMap((r) => (r.attachments ?? []).filter((a: any) => a.contentType === 'application/vnd.microsoft.card.adaptive').map((a: any) => a.content));
  return { status: res.status, text: texts.join('\n'), cards, tools: [...toolLog] };
}

/** A card button press (Action.Execute) by a demo user. */
export async function invoke(who: Who, verb: string, data: Record<string, unknown>) {
  toolLog = [];
  const activity = { type: 'invoke', name: 'adaptiveCard/action', id: `i${++n}`, channelId: 'msteams', serviceUrl: connectorUrl,
    from: { id: `29:${who}`, name: who, aadObjectId: OID[who] }, recipient: { id: '28:miles', name: 'Miles' },
    conversation: { id: `conv-card-${n}`, conversationType: 'personal' }, value: { action: { type: 'Action.Execute', verb, data } } };
  const res = await fetch(`${botUrl}/api/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(activity) });
  const body = (await res.json()) as any;
  return { status: res.status, body, json: JSON.stringify(body), tools: [...toolLog] };
}

export const actionsOf = (card: any) => (card?.actions ?? []).map((a: any) => a.title);
export const allText = (x: { text: string; cards: any[] }) => `${x.text}\n${JSON.stringify(x.cards)}`;
export const toolNames = (tools: string[]) => tools.filter((t) => !t.startsWith('  ')).map((t) => t.split('(')[0]).join(', ');
/** Only these cases run when set, e.g. ONLY=1,2,3 (case IDs). */
export const only = (id: string | number) => !process.env.ONLY || process.env.ONLY.split(',').includes(String(id));

const results: Array<{ id: string; name: string; pass: boolean; notes: string }> = [];
export function record(id: string | number, name: string, pass: boolean, notes: string, detail: unknown) {
  results.push({ id: String(id), name, pass, notes });
  console.log(`\n=== ${id}. ${name}: ${pass ? 'PASS' : 'FAIL'} — ${notes}`);
  console.log(JSON.stringify(detail, null, 1).slice(0, 4000));
}

/** Prints the summary and exits (the bot server would otherwise keep the process alive). */
export function finish(): never {
  console.log('\n\nSUMMARY');
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id}. ${r.name} — ${r.notes}`);
  bot.close(); connector.close();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}
