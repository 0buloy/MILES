import { Activity, ActivityTypes } from '@microsoft/agents-activity';
import {
  AgentApplication,
  CardFactory,
  MemoryStorage,
  MessageFactory,
  type TurnContext,
  type TurnState,
} from '@microsoft/agents-hosting';
import {
  AccessDeniedError,
  confirmRequirementCard,
  decisionCard,
  explainImpact,
  proposalCard,
  runAgentTurn,
  ToolInputError,
  VERB_CONFIRM,
  VERB_DECIDE,
  type AdaptiveCard,
  type Caller,
  type ChangeRequest,
  type MemoryRecord,
  type ModelClient,
  type ToolExecutor,
} from '@miles/core';

interface ConversationState {
  /** Responses API conversation continuation for this Teams conversation. */
  lastResponseId?: string;
}
type AppState = TurnState<ConversationState>;

/** What the Agents SDK passes to an Action.Execute handler: the whole action, with the button's data inside. */
interface CardAction<T> {
  type: string;
  verb: string;
  data?: T;
}

export interface BotDeps {
  /** Null when no model key is configured yet; the bot then says so instead of failing. */
  model: ModelClient | null;
  executor: ToolExecutor;
}

/** The caller is always the Microsoft Teams user on the activity — never anything the model says. */
export function callerFrom(context: TurnContext): Caller | null {
  const from = context.activity.from;
  return from?.aadObjectId ? { aadObjectId: from.aadObjectId, ...(from.name ? { displayName: from.name } : {}) } : null;
}

const WELCOME =
  "Hi, I'm Miles. I know why each task in your projects exists. Ask me what a customer's change request would affect, or which requirement a task comes from. I only propose; your project manager approves.";

function friendly(err: unknown): string {
  if (err instanceof AccessDeniedError || err instanceof ToolInputError) return err.message;
  // By name as well: a second copy of @miles/core (e.g. in tests) has its own error classes.
  if (err instanceof Error && (err.name === 'AccessDeniedError' || err.name === 'ToolInputError')) return err.message;
  return 'Something went wrong on my side. Please try again in a minute.';
}

async function candidates(executor: ToolExecutor, caller: Caller, change: ChangeRequest): Promise<MemoryRecord[]> {
  const reqs = (await executor.executeTool(caller, 'get_requirements', { projectId: change.projectId })) as MemoryRecord[];
  return reqs.filter((r) => change.candidateRequirementIds.includes(r.id));
}

export function createMilesApp(deps: BotDeps): AgentApplication<AppState> {
  const app = new AgentApplication<AppState>({ storage: new MemoryStorage() });

  app.onConversationUpdate('membersAdded', async (context) => {
    const botId = context.activity.recipient?.id;
    const added = context.activity.membersAdded ?? [];
    if (added.some((m) => m.id !== botId)) await context.sendActivity(WELCOME);
  });

  app.onActivity('message', async (context, state) => {
    const caller = callerFrom(context);
    if (!caller) {
      await context.sendActivity('I can only help people signed in to Microsoft Teams in this organisation.');
      return;
    }
    // In channels and group chats, drop the "@Miles" mention from the text.
    const text = (context.activity.removeRecipientMention?.() ?? context.activity.text ?? '').trim();
    if (!text) {
      await context.sendActivity(WELCOME);
      return;
    }
    if (!deps.model) {
      await context.sendActivity('My language model is not configured yet. Ask an admin to set the model settings (see docs/setup.md).');
      return;
    }
    await context.sendActivity(Activity.fromObject({ type: ActivityTypes.Typing }));
    try {
      const result = await runAgentTurn({
        model: deps.model,
        executor: deps.executor,
        caller,
        userText: text,
        ...(state.conversation.lastResponseId ? { previousResponseId: state.conversation.lastResponseId } : {}),
      });
      state.conversation.lastResponseId = result.responseId;
      await context.sendActivity(result.text);
      for (const changeId of result.proposedChangeIds) {
        const change = await deps.executor.executeAction(caller, 'get_change', { changeId });
        const card = confirmRequirementCard(change, await candidates(deps.executor, caller, change));
        await context.sendActivity(MessageFactory.attachment(CardFactory.adaptiveCard(card)));
      }
    } catch (err) {
      console.error('message turn failed', err);
      await context.sendActivity(friendly(err));
    }
  });

  // Step 1 → 2: the PM confirms the requirement; trace, explain, and show the decision card.
  app.adaptiveCards.actionExecute<CardAction<{ changeId: string; requirementId: string }>>(VERB_CONFIRM, async (context, _state, action): Promise<AdaptiveCard | string> => {
    const caller = callerFrom(context);
    if (!caller) return 'Unknown user.';
    const data = action.data ?? { changeId: '', requirementId: '' };
    try {
      const change = await deps.executor.executeAction(caller, 'confirm_requirement', { changeId: data.changeId, requirementId: data.requirementId });
      const req = (await deps.executor.executeTool(caller, 'get_record', { id: data.requirementId })) as MemoryRecord;
      const explanation = deps.model
        ? await explainImpact(deps.model, change, req.title)
        : `This change affects ${change.impact?.length ?? 0} linked items. Nothing changes until you approve.`;
      return proposalCard(change, explanation, true);
    } catch (err) {
      return friendly(err);
    }
  });

  // Step 2 → done: Approve or Reject. The role is checked again in the tools, whoever sees the button.
  app.adaptiveCards.actionExecute<CardAction<{ changeId: string; decision: 'approve' | 'reject' }>>(VERB_DECIDE, async (context, _state, action): Promise<AdaptiveCard | string> => {
    const caller = callerFrom(context);
    if (!caller) return 'Unknown user.';
    const data = action.data ?? { changeId: '', decision: 'reject' as const };
    try {
      const change = await deps.executor.executeAction(caller, 'decide_change', { changeId: data.changeId, decision: data.decision });
      return decisionCard(change, context.activity.from?.name ?? 'the project manager');
    } catch (err) {
      return friendly(err);
    }
  });

  app.onError(async (context, error) => {
    console.error('unhandled bot error', error);
    await context.sendActivity('Something went wrong on my side. Please try again in a minute.');
  });

  return app;
}
