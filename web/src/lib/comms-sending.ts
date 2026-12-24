import { BRAND } from '@dusk/shared/brand';
import { commsDisplayName, isSlackChannel, REPLY_UNDO_MS } from '@dusk/shared/comms-people';
import { toast } from '@/components/liquid-glass/glass-toast';
import { newTryId } from './access-api';
import { ApiError } from './api';
import { lockReply, readReplyLock, unlockReply } from './comms-reply-lock';
import { isReplyByAgent, markReplyByAgent, readReply, writeReply } from './comms-typed';
import { errorWords } from './comms-words';
import { connectorsApi } from './connectors-api';
import type { CommsItem, OutgoingReply, ReplyFate } from './types';

/**
 * Replies to a person that go out with one press. The server keeps each for a moment and sends it once, also when this
 * page is closed by then. Here is the press, its Undo, and what the person hears of it, whatever they look at.
 *
 * The words stay in this browser until the page shows what the server keeps, and until then the reply has a lock. So a
 * page that closes, or gets no answer, loses no words and sends none twice.
 */

/** A press or an Undo without an answer is given up after this. */
const LIMIT_MS = 15_000;
/** By then a press from another window of this browser has its answer, or never gets one. */
const OLD_MS = 2 * LIMIT_MS;
const SAID_MS = 5_000;
/** For what a person should not miss. */
const LONG_MS = 12_000;

/** The conversations with a press or an Undo from this window that has no answer yet. */
const busy = new Set<string>();
/** The replies that were pressed in this window. Only here somebody waits to hear that they are out. */
const pressed = new Set<string>();

let openConversation: (commsId: string) => void = () => undefined;
/** The app says how a conversation opens. */
export function openConversationsWith(open: (commsId: string) => void): void {
  openConversation = open;
}

/** Who gets it, as the list names them. In a Slack channel that is everybody there. */
export const recipientOf = (item: CommsItem): string =>
  (isSlackChannel(item) && item.subject.trim()) || commsDisplayName(item.contact) || item.linkedReply?.recipient || 'them';

/** One toast tells all of a reply, and a change keeps what it does not name. */
const noteOf = (replyId: string) => ({ id: `reply:${replyId}`, description: undefined, action: undefined, duration: SAID_MS });
const openAction = ({ id }: Pick<CommsItem, 'id'>) => ({ label: 'Open', onAction: () => openConversation(id) });

/**
 * Whether a failed send may still have gone out. An answer that refuses the reply says that nothing
 * did. No answer at all, or one that leaves it open, does not.
 */
export function mayHaveArrived(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 && error.status !== 501;
}

/** What this window has in the box beside the words of a reply. Two windows can have words for the same conversation. */
export function wordsBeside(item: CommsItem, text: string): string {
  const [own, of] = [readReply(item), text.trim()];
  if (own.trim() === of) return '';
  // As `takeBack` puts them there
  return own.startsWith(`${of}\n\n`) ? own.slice(of.length + 2) : own;
}

/** `text` is empty when nobody knows whether the words in this window's box are those of the reply. */
export type SentWords = Pick<OutgoingReply, 'id' | 'text' | 'byAgent'>;

/** Puts the words of a reply into the box, before what stands there beside them. An agent's are read over again there. */
function putBack(item: CommsItem, text: string, others: string, byAgent?: boolean): void {
  writeReply(item, others.trim() ? `${text.trim()}\n\n${others}` : text);
  if (byAgent) markReplyByAgent(item);
}

/** Lets go of a reply here. Once it is out, `left` is what stays in the box. */
function settle(item: CommsItem, left?: string): void {
  busy.delete(item.id);
  if (left !== undefined) writeReply(item, left);
  unlockReply(item.id);
}

/**
 * Has the server drop a reply. When it is out already, only `left` stays in the box, or all of it when nobody knows
 * whose words those are. Without an answer the lock stays, and the next state asks again.
 */
async function drop(item: CommsItem, replyId: string, left: string | undefined, didNotArrive = false): Promise<ReplyFate | null> {
  busy.add(item.id);
  try {
    const request = { commsId: item.id, replyId, ...(didNotArrive && { didNotArrive }) };
    const { fate } = await connectorsApi.undoReply(item.linkedReply!.connectorId, request, AbortSignal.timeout(LIMIT_MS));
    settle(item, fate === 'undone' ? undefined : left);
    return fate;
  } catch {
    busy.delete(item.id);
    return null;
  }
}

/** Sends a reply, which goes out a moment later. False when nothing does, and then the words are still in the box. */
export async function sendReply(item: CommsItem, text: string): Promise<boolean> {
  const { connectorId, recipient, subject, outgoing } = item.linkedReply!;
  const payload = { commsId: item.id, recipient, subject, body: text };
  const replyId = newTryId();
  // One that came back can be sent again as it is, and then the box is empty
  const byAgent = isReplyByAgent(item) || outgoing?.byAgent;
  // What was typed here meanwhile stays, also when one that came back goes out as it is
  const others = wordsBeside(item, text);
  putBack(item, text, others, byAgent);
  const { at } = lockReply(item.id, undefined, { replyId });
  busy.add(item.id);
  let left = false;
  try {
    const signal = AbortSignal.timeout(LIMIT_MS);
    const { confirmationToken } = await connectorsApi.reviewReply(connectorId, payload, signal);
    left = true;
    await connectorsApi.confirmReply(connectorId, payload, confirmationToken, { replyId, byAgent, signal });
  } catch (error) {
    let fate: ReplyFate | null = 'undone';
    if (left && mayHaveArrived(error)) fate = await drop(item, replyId, others);
    else settle(item);
    if (fate === 'undone') toast.error('Nothing was sent', { ...noteOf(replyId), description: errorWords(error), duration: LONG_MS });
    else pressed.add(replyId);
    if (fate === null) {
      toast.warning(`No answer from ${BRAND.name} yet`, {
        ...noteOf(replyId), description: `Your reply to ${recipientOf(item)} goes out once or not at all. The conversation will say which.`, duration: LONG_MS,
      });
    }
    return fate !== 'undone' && fate !== null;
  }
  busy.delete(item.id);
  pressed.add(replyId);
  lockReply(item.id, at, { replyId, step: 'taken' });
  toast(`Sending to ${recipientOf(item)}`, {
    ...noteOf(replyId),
    // A little longer than Undo works, so that the same toast says that it is out
    duration: REPLY_UNDO_MS + 1_000,
    action: { label: 'Undo', onAction: () => void takeBack(item, { id: replyId, text, byAgent }) },
  });
  return true;
}

/** Saves a reply as a draft in Outlook, at once. Whether one without an answer is there, only the person can look. */
export async function saveInOutlook(item: CommsItem, text: string): Promise<boolean> {
  const { connectorId, recipient, subject } = item.linkedReply!;
  const payload = { commsId: item.id, recipient, subject, body: text };
  lockReply(item.id);
  let left = false;
  try {
    const { confirmationToken } = await connectorsApi.reviewReply(connectorId, payload);
    left = true;
    const { draftSaved } = await connectorsApi.confirmReply(connectorId, payload, confirmationToken);
    if (!draftSaved) throw new Error('The answer did not say whether it was saved.');
  } catch (error) {
    if (left && mayHaveArrived(error)) {
      toast.warning('Not sure it was saved', { description: 'Look in Outlook before you save it again.' });
    } else {
      unlockReply(item.id);
      toast.error('Nothing was saved', { description: errorWords(error) });
    }
    return false;
  }
  settle(item, '');
  toast.success('Draft saved in Outlook', { description: 'Open Outlook and send it there.' });
  return true;
}

/** What the server says when it does not take a reply back any more. */
const TOO_LATE: Record<Exclude<ReplyFate, 'undone'>, string> = {
  going: 'It goes out already', sent: 'It went out already', unsure: 'Not sure it arrived',
};

/**
 * Takes a reply back. Its words come back into the box of its conversation, which opens. `didNotArrive`: the person
 * looked, and it is not there.
 */
export async function takeBack(item: CommsItem, { id, text, byAgent }: SentWords, didNotArrive = false): Promise<void> {
  if (busy.has(item.id)) return;
  const others = text ? wordsBeside(item, text) : undefined;
  // Now and not with the answer, which a page that closes never hears
  if (others !== undefined) putBack(item, text, others, byAgent);
  lockReply(item.id, undefined, { replyId: id, step: 'back' });
  const fate = await drop(item, id, others, didNotArrive);
  // From here on the person knows. Without an answer they hear it later
  if (fate) pressed.delete(id);
  if (fate === 'undone') {
    toast.dismiss(noteOf(id).id);
    openConversation(item.id);
  } else if (fate === null) {
    toast.warning(`No answer from ${BRAND.name} yet`, {
      ...noteOf(id), description: 'It takes the reply back as soon as it answers, unless that is out by then.', duration: LONG_MS,
    });
  } else {
    toast.warning(TOO_LATE[fate], { ...noteOf(id), description: `Look in ${item.channel} before you write to ${recipientOf(item)} again.`, duration: LONG_MS });
  }
}

/** Asks again what became of a reply, because no answer came, or its page was closed. */
async function askAgain(item: CommsItem, replyId: string): Promise<void> {
  const { outgoing, answer } = item.linkedReply!;
  const there = outgoing?.id === replyId ? outgoing.text : '';
  // Once it is out, the answer has the words
  const words = there || (outgoing?.id === replyId && answer?.text) || '';
  // The window with the words can be closed by now
  if (there && !readReply(item).trim()) putBack(item, there, '', outgoing?.byAgent);
  const fate = await drop(item, replyId, words ? wordsBeside(item, words) : undefined);
  if (fate !== 'undone') return;
  pressed.delete(replyId);
  toast.warning(`Nothing was sent to ${recipientOf(item)}`, {
    ...noteOf(replyId), action: openAction(item), duration: LONG_MS,
    description: readReply(item).trim() ? 'Your words are in the box of the conversation.' : 'You wrote it in another window. When that is closed, write it again.',
  });
}

const TOLD = 'ci.commsToldReplies';
/** Replies whose bad news was told in this browser. */
const told = new Set<string>();
/** Whether this is news in this browser. A window that nobody looks at leaves it to the others. */
function isNews(replyId: string): boolean {
  if (!pressed.has(replyId) && typeof document !== 'undefined' && document.hidden) return false;
  try {
    for (const id of JSON.parse(window.localStorage.getItem(TOLD) ?? '[]') as string[]) told.add(id);
  } catch {
    // This page still knows what it told
  }
  if (told.has(replyId) && !pressed.has(replyId)) return false;
  told.add(replyId);
  try {
    window.localStorage.setItem(TOLD, JSON.stringify([...told].slice(-50)));
  } catch {
    // Told again after a reload
  }
  return true;
}

function say(item: CommsItem, { id, state, why }: OutgoingReply): void {
  if (state === 'waiting' || state === 'going' || (state === 'sent' && !pressed.has(id))) return;
  if (state !== 'sent' && !isNews(id)) return;
  pressed.delete(id);
  const name = recipientOf(item);
  if (state === 'sent') toast.success(`Sent to ${name}`, noteOf(id));
  else if (state === 'back') toast.error(`Not sent to ${name}`, { ...noteOf(id), description: why, action: openAction(item), duration: LONG_MS });
  else {
    toast.warning('Not sure it arrived', {
      ...noteOf(id), description: `${item.channel} did not say whether it has your reply to ${name}.`, action: openAction(item), duration: LONG_MS,
    });
  }
}

/** Goes through a new state: settles what this browser was not sure of, and says what became of the replies. */
export function followReplies(comms: readonly CommsItem[]): void {
  for (const item of comms) {
    if (!item.linkedReply) continue;
    const { outgoing, answer } = item.linkedReply;
    if (!busy.has(item.id)) {
      const lock = readReplyLock(item.id);
      const words = outgoing?.text || answer?.text || '';
      // Another window may have settled the lock, and a loaded page then still has the words
      const isOut = outgoing?.state === 'sent' && words !== '' && readReply(item).trim() === words.trim();
      // A person found it there, from another browser. The server then keeps the answer and forgets the reply
      const isFound = Boolean(lock?.replyId && !outgoing && answer && !wordsBeside(item, answer.text));
      // An Undo that this window or the server still knows of. One in another window can have its answer any moment
      const isAskedBack = lock?.step === 'back' && (outgoing?.id === lock.replyId || pressed.has(lock.replyId!));
      if (isFound || (outgoing && lock?.step !== 'back' && (lock?.replyId === outgoing.id || isOut))) settle(item, words && wordsBeside(item, words));
      // Until then it can still be coming from another window
      else if (lock?.replyId && (isAskedBack || Date.now() - Date.parse(lock.at) > OLD_MS)) void askAgain(item, lock.replyId);
    }
    if (outgoing) say(item, outgoing);
  }
}
