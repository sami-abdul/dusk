import { commsDisplayName, draftWords, type CommsAbout, type CommsOpenPoint } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import {
  buildCommsChat, CHANNEL_ORDER, draftArrived, isClosedDraft, isComment, openInboundMessages, timeOf,
  type CommsPerson, type CommsThread,
} from './comms-people';
import { plainLine } from './comms-words';
import type { CommsItem, CommsMessage } from './types';

/**
 * What the page itself knows about a person. It fills the panel until the server's answer is here,
 * and stays when that cannot be read. It holds only what the open conversations show.
 */

const LINE_CHARS = 140;

function line(text: string): string {
  const flat = plainLine(plainWords(text.trim())).replace(/\s+/g, ' ');
  const chars = Array.from(flat);
  return chars.length > LINE_CHARS ? `${chars.slice(0, LINE_CHARS - 1).join('').trimEnd()}…` : flat;
}

/** The messages at the end of a conversation that one side wrote and the other did not answer. */
function openEnd(item: CommsItem, fromOperator: boolean): CommsMessage[] {
  if (!fromOperator) return openInboundMessages(item);
  const open: CommsMessage[] = [];
  for (const message of [...(item.messages ?? [])].reverse()) {
    if (isComment(item, message) || !message.text.trim()) continue;
    if (message.isOperator !== fromOperator) break;
    open.unshift(message);
  }
  return open;
}

/** Where things stand with someone whose conversations are all closed. */
const CLOSED = {
  archived: 'Archived. They come back with the next message.',
  gone: 'Closed. This is how it last looked.',
};

export function aboutFromPage(
  person: CommsPerson, threads: readonly CommsThread[], state: 'open' | keyof typeof CLOSED = 'open'
): CommsAbout {
  // In a group a point says who wrote it
  const sender = (message: CommsMessage) => (person.kind === 'group' && !message.isOperator ? `${commsDisplayName(message.sender)}: ` : '');
  const point = (itemId: string, message: CommsMessage): CommsOpenPoint =>
    ({ id: `${itemId}:${message.id}`, text: sender(message) + line(message.text), at: message.sentAt, itemId, messageId: message.id });
  const waitingOnYou: CommsOpenPoint[] = [];
  const waitingOnThem: CommsOpenPoint[] = [];
  for (const thread of threads) {
    for (const { conversation, item } of thread.entries) {
      if (!item?.messages) continue;
      if (conversation.next === 'you') waitingOnYou.push(...openEnd(item, false).map((message) => point(item.id, message)));
      else if (thread.next === 'them') waitingOnThem.push(...openEnd(item, true).slice(-1).map((message) => point(item.id, message)));
    }
    // A draft that was sent waits for their answer until the conversation shows it as a message
    const sent = thread.next === 'them' ? thread.sent?.item : null;
    const shown = sent && thread.entries.some(({ item }) =>
      item && draftArrived(sent, (item.messages ?? []).filter((message) => message.isOperator && !isComment(item, message))));
    const [words] = sent && !shown ? buildCommsChat(sent) : [];
    if (sent && words) waitingOnThem.push({ id: words.id, text: line(words.text), at: sent.updatedAt, itemId: sent.id, messageId: words.id });
  }
  const newestFirst = (a: { at: string | null }, b: { at: string | null }) => timeOf(b.at) - timeOf(a.at);
  const drafts = threads.flatMap(({ drafts: list }) => list).flatMap(({ conversation, item }) => (item && !isClosedDraft(conversation) ? [item] : []))
    .sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
  const call = threads.find(({ channelGroup }) => channelGroup === 'Calls')?.entries.at(-1);
  const channels = CHANNEL_ORDER.filter((group) => group !== 'Calls' && person.conversations.some(({ channelGroup }) => channelGroup === group));
  const links = new Map(drafts.filter(({ threadLink }) => threadLink).map((item) => [item.threadLink!, item]));

  return {
    personId: person.id,
    status: state !== 'open' ? { line: CLOSED[state], since: null, tone: 'calm' } : {
      line: person.next === 'you' ? 'They wait on your answer.'
        : person.next === 'draft' ? 'A draft waits to be checked.'
        : person.next === 'them' ? 'You wrote last. They have not answered yet.'
        : 'Nothing is open.',
      since: person.waitingSince,
      tone: person.next === 'you' || person.next === 'draft' ? 'attention' : 'calm',
    },
    facts: channels.length > 0 ? [{ label: channels.length > 1 ? 'Channels' : 'Channel', value: channels.join(', ') }] : [],
    // The newest that are open, in the order they were written
    waitingOnYou: waitingOnYou.sort(newestFirst).slice(0, 5).reverse(),
    waitingOnThem: waitingOnThem.sort(newestFirst).slice(0, 3).reverse(),
    draft: drafts[0] ? { itemId: drafts[0].id, state: 'Not sent', madeAt: drafts[0].updatedAt, line: line(draftWords(drafts[0].fullText)) } : null,
    calls: {
      next: null,
      last: call
        ? { itemId: call.conversation.itemId, title: call.conversation.subject ?? 'Call', at: call.conversation.lastActivityAt, line: call.item ? line(call.item.messages?.at(-1)?.text ?? call.item.fullText) : null }
        : null,
    },
    work: [...links].map(([link, item]) => ({ kind: 'thread' as const, title: item.subject || 'The thread with this draft', state: '', link, at: item.updatedAt })),
    summary: null,
  };
}

/**
 * Only this page knows that a draft closed while the operator was in the middle of it. Until they say how
 * that ended, "Nothing has been sent" and "Nobody waits" may both be wrong.
 */
export function withClosedDraft(about: CommsAbout, person: CommsPerson): CommsAbout {
  if (person.next === 'you' || !person.conversations.some(isClosedDraft)) return about;
  return { ...about, status: { line: 'A draft closed. Say in the conversation whether you sent it.', since: null, tone: 'attention' } };
}

/** The links of a fact that the panel opens, such as an address to write to. Anything else stays text. */
export function safeAboutLink(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return ['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}
