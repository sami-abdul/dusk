import crypto from 'node:crypto';
import type { DraftLaterActivity } from '@dusk/shared';
import { MAX_DRAFT_WORDS, READ_DRAFT_PREFIX } from '@dusk/shared/drafts';
import { asCut, beforeCut, isCut } from '@dusk/shared/long-text';
import { namedReply } from '@dusk/shared/reply-context';
import { normalizeCommsChannel } from '../db.js';
import { readableText, withoutLongBlanks, withoutLongRuns } from '../long-texts.js';
import type { CommsItem } from '../types.js';
import { maskCount, sameStart, sameWords } from './masked-words.js';
import {
  extractDraftBlocks, parseClosingBlock,
  type DispatchedReplyRecord, type DraftBlock, type EvaluatedThreadAsk, type ThreadAskEvalResult, type ThreadEvalMessage, type ThreadReadingRules,
} from './t3.js';

/**
 * The drafts that agents write for people in T3's threads. The history reader and T3's own connection
 * both bring threads, and both read their drafts here: what a draft is called, how long it waits, what
 * its card knows of it and what came after it. So a draft is the same one whichever way it came.
 */

/** A draft this inbox has already, as its row in Comms keeps it. */
export type StoredDraft = Pick<CommsItem, 'id' | 'sourceMessageId' | 'contact' | 'channel' | 'fullText' | 'state'>;

/** What the inbox calls a draft, and the most that was ever read of its words. A closed one was sent, put away or replaced. */
export interface NamedDraft {
  id: string;
  words: string;
  isClosed: boolean;
}

/** Names the drafts in a message, in their order. */
export type NameDrafts = (messageId: string | null | undefined, drafts: readonly DraftBlock[]) => NamedDraft[];

/** How every draft begins. */
export const DRAFT_START = '**Draft for';
/** So much of a message is read for its drafts, from the first of them on. No agent writes more in one go. */
export const MAX_DRAFT_TEXT = 1_000_000;

/**
 * The drafts in all the words of a message. Somebody copies them, so none is shortened without a sign of it: one
 * that goes on past a bound, or past a word that the rules read only in part, ends there. `raw` stays whole, since it
 * names the draft.
 */
export function draftsIn(text: string): DraftBlock[] {
  const from = text.indexOf(DRAFT_START);
  if (from < 0) return [];
  const rest = text.slice(from, from + MAX_DRAFT_TEXT);
  return extractDraftBlocks(withoutLongBlanks(rest.length < text.length - from ? asCut(rest) : rest)).slice(-MAX_AT_ONCE).map((draft) => {
    const read = withoutLongRuns(draft.body.slice(0, MAX_DRAFT_WORDS));
    let end = 0;
    while (end < read.length && read[end] === draft.body[end]) end++;
    return end === draft.body.length ? draft : { ...draft, body: asCut(draft.body.slice(0, end)) };
  });
}

/** A message as the rules read it. When that is not all of it, its drafts come along, read from all its words. */
export function collected(text: string): { text: string; drafts?: readonly DraftBlock[] } {
  const read = readableText(text);
  return read === text ? { text } : { text: read, drafts: draftsIn(text) };
}

type Addressed = { contact: string; channel: string };

/** Who a draft is for: the person and the channel, however they are written. */
const whom = ({ contact, channel }: Addressed) =>
  `${contact.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')}\n${normalizeCommsChannel(channel).toLowerCase()}`;

/** Whether two drafts are for the same person on the same channel. */
const forSame = (a: Addressed, b: Addressed) => whom(a) === whom(b);

/**
 * The ID of a draft in the inbox: the same words for the same person in the same message are the same draft.
 * It is made of the raw words, so that a draft an older version stored keeps its ID.
 */
function draftIdFor(threadId: string, messageId: string | null | undefined, { contact, channel, raw }: DraftBlock): string {
  const key = `${threadId}|draft|${contact.trim().toLowerCase()}|${normalizeCommsChannel(channel).toLowerCase()}|${messageId ?? ''}|${raw}`;
  return 'draft_' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 20);
}

/** Of one message, person and channel, so many stored drafts are held against the words of one. Nobody gets more in one message. */
const MAX_COPIES = 50;

/** Whether a draft has these words. `raw` is what an older version stored. */
const saysThis = ({ body, raw }: DraftBlock, words: string): boolean => sameWords(words, body) || sameWords(words, raw);
/** The same where one of the two was cut, as far as both go. */
const beginsLike = ({ body }: DraftBlock, words: string): boolean => sameStart(words, body);
export const hasWords = (draft: DraftBlock, words: string): boolean => saysThis(draft, words) || beginsLike(draft, words);

/** Of two copies of a draft the one that shows more: a whole one before one that was cut, and then the one with less of it masked. */
function fuller(a: string, b: string): string {
  if (isCut(a) !== isCut(b)) return isCut(a) ? b : a;
  if (isCut(a) && a.length !== b.length) return a.length > b.length ? a : b;
  return maskCount(a) < maskCount(b) ? a : b;
}

/**
 * Names the drafts of one thread. A draft this inbox has already keeps its name when the words now come
 * with a part masked or cut off, or without what was missing before, and its words are those that show more
 * of it. `stored` gives the thread's drafts, and is asked once, only when the thread has a draft at all.
 */
export function draftNames(threadId: string, stored: (threadId: string) => readonly StoredDraft[] = () => []): NameDrafts {
  let byId: Map<string, StoredDraft> | null = null;
  const copies = new Map<string, StoredDraft[]>();
  const place = (messageId: string | null | undefined, one: Addressed) => `${messageId}\n${whom(one)}`;
  return (messageId, drafts) => {
    if (!byId && drafts.length) {
      byId = new Map();
      for (const row of stored(threadId)) {
        byId.set(row.id, row);
        const here = place(row.sourceMessageId, row);
        const others = copies.get(here);
        if (!others) copies.set(here, [row]);
        else if (others.length < MAX_COPIES) others.push(row);
      }
    }
    const named = drafts.map((draft) => {
      const id = draftIdFor(threadId, messageId, draft);
      return { id, draft, row: byId?.get(id) };
    });
    // A row is one draft of the message and no other. Those that only begin alike come last: several can.
    const taken = new Set(named.map(({ row }) => row));
    for (const isSame of [saysThis, beginsLike]) {
      for (const one of named) {
        one.row ??= copies.get(place(messageId, one.draft))?.find((row) => !taken.has(row) && isSame(one.draft, row.fullText));
        taken.add(one.row);
      }
    }
    return named.map(({ id, draft, row }) => (row
      ? { id: row.id, words: fuller(row.fullText, draft.body), isClosed: row.state !== 'pending_review' }
      : { id, words: draft.body, isClosed: false }));
  };
}

/** What a card notes of the drafts in its message: the first one, and the IDs of all when there are more. Comms finds the card of a draft by it. */
export function draftFacts(messageId: string | null, drafts: readonly DraftBlock[], name: NameDrafts) {
  const [draft] = drafts;
  if (!draft) return {};
  const names = name(messageId, drafts);
  const all = new Set(names.map(({ id }) => id));
  return { draftId: names[0].id, draftBody: names[0].words, draftContact: draft.contact, draftChannel: normalizeCommsChannel(draft.channel),
    ...(all.size > 1 ? { draftIds: [...all] } : {}) };
}

/** What an agent says when newer drafts are to be used in place of older ones. */
const INSTEAD =
  /\b(?:discard|replace|supersede|ignore)\b[^.\n]{0,40}\b(?:old|previous|earlier|prior)\b[^.\n]{0,20}\bdrafts?\b|\buse\s+(?:this\s+(?:one|draft)|these(?:\s+(?:two|ones|drafts))?)\s+instead\b/i;

/** The drafts of a message, as older ones are held against them: who they are for, and whether it says to use them instead. */
export interface NewerDrafts {
  whom: ReadonlySet<string>;
  instead: boolean;
}
export const newerDrafts = (text: string, drafts: readonly DraftBlock[]): NewerDrafts =>
  ({ whom: new Set(drafts.map(whom)), instead: drafts.length > 0 && INSTEAD.test(text) });

/**
 * Whether a message takes an older draft back: it has one for the same person on the same channel, and
 * says to use that instead, or the agent had a note about the older one, such as a change it was asked for.
 */
export const takesBack = (newer: NewerDrafts, older: Addressed & { id: string }, noted: ReadonlySet<string>) =>
  (newer.instead || noted.has(older.id)) && newer.whom.has(whom(older));

/** Whether a word can be a name. Its capital tells: "Will" and "Ek" of "Will van Ek", and any word in a script without capitals. */
const isName = (word: string) => word !== 'The' && (word !== word.toLowerCase() || word === word.toUpperCase());

/**
 * Whether a question is about one of these drafts: it speaks of a draft or of sending, or it names the person
 * or the channel. An agent can ask for something else in the same message, and a newer draft is no answer to that.
 */
export function asksAbout(drafts: readonly Addressed[]): (ask: string) => boolean {
  const words = (text: string): string[] => text.normalize('NFKC').match(/\p{L}[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const people = new Set(drafts.flatMap(({ contact }) => words(contact).filter(isName)));
  const channels = new Set(drafts.flatMap(({ channel }) =>
    words(normalizeCommsChannel(channel)).filter((word) => isName(word) || word.length > 3).map((word) => word.toLowerCase())));
  return (ask) => /\bdrafts?\b|\bsend(?:ing)?\b(?!\s+(?:me|us)\b)/i.test(ask) ||
    words(ask).some((word) => people.has(word) || channels.has(word.toLowerCase()));
}

/** The drafts with a note that lies before the messages which were read. `matchDispatchedReplies` says where a note is. */
export const notedBefore = (notes: ReadonlyMap<number, Pick<DispatchedReplyRecord, 'draftId'>>) =>
  new Set([...notes].flatMap(([place, { draftId }]) => (place < 0 && draftId ? [draftId] : [])));

/** Stands for what a message asks at its end, or undefined when it asks nothing. */
function askKeyOf(text: string, createdAt: string): string | undefined {
  const asks = parseClosingBlock(text, createdAt)?.items.map((item) => item.ask).join('\n').trim().toLowerCase().replace(/\s+/g, ' ');
  return asks ? crypto.createHash('sha1').update(asks).digest('hex').slice(0, 16) : undefined;
}

/** Where a thread is, for the rows of its drafts. */
export interface DraftThread {
  threadId: string;
  threadLink: string;
  workspace: string;
}

/** So many drafts of a thread are filed at once at most, its newest. Those that wait already stay, however many they are. */
export const MAX_AT_ONCE = 500;

/** A message as every way of reading brings it. */
export type DraftMessage = ThreadEvalMessage & {
  is_streaming?: number | boolean;
  msg_updated_at?: string | null;
  /** How long it is from its first draft on, when `text` is only a part of it. Without `drafts` the rest could not be read. */
  drafts_length?: number | null;
};

/** Tells a message from the others of its thread. The reader can mask its ID like those of others, and then its time does. */
export const messageKey = (id: string | null | undefined, createdAt: string): string | null =>
  (id?.includes('[masked:') ? createdAt : id ?? null);

/** What this inbox has of a thread already. */
export interface StoredOfThread {
  /** The drafts that wait. They are asked for only once a message that was read has a draft. */
  waiting: () => readonly CommsItem[];
  /** Whether the message of such a draft, which was not read, is known to be no part of the thread any more. */
  isGone: (draft: CommsItem) => boolean;
  /** Whether a card still waits for the answer to what a message asks. */
  isAsked: (messageId: string) => boolean;
}

/**
 * The drafts of a thread that still wait, as rows for Comms. `messages` are the thread's, oldest first,
 * `notes` which of them this inbox sent, and `said` is what the evaluator found in them. The draft of an
 * open question waits as long as the question does.
 */
export function waitingDrafts(
  thread: DraftThread,
  messages: readonly DraftMessage[],
  notes: ReadonlyMap<number, Pick<DispatchedReplyRecord, 'draftId'>>,
  said: Pick<ThreadAskEvalResult, 'lastHumanIdx' | 'latestDoneAt' | 'finishedDraftIds'> & { unresolvedAsks: readonly Pick<EvaluatedThreadAsk, 'msgIdx' | 'read'>[] },
  { nameDrafts: name = draftNames(thread.threadId), doneRuleFrom = Infinity }: Pick<ThreadReadingRules, 'nameDrafts' | 'doneRuleFrom'>,
  stored: StoredOfThread
): CommsItem[] {
  const { lastHumanIdx } = said;
  const latestDoneMs = said.latestDoneAt ? Date.parse(said.latestDoneAt) : NaN;
  const lastHumanMs = Date.parse(messages[lastHumanIdx]?.created_at ?? '');
  const latest = new Map<string, CommsItem>();
  /** The older ones that this inbox has already. They wait on. */
  const beyond = new Map<string, CommsItem>();
  const drop = (id: string) => { latest.delete(id); beyond.delete(id); };
  let waiting: ReadonlyMap<string, CommsItem> = new Map();
  /**
   * The newest drafts for a person on a channel about one question, so that drafts which ask for different
   * things stay side by side, and a newer version that asks the same takes the place of the older ones. All
   * of one message stay: an agent can write two to choose from. One that asks nothing is kept by its own name.
   */
  const places = new Map<string, { from: string | null; ids: Set<string> }>();
  const put = (item: CommsItem) => {
    const from = messageKey(item.sourceMessageId, item.createdAt);
    const place = `${item.contact.trim().toLowerCase()}::${item.channel.toLowerCase()}::${item.askKey ? `ask:${item.askKey}` : `id:${item.id}`}`;
    const here = places.get(place);
    if (here && from !== null && here.from === from) here.ids.add(item.id);
    else {
      for (const id of here?.ids ?? []) drop(id);
      places.set(place, { from, ids: new Set([item.id]) });
    }
    // The one that was put last stands last, so the first is the oldest.
    drop(item.id);
    latest.set(item.id, item);
    if (latest.size <= MAX_AT_ONCE) return;
    const [id, oldest] = latest.entries().next().value!;
    latest.delete(id);
    if (waiting.has(id)) beyond.set(id, oldest);
  };
  /**
   * Those whose message was not read, newest first, until they have a place. The thread can go on far past it, the
   * agent can write on in it, or the reader left it out. None of that says that the draft waits no more.
   */
  let unread: CommsItem[] | null = null;
  const putUnread = (before = Infinity) => {
    while (unread?.length && Date.parse(unread.at(-1)!.createdAt) < before) put(unread.pop()!);
  };
  /** The drafts the agent got a note about so far, such as a change it was asked for. */
  const noted = notedBefore(notes);
  for (const [i, msg] of messages.entries()) {
    const about = notes.get(i)?.draftId;
    if (about) noted.add(about);
    // Drafts come from finished messages only: half a draft would keep its first half for good.
    if (msg.role !== 'assistant' || !msg.text || msg.is_streaming) continue;
    const at = Date.parse(msg.created_at);
    // The operator's message answers what was there to read, not what the agent was still writing.
    const isOver = latestDoneMs > at || (i < lastHumanIdx && !(Date.parse(msg.msg_updated_at ?? '') > lastHumanMs));
    if (isOver && !(at >= doneRuleFrom && said.unresolvedAsks.some((ask) => ask.msgIdx === i && !ask.read?.closed))) continue;
    const drafts = msg.drafts ?? extractDraftBlocks(msg.text);
    const isInPart = Boolean(msg.drafts_length && !msg.drafts);
    if (!drafts.length && !isInPart) continue;

    if (!unread) {
      waiting = new Map(stored.waiting().map((draft) => [draft.id, draft]));
      const read = new Set(messages.map((m) => (m.is_streaming ? null : messageKey(m.message_id, m.created_at))));
      unread = [...waiting.values()].filter((draft) => {
        const madeAt = Date.parse(draft.createdAt);
        return !read.has(draft.sourceMessageId!) && !read.has(draft.createdAt) && !stored.isGone(draft) &&
          (!(latestDoneMs > madeAt || lastHumanMs > madeAt) || (madeAt >= doneRuleFrom && stored.isAsked(draft.sourceMessageId!)));
      }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    putUnread(at);
    const newer = newerDrafts(msg.text, drafts);
    for (const [id, older] of [...beyond, ...latest]) if (takesBack(newer, older, noted)) drop(id);
    const askKey = askKeyOf(msg.text, msg.created_at);
    const names = name(msg.message_id, drafts);
    for (const [n, dr] of drafts.entries()) {
      const { id, words } = names[n];
      put({
        id,
        workspace: thread.workspace,
        channel: normalizeCommsChannel(dr.channel),
        direction: 'outbound_draft',
        state: 'pending_review',
        sourceMessageId: msg.message_id,
        ...(askKey ? { askKey } : {}),
        contact: dr.contact,
        subject: `Draft reply for ${dr.contact}`,
        preview: (beforeCut(words) ?? words).slice(0, 220),
        fullText: words,
        sourceFile: null,
        threadId: thread.threadId,
        threadLink: thread.threadLink,
        createdAt: msg.created_at,
        updatedAt: msg.created_at,
      });
    }
    if (!isInPart) continue;
    // What was found in it before stands in the part that could not be read now.
    for (const draft of waiting.values()) if (draft.sourceMessageId === msg.message_id && !latest.has(draft.id)) put(draft);
  }
  putUnread();
  // A finished draft leaves only now, so that no older version of it counts as the newest.
  return [...beyond.values(), ...latest.values()].filter((draft) => !said.finishedDraftIds.has(draft.id));
}

/** A draft that is about to be confirmed or changed. */
export interface CheckedDraft {
  id?: string | null;
  threadId: string;
  /** Null for a draft stored before the inbox kept its source. */
  sourceMessageId: string | null;
  contact: string;
  channel: string;
  fullText: string | null;
}

export type DraftCheck =
  | { verdict: 'send' }
  | { verdict: 'refuse' }
  | { verdict: 'unreadable' }
  | { verdict: 'ask'; later: DraftLaterActivity };

/** A message that is there: all of its words, or a part of them and all of its drafts. */
interface MessageWords {
  text: string;
  drafts?: readonly DraftBlock[];
}
const draftsOf = ({ text, drafts }: MessageWords): readonly DraftBlock[] => drafts ?? draftsIn(text);

const withoutQuotes = (text: string): string =>
  text
    .replace(/[\u00ad\u200b\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !/^\s*(?:`{3,}|~{3,})\w*\s*$/.test(line))
    .map((line) => line.replace(/^\s*(?:>\s*)+/, ''))
    .join('\n')
    .trim()
    .replace(/\s+/g, ' ');

/** Whether a message's text (including Markdown quote blocks) still holds these words verbatim. */
const holdsPlainText = (messageText: string, draftText: string): boolean => {
  const needle = withoutQuotes(draftText);
  return needle.length > 0 && withoutQuotes(messageText).includes(needle);
};

/** Whether a message holds this draft. */
export const holdsDraft = (message: MessageWords, draft: Omit<CheckedDraft, 'threadId' | 'sourceMessageId'>): boolean =>
  draftsOf(message).some((d) => forSame(d, draft) && hasWords(d, String(draft.fullText ?? ''))) ||
  (Boolean(draft.id?.startsWith(READ_DRAFT_PREFIX)) && holdsPlainText(message.text, String(draft.fullText ?? '')));

/**
 * Candidate rows read per kind, newest first. One more is read to tell a full list from a short one:
 * when the list is full and none of it matches, an older row might, so the check asks.
 */
export const LATER_CANDIDATES = 100;
const EXCERPT_CHARS = 160;

function excerptOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  // One character can take two places, and nothing past the excerpt is looked at.
  const chars = Array.from(flat.slice(0, 4 * EXCERPT_CHARS));
  return chars.length <= EXCERPT_CHARS ? flat : `${chars.slice(0, EXCERPT_CHARS - 1).join('')}\u2026`;
}

/** A message that came after a draft, and may matter to it. `row` orders the messages of one moment. */
export interface LaterMessage extends MessageWords {
  kind: 'user' | 'draft' | 'done';
  id: string;
  at: string | null;
  row: number;
}

/**
 * What to do with a draft, by its own message and what came after it. It refuses only on facts: the
 * message is not part of the thread any more, or no longer holds this draft. It asks when something came
 * later that might matter: a message from the user that this server did not write, a newer draft for the
 * same person and channel, or a DONE from the agent. It names the newest such message. Otherwise it sends.
 * `source` has no words when its message could not be read. `later` has each kind newest first.
 */
export function judgeDraft(draft: CheckedDraft, source: { words: MessageWords | null; live: boolean }, later: readonly LaterMessage[]): DraftCheck {
  if (!source.live) return { verdict: 'refuse' };
  // The source must still hold this draft: T3 can edit a message in place.
  if (source.words && !holdsDraft(source.words, draft)) return { verdict: 'refuse' };
  const forThem = (d: { contact: string; channel: string }) => forSame(d, draft);

  const found: (DraftLaterActivity & { row: number })[] = [];
  const pick = (kind: LaterMessage['kind']) => later.filter((r) => r.kind === kind);
  const user = pick('user')[0];
  if (user) found.push({ reason: 'user', messageId: user.id, excerpt: excerptOf(namedReply(user.text)?.words || user.text), at: user.at, row: user.row });
  // The rows only mention a draft; the contact and channel are matched here, the way the collector reads
  // them, since SQLite's lower() and a plain search miss names outside ASCII.
  const draftRows = pick('draft');
  const firstLine = (body: string) => excerptOf(body.split('\n').find((l) => l.trim()) ?? '');
  const newerDraft = draftRows.slice(0, LATER_CANDIDATES).find((r) => draftsOf(r).some(forThem));
  if (newerDraft) {
    const newer = draftsOf(newerDraft).find(forThem)!;
    found.push({
      reason: 'draft', messageId: newerDraft.id, excerpt: firstLine(newer.body),
      at: newerDraft.at, row: newerDraft.row, contact: newer.contact, channel: normalizeCommsChannel(newer.channel),
    });
  } else if (draftRows.length > LATER_CANDIDATES) {
    // More later drafts than one read holds, none of them for this person and channel: an older one
    // might be. Ask about the newest rather than send.
    const r = draftRows[0];
    const [shown] = draftsOf(r);
    found.push({
      reason: 'draft', messageId: r.id, excerpt: shown ? firstLine(shown.body) : null, at: r.at, row: r.row,
      ...(shown ? { contact: shown.contact, channel: normalizeCommsChannel(shown.channel) } : {}),
    });
  }
  const doneRows = pick('done');
  const done = doneRows.slice(0, LATER_CANDIDATES).find((r) =>
    parseClosingBlock(readableText(r.text), r.at ?? undefined)?.state === 'DONE');
  // As above: a full list with no DONE in it asks about its newest row.
  const doneRow = done ?? (doneRows.length > LATER_CANDIDATES ? doneRows[0] : undefined);
  if (doneRow) found.push({ reason: 'done', messageId: doneRow.id, excerpt: null, at: doneRow.at, row: doneRow.row });
  if (found.length === 0) return { verdict: 'send' };
  const newest = found.reduce((a, b) =>
    String(b.at ?? '') > String(a.at ?? '') || (String(b.at ?? '') === String(a.at ?? '') && b.row > a.row) ? b : a);
  const laterActivity: DraftLaterActivity = { ...newest };
  delete (laterActivity as Partial<typeof newest>).row;
  return { verdict: 'ask', later: laterActivity };
}
