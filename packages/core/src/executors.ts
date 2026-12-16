import type { ToolExecutor } from './agent.js';
import { AccessDeniedError } from './roles.js';
import { runCardAction, runModelTool, ToolInputError, type CardActionResult, type ToolDeps } from './tools.js';
import type { Caller } from './types.js';

/** Runs tools in this process. Used by tests, local development and the Azure Functions app itself. */
export class InProcessToolExecutor implements ToolExecutor {
  constructor(private readonly deps: ToolDeps) {}

  executeTool(caller: Caller, name: string, args: unknown): Promise<unknown> {
    return runModelTool(this.deps, caller, name, args);
  }

  executeAction<T extends CardActionResult = CardActionResult>(caller: Caller, name: string, args: unknown): Promise<T> {
    return runCardAction(this.deps, caller, name, args) as Promise<T>;
  }
}

/** Wire format between the bot and the Azure Functions app. */
export interface ToolRequestBody {
  caller: Caller;
  args: unknown;
}

export type ToolResponseBody = { ok: true; result: unknown } | { ok: false; error: string; kind: 'access_denied' | 'invalid_input' | 'failed' };

/**
 * Calls the Miles tools in Azure Functions. The bot is the only client:
 * the Functions app accepts requests only with the bot's key (milestone 1) and later its managed identity.
 */
export class HttpToolExecutor implements ToolExecutor {
  constructor(private readonly baseUrl: string, private readonly functionKey: string) {}

  private async post(path: string, caller: Caller, args: unknown): Promise<unknown> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-functions-key': this.functionKey },
      body: JSON.stringify({ caller, args } satisfies ToolRequestBody),
    });
    const body = (await res.json().catch(() => null)) as ToolResponseBody | null;
    if (!body) throw new Error(`Miles tools returned ${res.status} with no JSON body.`);
    if (body.ok) return body.result;
    if (body.kind === 'access_denied') throw new AccessDeniedError(body.error);
    if (body.kind === 'invalid_input') throw new ToolInputError(body.error);
    throw new Error(body.error);
  }

  executeTool(caller: Caller, name: string, args: unknown): Promise<unknown> {
    return this.post(`tools/${encodeURIComponent(name)}`, caller, args);
  }

  async executeAction<T extends CardActionResult = CardActionResult>(caller: Caller, name: string, args: unknown): Promise<T> {
    return (await this.post(`actions/${encodeURIComponent(name)}`, caller, args)) as T;
  }
}

/** Maps an error to the wire format without leaking internals. */
export function toErrorBody(err: unknown): ToolResponseBody {
  if (err instanceof AccessDeniedError) return { ok: false, kind: 'access_denied', error: err.message };
  if (err instanceof ToolInputError) return { ok: false, kind: 'invalid_input', error: err.message };
  return { ok: false, kind: 'failed', error: 'Internal error.' };
}
