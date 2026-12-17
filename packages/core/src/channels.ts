import { assertGuid, type Graph } from './graph.js';
import type { TeamsPlace } from './types.js';

/** One message from a Microsoft Teams channel, as plain text. */
export interface ChannelMessage {
  id: string;
  from: string;
  createdAt: string;
  text: string;
  /** Link that opens the message in Microsoft Teams. */
  webUrl?: string;
  /** The thread's root message, for replies. */
  replyTo?: string;
}

/** Reads a team channel (or one thread) so Miles can capture the decisions in it. */
export interface ChannelReader {
  read(place: TeamsPlace, opts?: { days?: number; top?: number }): Promise<ChannelMessage[]>;
}

/** Messages older than this are not read unless asked. */
export const DEFAULT_CHANNEL_DAYS = 14;
/** The most messages read at once (roots plus replies). */
export const MAX_CHANNEL_MESSAGES = 100;
const MAX_MESSAGE_CHARS = 1500;

export function assertPlace(place: TeamsPlace): void {
  assertGuid(place.teamGroupId, 'teamGroupId');
  if (!/^19:[A-Za-z0-9_.@-]{1,200}$/.test(place.channelId)) throw new Error('Invalid channel ID.');
  if (place.threadId !== undefined && !/^\d{1,20}$/.test(place.threadId)) throw new Error('Invalid thread ID.');
}

/** Plain text from a Teams message body (HTML or text). */
export function messageText(content: string, contentType: string): string {
  let t = content;
  if (contentType === 'html') {
    t = t
      .replace(/<at[^>]*>(.*?)<\/at>/gi, '@$1')
      .replace(/<(br|\/p|\/div|\/li)\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&');
  }
  t = t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > MAX_MESSAGE_CHARS ? `${t.slice(0, MAX_MESSAGE_CHARS)}…` : t;
}

interface GraphMessage {
  id: string;
  replyToId?: string | null;
  messageType: string;
  createdDateTime: string;
  deletedDateTime?: string | null;
  webUrl?: string | null;
  from?: { user?: { displayName?: string | null } | null; application?: unknown } | null;
  body: { contentType: string; content: string };
  replies?: GraphMessage[];
}

/** Turns Graph messages into plain ones: people's messages only (no bots, system events or deleted messages). */
export function fromGraphMessages(roots: GraphMessage[], since: string, top: number): ChannelMessage[] {
  const out: ChannelMessage[] = [];
  const add = (m: GraphMessage) => {
    if (m.messageType !== 'message' || m.deletedDateTime || !m.from?.user || m.createdDateTime < since) return;
    const text = messageText(m.body.content, m.body.contentType);
    if (!text) return;
    out.push({
      id: m.id,
      from: m.from.user.displayName ?? 'Someone',
      createdAt: m.createdDateTime,
      text,
      ...(m.webUrl ? { webUrl: m.webUrl } : {}),
      ...(m.replyToId ? { replyTo: m.replyToId } : {}),
    });
  };
  for (const root of roots) {
    add(root);
    for (const reply of root.replies ?? []) add({ ...reply, replyToId: reply.replyToId ?? root.id });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-top);
}

/**
 * Questions (or "let's discuss later") that nothing answered: no later message in the same thread.
 * A hint for open points; in a flat channel a later post may still have settled it.
 */
export function unansweredQuestions(messages: ChannelMessage[]): Array<{ from: string; text: string }> {
  const threadOf = (m: ChannelMessage) => m.replyTo ?? m.id;
  return messages
    .filter((m) => /\?|\b(let'?s|to) discuss\b|\bdiscuss (it )?later\b|\btbd\b/i.test(m.text))
    .filter((m) => !messages.some((o) => threadOf(o) === threadOf(m) && o.createdAt > m.createdAt))
    .map((m) => ({ from: m.from, text: m.text.length > 200 ? `${m.text.slice(0, 200)}…` : m.text }));
}

/**
 * Reads channel messages with the Miles app identity. Needs the resource-specific permission
 * ChannelMessage.Read.Group, which a team grants when the Miles app is installed in it.
 */
export class GraphChannelReader implements ChannelReader {
  constructor(private readonly graph: Graph, private readonly now: () => Date = () => new Date()) {}

  async read(place: TeamsPlace, opts: { days?: number; top?: number } = {}): Promise<ChannelMessage[]> {
    assertPlace(place);
    const days = Math.min(Math.max(opts.days ?? DEFAULT_CHANNEL_DAYS, 1), 90);
    const top = Math.min(Math.max(opts.top ?? MAX_CHANNEL_MESSAGES, 1), MAX_CHANNEL_MESSAGES);
    const since = new Date(this.now().getTime() - days * 86_400_000).toISOString();
    const base = `/teams/${place.teamGroupId}/channels/${encodeURIComponent(place.channelId)}/messages`;
    if (place.threadId) {
      const root = (await this.graph.request<GraphMessage>('GET', `${base}/${place.threadId}?$expand=replies`)).body;
      return fromGraphMessages([root], since, top);
    }
    const roots = (await this.graph.request<{ value: GraphMessage[] }>('GET', `${base}?$top=50&$expand=replies`)).body.value;
    return fromGraphMessages(roots, since, top);
  }
}

/** A fixed set of messages, e.g. db/seed/unicorn-channel.json. For tests and local runs. */
export class MemoryChannelReader implements ChannelReader {
  constructor(private readonly messages: ChannelMessage[]) {}

  async read(place: TeamsPlace): Promise<ChannelMessage[]> {
    assertPlace(place);
    if (!place.threadId) return [...this.messages];
    return this.messages.filter((m) => m.id === place.threadId || m.replyTo === place.threadId);
  }
}
