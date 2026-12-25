import { BRAND } from '@dusk/shared/brand';
import { commsDisplayName, isSlackChannel, REPLY_UNDO_MS } from '@dusk/shared/comms-people';
import { toast } from '@/components/liquid-glass/glass-toast';
import { newTryId } from './access-api';
import { api, ApiError } from './api';
import { isOnItsWay } from './comms';
import { isTakenBack, keepSentWords, lockReply, markTakenBack, readReplyLock, readSentWords, subscribeReplyLocks, unlockReply } from './comms-reply-lock';
import { isReplyByAgent, markReplyByAgent, readReply, writeReply } from './comms-typed';
import { errorWords } from './comms-words';
import { connectorsApi } from './connectors-api';
import type { CommsItem, DashboardSnapshot, OutgoingReply, ReplyFate, ReplyUndone } from './types';

/**
 * Replies to a person that go out with one press. The server keeps each for a moment and sends it once, also when this
 * page is closed by then. Here is the press, its Undo, and what the person hears of it, whatever they look at.
 *
 * The press takes the words out of the box, and this window keeps them until the page shows that the server has them.
 * Meanwhile the reply has a lock, which every window sees. Only the server settles it. A window that waits for its
 * answer asks again by itself, so a page that closes, or gets no answer, loses no words and sends none twice.
 */

/** A press without an answer is given up after this. */
const LIMIT_MS = 15_000;
/** An Undo is in time for a few seconds only. So one without an answer ends soon, and the next one follows. */
const TRY_MS = 3_000;
const AGAIN_MS = 1_000;
/** Without a state from the server for so long, nothing that waits there goes out by itself any more, and nothing hurries. */
const HURRY_MS = 60_000;
const SELDOM_MS = 15_000;
/** A window that takes a reply back says so with every try. One that is silent for so long is closed. */
const LEFT_MS = TRY_MS + 2 * AGAIN_MS;
/** By then a press from another window has its answer, or never gets one. */
const OLD_MS = LIMIT_MS + TRY_MS + LEFT_MS;
/** By then a reply that the server took is out, so that asking for it takes nothing back. */
const OUT_MS = 2 * REPLY_UNDO_MS;
const SAID_MS = 5_000;
/** For what a person should not miss. */
const LONG_MS = 12_000;

/** The conversations with a request from this window that has no answer yet. */
const busy = new Set<string>();
/** The replies that were pressed in this window. Only here somebody waits to hear that they are out. */
const pressed = new Set<string>();
/** The replies that this window takes back, and whether the person says that they did not arrive. */
const undoing = new Map<string, boolean>();
/** When this window first and last asked the server about an open reply. */
const asked = new Map<string, { first: number; last: number }>();

let openConversation: (commsId: string) => void = () => undefined;
/** The app says how a conversation opens. */
export function openConversationsWith(open: (commsId: string) => void): void {
  openConversation = open;
}
/** A conversation that Undo just led back to, so its box takes the cursor when it mounts. */
let focusReplyId: string | null = null;
export function takeFocusReply(itemId: string): boolean {
  if (focusReplyId !== itemId) return false;
  focusReplyId = null;
  return true;
}

/** Who gets it, as the list names them. In a Slack channel that is everybody there. */
export const recipientOf = (item: CommsItem): string =>
  (isSlackChannel(item) && item.subject.trim()) || commsDisplayName(item.contact) || item.linkedReply?.recipient || 'them';

/** One toast tells all of a reply, and a change keeps what it does not name. */
const noteOf = (replyId: string) => ({ id: `reply:${replyId}`, description: undefined, action: undefined, duration: SAID_MS });
const openAction = ({ id }: Pick<CommsItem, 'id'>) => ({ label: 'Open', onAction: () => openConversation(id) });
const ageOf = (at: string) => Date.now() - Date.parse(at);

/**
 * Whether a failed send may still have gone out. An answer that refuses the reply says that nothing
 * did. No answer at all, or one that leaves it open, does not.
 */
export function mayHaveArrived(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 && error.status !== 501;
}

/** Puts the words of a reply into the box, before what was typed there since. An agent's are read over again there. */
function putBack(item: CommsItem, { text = '', byAgent }: Omit<ReplyUndone, 'fate'>): void {
  if (!text) return;
  const others = readReply(item);
  writeReply(item, others.trim() ? `${text.trim()}\n\n${others}` : text);
  if (byAgent) markReplyByAgent(item);
}

/** Has the server drop a reply. Null without an answer. */
async function drop(item: CommsItem, replyId: string, didNotArrive = false): Promise<ReplyUndone | null> {
  busy.add(item.id);
  try {
    const request = { commsId: item.id, replyId, ...(didNotArrive && { didNotArrive }) };
    return await connectorsApi.undoReply(item.linkedReply!.connectorId, request, AbortSignal.timeout(TRY_MS));
  } catch {
    return null;
  } finally {
    busy.delete(item.id);
  }
}

/** Nothing is open here any more about a reply: the page shows the rest by itself. */
function letGo(item: CommsItem, replyId: string): void {
  undoing.delete(replyId);
  asked.delete(replyId);
  if (readSentWords(item.id)?.id === replyId) keepSentWords(item.id, null);
  if (readReplyLock(item.id)?.replyId === replyId) unlockReply(item.id);
}

/** Settles a reply with what the server said. Returns whether its words stand in the conversation again. */
function settle(item: CommsItem, replyId: string, { fate, ...told }: ReplyUndone): boolean {
  const own = readSentWords(item.id);
  let hasWords = false;
  if (fate === 'undone' && !isTakenBack(replyId)) {
    const outgoing = newest(item).linkedReply?.outgoing;
    const words = told.text ? told
      : own?.id === replyId ? own
      : outgoing?.id === replyId && outgoing.text ? outgoing
      : null;
    // The one that it should have replaced stands in the conversation as before, with the same words
    const isThere = !told.text && own?.id === replyId && own.replaces !== undefined && own.replaces === outgoing?.id;
    if (words && !isThere) putBack(item, words);
    if (words) markTakenBack(replyId);
    hasWords = Boolean(words);
  }
  letGo(item, replyId);
  return hasWords;
}

const noAnswer = (replyId: string, description: string) =>
  toast.warning(`No answer from ${BRAND.name} yet`, { ...noteOf(replyId), description, duration: LONG_MS });

const notSent = (item: CommsItem, replyId: string, hasWords: boolean) =>
  toast.warning(`Nothing was sent to ${recipientOf(item)}`, {
    ...noteOf(replyId),
    action: openAction(item),
    duration: LONG_MS,
    description: hasWords
      ? 'Your words are back in the conversation.'
      : 'You wrote it in another window. When that is closed, write it again.',
  });

/**
 * Sends a reply, which goes out a moment later: what stands in the box, or as it is the one that came back. False when
 * nothing does.
 */
export async function sendReply(item: CommsItem, text: string): Promise<boolean> {
  const { connectorId, recipient, subject, outgoing } = item.linkedReply!;
  const payload = { commsId: item.id, recipient, subject, body: text };
  const replyId = newTryId();
  const again = outgoing?.state === 'back' && !isTakenBack(outgoing.id) ? outgoing : null;
  const more = {
    ...((again ? again.byAgent : isReplyByAgent(item)) && { byAgent: true }),
    ...(again && { replaces: again.id }),
  };
  const { at } = lockReply(item.id, undefined, { replyId });
  keepSentWords(item.id, { id: replyId, text, at, ...more });
  // What was typed beside one that came back stays there
  if (!again) writeReply(item, '');
  busy.add(item.id);
  let left = false;
  try {
    const signal = AbortSignal.timeout(LIMIT_MS);
    const { confirmationToken } = await connectorsApi.reviewReply(connectorId, payload, signal);
    left = true;
    await connectorsApi.confirmReply(connectorId, payload, confirmationToken, { replyId, ...more, signal });
  } catch (error) {
    busy.delete(item.id);
    const answer: ReplyUndone | null = left && mayHaveArrived(error) ? await drop(item, replyId) : { fate: 'undone' };
    const lock = readReplyLock(item.id);
    const wasUndo = undoing.has(replyId) || (lock?.replyId === replyId && lock.step === 'back');
    if (answer) settle(item, replyId, answer);
    if (answer?.fate === 'undone') {
      toast.error('Nothing was sent', { ...noteOf(replyId), description: errorWords(error), duration: LONG_MS });
      return false;
    }
    if (answer && wasUndo) {
      tooLate(item, replyId, answer.fate);
      return false;
    }
    pressed.add(replyId);
    if (!answer) noAnswer(replyId, `Your reply to ${recipientOf(item)} goes out once or not at all. The conversation will say which.`);
    lookSoon();
    return answer !== null;
  }
  busy.delete(item.id);
  if (isTakenBack(replyId)) {
    letGo(item, replyId);
    return false;
  }
  const lock = readReplyLock(item.id);
  if (lock?.replyId === replyId && lock.step === 'back') {
    void askAgain(item, replyId);
    return false;
  }
  pressed.add(replyId);
  lockReply(item.id, at, { replyId, step: 'taken' });
  toast(`Sending to ${recipientOf(item)}`, {
    ...noteOf(replyId),
    // A little longer than Undo works, so that the same toast says that it is out
    duration: REPLY_UNDO_MS + 1_000,
    action: { label: 'Undo', onAction: () => void takeBack(item, replyId) },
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
  writeReply(item, '');
  unlockReply(item.id);
  toast.success('Draft saved in Outlook', { description: 'Open Outlook and send it there.' });
  return true;
}

/** What the server says when it does not take a reply back any more. */
const TOO_LATE: Record<Exclude<ReplyFate, 'undone'>, string> = {
  going: 'It goes out already', sent: 'It went out already', unsure: 'Not sure it arrived',
};
const tooLate = (item: CommsItem, replyId: string, fate: keyof typeof TOO_LATE) =>
  toast.warning(TOO_LATE[fate], { ...noteOf(replyId), description: `Look in ${item.channel} before you write to ${recipientOf(item)} again.`, duration: LONG_MS });

/**
 * Takes a reply back. Its words come back into the box of its conversation, which opens. `didNotArrive`: the person
 * looked, and it is not there.
 */
export async function takeBack(item: CommsItem, replyId: string, didNotArrive = false): Promise<void> {
  if (isTakenBack(replyId)) return;
  const outgoing = newest(item).linkedReply?.outgoing;
  // The server forgets them, and a page that closes now never hears its answer
  if (outgoing?.id === replyId && outgoing.text && !readSentWords(item.id)) {
    keepSentWords(item.id, { id: replyId, text: outgoing.text, at: outgoing.at, ...(outgoing.byAgent && { byAgent: true }) });
  }
  asked.delete(replyId);
  undoing.set(replyId, didNotArrive);
  lockReply(item.id, undefined, { replyId, step: 'back' });
  // The request before has no answer yet. The next one takes it back
  if (busy.has(item.id)) return;
  const answer = await drop(item, replyId, didNotArrive);
  if (!answer) {
    noAnswer(replyId, 'It takes the reply back as soon as it answers, unless that is out by then. Keep this page open until then.');
    return lookSoon();
  }
  const hasWords = settle(item, replyId, answer);
  pressed.delete(replyId);
  if (answer.fate !== 'undone') return void tooLate(item, replyId, answer.fate);
  if (hasWords) {
    toast.dismiss(noteOf(replyId).id);
    focusReplyId = item.id;
    openConversation(item.id);
  } else {
    notSent(item, replyId, false);
  }
}

/** Lets go of a reply that came back or may have arrived, on a conversation that takes no answer any more. False when the server does not hear it. */
export async function forgetReply(item: CommsItem, replyId: string, didNotArrive = false): Promise<boolean> {
  const answer = await drop(item, replyId, didNotArrive);
  if (answer) markTakenBack(replyId);
  else toast.error('Nothing changed', { description: `${BRAND.name} did not answer. Try again in a moment.` });
  return answer !== null;
}

/**
 * Asks again what became of a reply, because no answer came, or its page was closed. That takes back one that waits:
 * the person pressed Undo, or was told that nobody knows whether it goes out.
 */
async function askAgain(item: CommsItem, replyId: string): Promise<void> {
  if (isTakenBack(replyId)) return letGo(item, replyId);
  const lock = readReplyLock(item.id);
  const wasUndo = undoing.has(replyId) || (lock?.replyId === replyId && lock.step === 'back');
  const isMine = undoing.has(replyId) || readSentWords(item.id)?.id === replyId;
  if (isMine && (!lock || lock.replyId === replyId)) {
    lockReply(item.id, undefined, { replyId, ...(wasUndo && { step: 'back' }) });
  }
  const answer = await drop(item, replyId, undoing.get(replyId));
  if (!answer) return lookSoon();
  const now = readReplyLock(item.id);
  const isUndo = wasUndo || undoing.has(replyId) || (now?.replyId === replyId && now.step === 'back');
  const mine = isMine || undoing.has(replyId);
  const seen = asked.get(replyId);
  const leftMs = seen && Date.now() - seen.first >= HURRY_MS ? SELDOM_MS + LEFT_MS : LEFT_MS;
  // The window that pressed hears the same, and has the words
  if (!mine && (now?.replyId !== replyId || (isUndo && ageOf(now.at) < leftMs))) return;
  const hasWords = settle(item, replyId, answer);
  if (answer.fate !== 'undone') {
    if (isUndo) {
      pressed.delete(replyId);
      tooLate(item, replyId, answer.fate);
    }
    return;
  }
  pressed.delete(replyId);
  notSent(item, replyId, hasWords);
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

/** Looks at the server's state for a reply that it confirmed, without ever taking it back by itself. */
async function checkTaken(item: CommsItem, replyId: string): Promise<void> {
  if (isTakenBack(replyId)) return letGo(item, replyId);
  busy.add(item.id);
  let snapshot: DashboardSnapshot;
  try {
    snapshot = await api.getSnapshot(AbortSignal.timeout(TRY_MS));
  } catch {
    return lookSoon();
  } finally {
    busy.delete(item.id);
  }
  const lock = readReplyLock(item.id);
  // The person pressed Undo while we were looking
  if (undoing.has(replyId) || (lock?.replyId === replyId && lock.step === 'back')) {
    return void askAgain(item, replyId);
  }
  if (isTakenBack(replyId)) return letGo(item, replyId);
  const fresh = snapshot.comms.find(({ id }) => id === item.id);
  const outgoing = fresh?.linkedReply?.outgoing;
  if (outgoing?.id === replyId) {
    updateSnapshot?.(snapshot);
    if (isOnItsWay(outgoing)) return;
    letGo(item, replyId);
    say(fresh!, outgoing);
    return;
  }
  if (!fresh) return letGo(item, replyId);
  updateSnapshot?.(snapshot);
  const hasWords = settle(fresh, replyId, { fate: 'undone' });
  pressed.delete(replyId);
  notSent(fresh, replyId, hasWords);
}

/** The newest state. */
let latest: readonly CommsItem[] = [];
const newest = (item: CommsItem) => latest.find(({ id }) => id === item.id) ?? item;
let updateSnapshot: ((snapshot: DashboardSnapshot) => void) | null = null;
let isFollowing = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let stopLocks: (() => void) | null = null;

function lookSoon(): void {
  clearTimeout(timer);
  if (isFollowing) timer = setTimeout(look, AGAIN_MS);
}

const canAsk = (replyId: string, now: number): boolean => {
  const seen = asked.get(replyId);
  return !seen || now - seen.first < HURRY_MS || now - seen.last >= SELDOM_MS;
};

/** Whether a reply is still open here that the page does not show by itself. Asks the server for it when it is time. */
function isOpen(item: CommsItem): boolean {
  if (busy.has(item.id)) return true;
  const { outgoing } = item.linkedReply!;
  const [lock, own] = [readReplyLock(item.id), readSentWords(item.id)];
  // Two when another window went on with the conversation
  const open = [...new Set([own?.id, lock?.replyId])].flatMap((id) => {
    if (id === undefined) return [];
    if (isTakenBack(id)) {
      letGo(item, id);
      return [];
    }
    const held = lock?.replyId === id ? lock : null;
    if (held?.step === 'back') return [{ id, isDue: true, checkOnly: false }];
    if (outgoing?.id === id) {
      letGo(item, id);
      return [];
    }
    const age = ageOf(held?.at ?? own!.at);
    const checkOnly = held === null || held.step === 'taken';
    // A confirmed reply only reads the server's state; an unanswered press asks with Undo so it goes out once or not at all
    return [{ id, isDue: own?.id !== id ? age > OLD_MS : !checkOnly || age > OUT_MS, checkOnly }];
  });
  const now = Date.now();
  const due = open.find(({ id, isDue }) => isDue && canAsk(id, now));
  if (due) {
    const seen = asked.get(due.id);
    asked.set(due.id, { first: seen?.first ?? now, last: now });
    void (due.checkOnly ? checkTaken : askAgain)(item, due.id);
  }
  return open.length > 0;
}

function look(): void {
  clearTimeout(timer);
  let isAnyOpen = false;
  for (const item of latest) {
    if (!item.linkedReply) continue;
    if (isOpen(item)) isAnyOpen = true;
    const { outgoing } = item.linkedReply;
    if (outgoing && !isTakenBack(outgoing.id)) say(item, outgoing);
  }
  if (isAnyOpen) lookSoon();
}

/**
 * Goes through a new state: settles what this browser was not sure of, and says what became of the replies. While
 * something is open it looks again by itself, until the function it returns is called.
 */
export function followReplies(comms: readonly CommsItem[], onSnapshot?: (snapshot: DashboardSnapshot) => void): () => void {
  stopLocks?.();
  latest = comms;
  updateSnapshot = onSnapshot ?? null;
  asked.clear();
  isFollowing = true;
  look();
  // A press, or another window that is not sure of a reply
  const unsubscribe = subscribeReplyLocks(lookSoon);
  stopLocks = unsubscribe;
  return () => {
    if (stopLocks !== unsubscribe) return;
    stopLocks = null;
    isFollowing = false;
    latest = [];
    updateSnapshot = null;
    asked.clear();
    focusReplyId = null;
    clearTimeout(timer);
    unsubscribe();
  };
}
