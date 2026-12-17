import { EXPLAIN_INSTRUCTIONS, MILES_INSTRUCTIONS, quoteUntrusted, withInjectionNote } from './instructions.js';
import type { ModelClient, ModelInput } from './llm.js';
import { AccessDeniedError } from './roles.js';
import { modelToolSpecs, ToolInputError, type CardActionResult } from './tools.js';
import type { Caller, ChangeRequest } from './types.js';

/** Executes tools on behalf of a caller: in process (tests, local) or through Azure Functions. */
export interface ToolExecutor {
  executeTool(caller: Caller, name: string, args: unknown): Promise<unknown>;
  executeAction<T extends CardActionResult = CardActionResult>(caller: Caller, name: string, args: unknown): Promise<T>;
}

export interface AgentResult {
  text: string;
  responseId: string;
  /** Changes opened in this turn; the bot sends a confirmation card for each. */
  proposedChangeIds: string[];
  /** Kickoff and decision drafts stored in this turn; the bot sends a review card for each. */
  proposedDraftIds: string[];
  toolCalls: Array<{ name: string; ok: boolean }>;
}

export const MAX_TOOL_ROUNDS = 8;

function errorMessage(err: unknown): string {
  if (err instanceof AccessDeniedError || err instanceof ToolInputError) return err.message;
  return 'The tool failed. Tell the person something went wrong and to try again later.';
}

/**
 * One user turn: the model may call tools, the executor runs each call as the
 * caller from Microsoft Teams, results go back as data, until the model answers.
 */
export async function runAgentTurn(opts: {
  model: ModelClient;
  executor: ToolExecutor;
  caller: Caller;
  userText: string;
  previousResponseId?: string;
}): Promise<AgentResult> {
  const tools = modelToolSpecs();
  const proposedChangeIds: string[] = [];
  const proposedDraftIds: string[] = [];
  // Text other people wrote that reached the model through a tool: checked for orders aimed at Miles.
  const untrusted: string[] = [opts.userText];
  let openPoints: string[] | undefined;
  let unanswered: Array<{ from: string; text: string }> = [];
  const toolCalls: AgentResult['toolCalls'] = [];
  let input: ModelInput[] = [{ role: 'user', content: opts.userText }];
  let previousResponseId = opts.previousResponseId;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const turn = await opts.model.respond({ instructions: MILES_INSTRUCTIONS, input, tools, previousResponseId });
    previousResponseId = turn.responseId;
    if (turn.calls.length === 0) {
      const text = withOpenPoints(turn.text, openPoints, unanswered);
      return { text: withInjectionNote(untrusted.join('\n'), text), responseId: turn.responseId, proposedChangeIds, proposedDraftIds, toolCalls };
    }
    input = [];
    for (const call of turn.calls) {
      let output: unknown;
      try {
        const args: unknown = call.arguments ? JSON.parse(call.arguments) : {};
        output = await opts.executor.executeTool(opts.caller, call.name, args);
        toolCalls.push({ name: call.name, ok: true });
        if (call.name === 'propose_change' && output && typeof output === 'object' && 'changeId' in output) {
          proposedChangeIds.push(String((output as { changeId: unknown }).changeId));
        }
        if (call.name === 'propose_kickoff' && output && typeof output === 'object' && 'kickoffId' in output) {
          proposedDraftIds.push(String((output as { kickoffId: unknown }).kickoffId));
        }
        if (call.name === 'get_channel_discussion' && output && typeof output === 'object' && 'messages' in output) {
          untrusted.push(...((output as { messages: Array<{ text?: unknown }> }).messages ?? []).map((m) => String(m.text ?? '')));
          const u = (output as { unansweredQuestions?: unknown }).unansweredQuestions;
          if (Array.isArray(u)) unanswered = u as Array<{ from: string; text: string }>;
        }
        if (call.name === 'propose_decisions' && output && typeof output === 'object' && 'draftId' in output) {
          proposedDraftIds.push(String((output as { draftId: unknown }).draftId));
          const points = (output as { openPoints?: unknown }).openPoints;
          if (Array.isArray(points)) openPoints = points.map(String);
        }
      } catch (err) {
        output = { error: err instanceof SyntaxError ? 'Arguments were not valid JSON.' : errorMessage(err) };
        toolCalls.push({ name: call.name, ok: false });
      }
      input.push({ type: 'function_call_output', callId: call.callId, output: JSON.stringify(output) });
    }
  }
  return {
    text: 'Sorry, I could not finish working that out. Please try asking in a simpler way.',
    responseId: previousResponseId ?? '',
    proposedChangeIds,
    proposedDraftIds,
    toolCalls,
  };
}

/** Explains a confirmed change from its stored trace. No tools: the data is fixed. */
export async function explainImpact(model: ModelClient, change: ChangeRequest, requirementTitle: string): Promise<string> {
  const data = {
    change: { id: change.id, title: change.title, requirement: { id: change.requirementId, title: requirementTitle } },
    affected: (change.impact ?? []).map((r) => ({
      id: r.record.id,
      kind: r.record.kind,
      title: r.record.title,
      source: r.record.source,
      reachedFrom: r.parentId,
      via: r.viaLink,
    })),
  };
  const turn = await model.respond({
    instructions: EXPLAIN_INSTRUCTIONS,
    input: [{ role: 'user', content: `${quoteUntrusted('customer_text', change.sourceText)}\n\nImpact data:\n${JSON.stringify(data, null, 2)}` }],
    tools: [],
  });
  return turn.text;
}

/** Makes sure a decision-capture answer lists the open points the model stored with the draft. */
export function withOpenPoints(answer: string, openPoints: string[] | undefined, unanswered: Array<{ from: string; text: string }> = []): string {
  let line: string;
  if (openPoints?.length) {
    if (/open points?\b/i.test(answer)) return answer;
    line = `Open points: ${openPoints.join('; ')}`;
  } else if (unanswered.length) {
    // The model stored no open points but the channel has questions nobody answered: say so, without claiming they are undecided.
    const noneSentence = /[^.\n]*(open points?:?\s*none|no open points?)[^.\n]*\.?[ \t]*/i;
    if (/open points?\b/i.test(answer) && !noneSentence.test(answer)) return answer;
    answer = answer.replace(noneSentence, '').replace(/\n{3,}/g, '\n\n');
    line = `Questions in the channel with no reply yet: ${unanswered.map((q) => `"${q.text}" (${q.from})`).join('; ')}`;
  } else {
    return answer;
  }
  const note = /\n\nNote: [^\n]*$/.exec(answer);
  return note ? `${answer.slice(0, note.index).trimEnd()}\n\n${line}${note[0]}` : `${answer.trimEnd()}\n\n${line}`;
}
