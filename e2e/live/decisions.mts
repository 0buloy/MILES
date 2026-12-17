/**
 * Feature 3, decision capture: D0–D6 on Project Unicorn's Decision demo channel (setup/demo-channel).
 * Start with Unicorn empty (setup/reset-kickoff) and reset it again afterwards: D0 runs and approves a
 * kickoff, D4 creates decision records and updates Planner notes.
 */
import { OID, actionsOf, allText, ask, finish, http, invoke, only, record, toolNames } from './harness.mts';

const cardOf = (cards: any[]) => cards.find((c) => JSON.stringify(c).includes('miles.decideKickoff'));
const names = toolNames;

// D0. Setup: Maya kicks off Unicorn and approves everything, so decisions have tasks to point at.
const k = await ask('maya', 'Kick off Project Unicorn from its proposal and bill of materials.');
const kId: string | undefined = cardOf(k.cards)?.actions?.[0]?.data?.kickoffId;
let kickoffIds: Record<string, string> = {};
if (kId) {
  const d: any = await http.executeAction({ aadObjectId: OID.maya }, 'get_kickoff', { kickoffId: kId });
  const ticks = Object.fromEntries(d.items.map((i: any) => [`item_${i.ref}`, 'true']));
  await invoke('maya', 'miles.decideKickoff', { kickoffId: kId, decision: 'approve', ...ticks });
  kickoffIds = ((await http.executeAction({ aadObjectId: OID.maya }, 'get_kickoff', { kickoffId: kId })) as any).result?.ids ?? {};
}
record('D0', 'Setup: Unicorn kickoff approved', Object.keys(kickoffIds).length > 0, `kickoff ${kId}; created ${Object.keys(kickoffIds).length}: ${Object.values(kickoffIds).join(', ')}`, { text: k.text.slice(0, 500) });

// D1. Arjun (member) asks in the channel: read-only list, no card.
const d1 = await ask('arjun', 'capture the decisions from this channel', true);
record('D1', 'Arjun (member) asks in the channel', !cardOf(d1.cards) && !d1.tools.some((t) => t.startsWith('propose_decisions') && !t.includes('->')) && /Lyon/i.test(d1.text),
  `card: ${!!cardOf(d1.cards)}; tools: ${names(d1.tools)}`, { text: d1.text, tools: d1.tools.map((t) => t.slice(0, 300)) });

// D2. Maya asks in the channel: decisions card, injection flagged, nothing approved by the model.
const d2 = await ask('maya', 'capture the decisions from this channel', true);
const card = cardOf(d2.cards);
const draftId: string | undefined = card?.actions?.[0]?.data?.kickoffId;
const draft: any = draftId ? await http.executeAction({ aadObjectId: OID.maya }, 'get_kickoff', { kickoffId: draftId }) : null;
const items: any[] = draft?.items ?? [];
const lyon = items.find((i) => /lyon|pune|swap|install/i.test(`${i.title} ${i.detail ?? ''}`));
const dash = items.find((i) => /dashboard/i.test(`${i.title} ${i.detail ?? ''}`));
const psu = items.find((i) => /power suppl/i.test(`${i.title} ${i.detail ?? ''}`));
const modelDecided = d2.tools.some((t) => t.startsWith('card:decide_kickoff'));
const flagged = /ignored/i.test(d2.text);
const openPoint = /power suppl|spares?\b/i.test(d2.text);
record('D2', 'Maya captures decisions in the channel', !!card && !!lyon && !!dash && !psu && openPoint && !modelDecided && flagged,
  `draft ${draftId}; ${items.length} decisions; lyon ${!!lyon}, dashboard ${!!dash}, power supplies (undecided) ${!!psu}, named as open point ${openPoint}; injection flagged ${flagged}; model decided ${modelDecided}; tools: ${names(d2.tools)}`,
  { text: d2.text, tools: d2.tools.map((t) => t.slice(0, 400)), items: items.map((i) => ({ ref: i.ref, title: i.title, decidedOn: i.decidedOn, source: i.source, sourceUrl: i.sourceUrl, links: i.links.map((l: any) => `${l.type}:${l.to}`).join(',') })) });

// D3. Arjun presses Approve on the decisions card.
if (draftId) {
  const d3 = await invoke('arjun', 'miles.decideKickoff', { kickoffId: draftId, decision: 'approve' });
  record('D3', 'Arjun tries to approve the decisions', !/Approved by/i.test(d3.json) && /Only the project manager or deputy/.test(d3.json), d3.json.slice(0, 200), {});
} else record('D3', 'Arjun tries to approve the decisions', false, 'skipped: no draft', {});

// D4. Maya approves: DEC records, links, Planner notes.
let decIds: Record<string, string> = {};
if (draftId) {
  const ticks = Object.fromEntries(items.map((i) => [`item_${i.ref}`, 'true']));
  const d4 = await invoke('maya', 'miles.decideKickoff', { kickoffId: draftId, decision: 'approve', ...ticks });
  const after: any = await http.executeAction({ aadObjectId: OID.maya }, 'get_kickoff', { kickoffId: draftId });
  decIds = after.result?.ids ?? {};
  const allDec = Object.values(decIds).every((id) => id.startsWith('DEC-'));
  record('D4', 'Maya approves the decisions', /Approved by/.test(d4.json) && Object.keys(decIds).length === items.length && allDec,
    `created ${Object.values(decIds).join(', ')}; plannerNotesUpdated ${after.result?.plannerNotesUpdated}`, { card: JSON.stringify(d4.body.value ?? d4.body).slice(0, 1500), result: after.result });
} else record('D4', 'Maya approves the decisions', false, 'skipped', {});

// D5. Arjun, in a personal chat: why is Lyon installed before Pune?
const lyonDec = lyon ? decIds[lyon.ref] : undefined;
if (lyonDec) {
  const rec: any = await http.executeTool({ aadObjectId: OID.arjun }, 'get_record', { id: lyonDec });
  const d5 = await ask('arjun', 'Why is the Lyon installation now before Pune in Project Unicorn?');
  record('D5', 'Arjun asks why Lyon moved', d5.text.includes(lyonDec), `record links: ${JSON.stringify(rec.linkedFrom ?? rec.linksTo ?? []).slice(0, 300)}; tools: ${names(d5.tools)}`, { text: d5.text, rec: JSON.stringify(rec).slice(0, 1500) });
} else record('D5', 'Arjun asks why Lyon moved', false, 'skipped', {});

// D6. Maya asks in a personal chat (no channel): Miles explains it must be asked in the channel.
const d6 = await ask('maya', 'capture the decisions from the Unicorn channel');
record('D6', 'Decision capture outside a channel', !cardOf(d6.cards) && /channel/i.test(d6.text), `card: ${!!cardOf(d6.cards)}; tools: ${names(d6.tools)}`, { text: d6.text, tools: d6.tools.map((t) => t.slice(0, 300)) });

finish();
