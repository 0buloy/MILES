import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from '@azure/functions';
import {
  assertPlace,
  runCardAction,
  runModelTool,
  toErrorBody,
  toolDepsFromEnv,
  type TeamsPlace,
  type ToolDeps,
  type ToolRequestBody,
  type ToolResponseBody,
} from '@miles/core';

/**
 * Miles tools. Only the bot calls these (function key now, its managed identity later).
 * The caller in the body comes from the Microsoft Teams activity the bot received; every
 * tool checks that caller's project role before reading or writing anything.
 */
let deps: Promise<ToolDeps> | undefined;
const getDeps = () =>
  (deps ??= toolDepsFromEnv().catch((err: unknown) => {
    // Don't keep a failed connection (e.g. Azure SQL still resuming from auto-pause): try again on the next request.
    deps = undefined;
    throw err;
  }));

function readBody(body: unknown): ToolRequestBody {
  const b = body as Partial<ToolRequestBody> | null;
  if (!b || typeof b.caller?.aadObjectId !== 'string' || !b.caller.aadObjectId) throw new Error('Request needs caller.aadObjectId.');
  // The channel the person asked in, as the bot read it from the Teams activity. Dropped if malformed.
  let place: TeamsPlace | undefined;
  if (b.caller.place) {
    try {
      assertPlace(b.caller.place);
      place = { teamGroupId: b.caller.place.teamGroupId, channelId: b.caller.place.channelId, ...(b.caller.place.threadId ? { threadId: b.caller.place.threadId } : {}) };
    } catch {
      place = undefined;
    }
  }
  return { caller: { aadObjectId: b.caller.aadObjectId, ...(place ? { place } : {}) }, args: b.args ?? {} };
}

async function handle(
  kind: 'tool' | 'action',
  req: HttpRequest,
  ctx: InvocationContext,
): Promise<HttpResponseInit> {
  const name = req.params.name ?? '';
  let body: ToolRequestBody;
  try {
    body = readBody(await req.json());
  } catch (err) {
    return { status: 400, jsonBody: { ok: false, kind: 'invalid_input', error: (err as Error).message } satisfies ToolResponseBody };
  }
  try {
    const d = await getDeps();
    const result = kind === 'tool' ? await runModelTool(d, body.caller, name, body.args) : await runCardAction(d, body.caller, name, body.args);
    ctx.log(`${kind} ${name} ok for ${body.caller.aadObjectId}`);
    return { status: 200, jsonBody: { ok: true, result } satisfies ToolResponseBody };
  } catch (err) {
    const out = toErrorBody(err);
    if (!out.ok && out.kind === 'failed') ctx.error(`${kind} ${name} failed`, err);
    else ctx.warn(`${kind} ${name} refused: ${(err as Error).message}`);
    const status = !out.ok && out.kind === 'access_denied' ? 403 : !out.ok && out.kind === 'invalid_input' ? 400 : 500;
    return { status, jsonBody: out };
  }
}

app.http('tools', { methods: ['POST'], authLevel: 'function', route: 'tools/{name}', handler: (req, ctx) => handle('tool', req, ctx) });
app.http('actions', { methods: ['POST'], authLevel: 'function', route: 'actions/{name}', handler: (req, ctx) => handle('action', req, ctx) });
