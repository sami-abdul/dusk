import { BRAND } from '@dusk/shared/brand';
import { clipLine, commsDisplayName, draftWords, isRelayAddress, isSlackChannel } from '@dusk/shared/comms-people';
import { plainWords } from '@dusk/shared/markdown';
import {
  askingParts, openQuestions, speaksAbout, teamBesides, teamOrMachine, withoutLinkMarks, withoutSmallTalk,
} from '../collectors/comms.js';
import type { Store, StoredTurnReading } from '../db.js';
import { cutText } from '../long-texts.js';
import type {
  CommsAbout, CommsCall, CommsFact, CommsItem, CommsMessage, CommsOpenPoint, CommsPerson, CommsSummary, RuntimeConfig,
} from '../types.js';
import type { LinkedWork } from './linked-work.js';
import { namesOf } from './own-messages.js';
import { withoutSlackMarks, type CommsPeople, type PersonDetails, type StoredRow } from './people.js';
import type { CommsSummaries, KeptSummary } from './summaries.js';

/** Of someone with a long history, what is open and the newest conversations are read. */
const READ_OPEN = 50;
const READ_RECENT = 20;
const POINT_CHARS = 200;
const QUOTE_CHARS = 120;
const LINE_CHARS = 160;
const LISTED_ADDRESSES = 3;
const LISTED_WRITERS = 6;
/** Messages this close together say one thing: "The login is broken", "Can you look at it?". */
const ONE_THING_MS = 10 * 60_000;

/** Names one message among all of a person's. */
export const messageKey = (itemId: string, messageId: string) => `${itemId}/${messageId}`;

export type Side = 'waitingOnYou' | 'waitingOnThem';
type Said = { message: CommsMessage; asks: string[] };
/** An open point that Dusk found itself. */
export interface FoundPoint extends CommsOpenPoint {
  /** Its name stands apart, so the status line can quote the point. */
  sender: string | null;
  /** The text before it was cut. */
  whole: string;
  /** Whether it holds a question or a request, and not only something they said. */
  asks: boolean;
  /** The messages it was read from. */
  sources: string[];
}

const ms = (at: string | null | undefined) => Date.parse(at ?? '') || 0;
const oldestFirst = (a: { at: string | null }, b: { at: string | null }) => ms(a.at) - ms(b.at);
const newestOf = (rows: readonly StoredRow[], side: 'theirsAt' | 'yoursAt') =>
  rows.reduce<StoredRow | null>((best, row) => (row[side] && ms(row[side]) > ms(best?.[side]) ? row : best), null);

/** Joins short messages into one line that reads as sentences. */
const inOneLine = (texts: string[]) =>
  texts.map((text, index) => (index < texts.length - 1 && !/[\p{P}\p{Extended_Pictographic}]$/u.test(text.trim()) ? `${text.trim()}.` : text.trim())).join(' ');

/** Cuts a text to one line of `max` characters that still holds the question, when there is one. */
export function clipAsk(text: string, max: number): string {
  const whole = clipLine(text, Infinity);
  if (Array.from(whole).length <= max) return whole;
  const asks = clipLine(askingParts(whole).join(' '), Infinity) || whole;
  const chars = Array.from(asks);
  const end = Array.from(withoutLinkMarks(asks)).findIndex((char) => '?？؟'.includes(char)) + 1;
  if (end <= max) return clipLine(asks, max);
  // One long sentence says at its end what they want to know.
  const tail = chars.slice(end - max + 1, end).join('');
  return `…${tail.slice(tail.indexOf(' ') + 1)}`;
}

const plain = (text: string) => plainWords(cutText(text, 2_000));

/** Cuts a text to one line of `max` characters, without its marks, keeping the question when there is one. */
function shownAsk(text: string, max: number): string {
  const part = text.length > 2_000 ? askingParts(text).join(' ') || text : text;
  return clipAsk(plain(part), max);
}

/** What one conversation leaves open, one point for each thing. */
function toPoints(itemId: string, said: Said[], senderOf: (message: CommsMessage) => string | null): FoundPoint[] {
  const points: FoundPoint[] = [];
  const add = (from: CommsMessage, text: string, { part = 0, all = [from], asks = true } = {}) => points.push({
    id: [itemId, from.id, part].join('/'), text: shownAsk(text, POINT_CHARS), at: from.sentAt, itemId, messageId: from.id || null,
    sender: senderOf(from), whole: text, asks, sources: all.map(({ id }) => messageKey(itemId, id)),
  });
  let lead: CommsMessage[] = [];
  const close = (asks = false) => {
    if (lead.length > 0) {
      const whole = inOneLine(lead.map(({ text }) => text));
      // After a long story only the question fits.
      const asking = Array.from(whole).length > POINT_CHARS ? lead.find(({ text }) => askingParts(text).length > 0) : undefined;
      add(asking ?? lead[0], asking?.text ?? whole, { all: lead, asks });
    }
    lead = [];
  };
  const real = said.filter(({ message }) => withoutSmallTalk(message.text));
  for (const { message, asks: all } of real.length > 0 ? real : said.slice(-1)) {
    const asks = all.filter(withoutSmallTalk);
    const previous = lead.at(-1);
    if (previous && (previous.sender !== message.sender || Math.abs(ms(message.sentAt) - ms(previous.sentAt)) > ONE_THING_MS)) close();
    if (asks.length > 1 || (asks.length === 1 && asks[0] !== message.text && askingParts(message.text).some((part) => part !== asks[0]))) {
      // Two questions are two points, and one that was answered already is none.
      close();
      asks.forEach((ask, part) => add(message, ask, { part }));
      continue;
    }
    // "Can you look at it?" says little without the rest.
    lead.push({ ...message, text: withoutSmallTalk(message.text) || message.text });
    if (asks.length > 0) close(true);
  }
  close();
  return points;
}

const shown = ({ id, text, at, itemId, messageId, sender }: FoundPoint): CommsOpenPoint =>
  ({ id, text: sender ? `${sender}: ${text}` : text, at, itemId, messageId });

/**
 * The summary with its lists made whole. What a plan leaves out is still open, so every point that was
 * found comes after its own ones, but for those it has dealt with. It is still your turn, so your side
 * is never empty when something was found there.
 */
function withFound({ dealtWith, ...summary }: KeptSummary, found: Record<Side, FoundPoint[]>): CommsSummary {
  const both = (side: Side) => [...summary[side], ...found[side].filter(({ id }) => !dealtWith.includes(id)).map(shown)];
  const onYou = both('waitingOnYou');
  return { ...summary, waitingOnYou: onYou.length > 0 ? onYou : found.waitingOnYou.map(shown), waitingOnThem: both('waitingOnThem') };
}

const quoted = (text: string) => `“${clipAsk(text, QUOTE_CHARS)}”`;

/** `listed` is how much waits for the operator, and `only` their own words when it is one thing. */
function statusOf(
  person: CommsPerson, listed: number, only: FoundPoint | undefined, onThem: FoundPoint[], draft: CommsAbout['draft'],
  newest: CommsItem | undefined, wroteSince: boolean,
  waitingTurn?: { wants: string; sinceAt: string | null } | null,
  newestTurn?: StoredTurnReading | null
): CommsAbout['status'] {
  const isGroup = person.kind === 'group';
  if (person.next === 'you') {
    const drafted = draft ? ' A draft is ready.' : '';
    if (waitingTurn?.wants && listed <= 1) {
      return { line: waitingTurn.wants + drafted, since: waitingTurn.sinceAt ?? person.waitingSince, tone: 'attention' };
    }
    const answered = wroteSince ? 'You wrote since, but this is still open.' : 'You have not answered.';
    const where = isGroup ? ' in this chat' : '';
    const line = listed === 0 ? `They wrote. ${answered}`
      : only ? `${only.sender ?? 'They'} ${/[?？؟]/.test(withoutLinkMarks(only.text)) ? 'asked' : 'wrote'}: ${quoted(only.text)} ${answered}`
      : listed === 1 ? `One thing${where} waits for you.`
      : `${listed > 9 ? 'Many' : listed} things${where} wait for you.`;
    return { line: line + drafted, since: waitingTurn?.sinceAt ?? person.waitingSince, tone: 'attention' };
  }
  if (person.next === 'draft') {
    const what = draft?.state === DRAFT_SENT_BACK ? 'You asked for changes to the draft.' : `A draft for ${isGroup ? 'this chat' : 'them'} is ready to check.`;
    return { line: `${what} Nothing has been sent.`, since: draft?.madeAt ?? null, tone: 'attention' };
  }
  if (person.next === 'them') {
    // Only what the last message asked. An older question is in the list below, with its own time.
    const asked = onThem.filter((point) => point.at && ms(point.at) === ms(person.waitingSince)).at(-1);
    const nobody = isGroup ? 'Nobody has answered.' : 'They have not answered.';
    return { line: `${asked ? `You asked: ${quoted(asked.text)}` : 'You wrote last.'} ${nobody}`, since: person.waitingSince, tone: 'calm' };
  }
  return { line: restingLine(newest, newestTurn), since: null, tone: 'calm' };
}

/** The operator's newest standing reaction on somebody else's message in this conversation. */
function lastOwnReaction(item: CommsItem | undefined) {
  const messages = item?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].isOperator) continue;
    const reaction = messages[i].reactions?.findLast((r) => r.by === 'you');
    if (reaction) return reaction;
  }
  return null;
}

/** Why nobody has the next move. */
function restingLine(item: CommsItem | undefined, turn?: StoredTurnReading | null): string {
  if (!item) return 'Nobody waits for an answer.';
  if (item.linkedReply?.answer) return `You answered. ${BRAND.name} sees only messages here that mention you.`;
  if (item.state === 'archived') return 'This is closed. Nobody waits for an answer.';
  switch (item.waitReason) {
    case 'operator_reacted': {
      const reaction = lastOwnReaction(item);
      return reaction ? `You reacted with ${reaction.emoji}. Nobody waits for you.` : 'You reacted. Nobody waits for you.';
    }
    case 'acknowledged': return 'Their last message needs no answer.';
    case 'handled_by_team': return 'Your team answered. Nobody waits for you.';
    case 'for_someone_else': return 'The last message was for somebody else. Nobody waits for you.';
    case 'automated': return 'The last message came from a machine. It needs no answer.';
    case 'call': return 'You had a call. There are no messages.';
    case 'archive_backfill': return 'These are old messages. Nobody waits for an answer.';
    case 'bridge_stub': return `${BRAND.name} cannot show the last message, such as a photo or a voice note. Open the app to see it.`;
    case 'unparsed': return `${BRAND.name} cannot tell who wrote last.`;
    case 'resolved_by_reconciler': return turn && !turn.waits && turn.why ? turn.why : 'This was answered already. Nobody waits for you.';
    case 'dismissed': return 'You dismissed this. Nobody waits for you.';
    default: return 'Nobody waits for an answer.';
  }
}

const DRAFT_READY = 'Ready to check';
const DRAFT_SENT_BACK = 'You asked for changes';

export interface AboutDeps {
  store: Store;
  people: CommsPeople;
  summaries: CommsSummaries;
  linkedWork: LinkedWork;
  config: Pick<RuntimeConfig, 'operatorNames' | 'me'>;
  /** The groups the person hid. Nothing that stands in one of those is said. */
  hiddenGroups: () => ReadonlySet<string>;
}

/** The newest conversation. Without one, whatever there is. */
const talkWith = ({ conversations }: CommsPerson) =>
  conversations.find(({ kind, next }) => kind !== 'call' && next !== 'draft') ?? conversations[0];

/** What is open with someone on both sides, and the conversations it was read from. */
export function openWith({ person, own }: PersonDetails, { store, people, config }: Pick<AboutDeps, 'store' | 'people' | 'config'>) {
  const isGroup = person.kind === 'group';
  // Whoever is not the other side: in a group nobody, else the team, unless the person is one of them.
  const team = isGroup ? [] : teamBesides(people.teamOf(person.workspace), own.map(({ row }) => row.name));

  const chats = person.conversations.filter(({ kind }) => kind === 'chat');
  const drafts = person.conversations.filter(({ kind }) => kind === 'draft');
  const waiting = chats.filter(({ next }) => next === 'you').slice(0, READ_OPEN);
  const ids = [...waiting, ...chats.slice(0, READ_RECENT), ...drafts, talkWith(person)].map(({ itemId }) => itemId);
  const items = new Map<string, CommsItem>();
  for (const { item } of store.readCommsInOrder(new Set(ids))) items.set(item.id, withoutSlackMarks(item));

  const isSomeoneElse = teamOrMachine(team);
  const isTheirs = (message: CommsMessage) => !message.isOperator && message.external !== false && !isSomeoneElse(message.sender);
  // In a group, and for a teammate's question, a point says who wrote it.
  const senderOf = (message: CommsMessage) => (isGroup || !isTheirs(message) ? commsDisplayName(message.sender) || null : null);
  const openIn = new Map(own.map(({ row, open }) => [row.itemId, open]));
  const turnIn = new Map(own.map(({ row, turnReading }) => [row.itemId, turnReading]));
  const waitingOnYou = waiting.flatMap(({ itemId }) => {
    const turn = turnIn.get(itemId);
    const item = items.get(itemId);
    const sinceMsg = turn?.waits && turn.sinceId ? item?.messages?.find((m) => m.id === turn.sinceId) : undefined;
    if (turn?.waits && turn.wants) {
      const target = sinceMsg ?? openIn.get(itemId)?.[0]?.message;
      const point: FoundPoint = {
        id: `${itemId}/${target?.id ?? 'turn'}/0`,
        text: turn.wants,
        at: target?.sentAt ?? null,
        itemId,
        messageId: target?.id || null,
        sender: null,
        whole: turn.wants,
        asks: true,
        sources: target?.id ? [messageKey(itemId, target.id)] : [],
      };
      return [point];
    }
    return toPoints(itemId, openIn.get(itemId) ?? [], senderOf);
  }).sort(oldestFirst);
  const waitingOnThem = askedOfThem(person, own, items, isTheirs, [person.name, ...namesOf(config)], team);
  return { items, isTheirs, waitingOnYou, waitingOnThem };
}

/**
 * What Dusk knows about one person, from its own database. It asks no model: a summary that tidying
 * wrote before is shown while it is about their messages as they are. Takes a person's or a
 * conversation's ID. What it does not know is left out.
 */
export function aboutPerson(id: string, { store, people, summaries, linkedWork, config, hiddenGroups }: AboutDeps): CommsAbout | null {
  const hidden = hiddenGroups();
  const found = people.detailsOf(id, hidden);
  if (!found) return null;
  const { person, own } = found;
  const isGroup = person.kind === 'group';
  const { items, isTheirs, waitingOnYou: onYou, waitingOnThem: onThem } = openWith(found, { store, people, config });

  const pending = person.conversations.find(({ kind, next }) => kind === 'draft' && next === 'draft');
  const draftItem = pending && items.get(pending.itemId);
  const draft = draftItem ? {
    itemId: draftItem.id,
    state: wasSentBack(store, draftItem.id) ? DRAFT_SENT_BACK : DRAFT_READY,
    madeAt: draftItem.updatedAt,
    line: clipLine(plain(draftWords(draftItem.fullText || draftItem.preview)), LINE_CHARS),
  } : null;
  const calls = linkedWork.callsOf(found);
  const kept = summaries.about(found, calls, (itemId) => items.get(itemId));
  const summary = kept && withFound(kept, { waitingOnYou: onYou, waitingOnThem: onThem });

  // The page lists the points of the summary when there is one, so the status line speaks of those.
  const listed = summary?.waitingOnYou ?? onYou;
  const [first] = listed;
  // A plan's point is in its own words. Theirs are in the point that was found in the same message.
  const only = listed.length === 1
    ? onYou.find(({ id }) => id === first.id) ?? onYou.find(({ sources }) => sources.includes(messageKey(first.itemId, first.messageId ?? '')))
    : undefined;
  // Also on another channel, or with a draft confirmed as sent that the chat does not show yet.
  const askedAt = ms(only?.at);
  const wroteSince = askedAt > 0 && own.some(({ yoursAt }) => ms(yoursAt) > askedAt);

  const talked = talkWith(person);
  const newestRow = own.find(({ row }) => row.itemId === talked.itemId);
  const waitingTurns = person.conversations
    .filter(({ kind, next }) => kind === 'chat' && next === 'you')
    .map(({ itemId }) => {
      const entry = own.find(({ row }) => row.itemId === itemId);
      const turn = entry?.turnReading;
      if (!turn?.waits) return null;
      const sinceMsg = turn.sinceId ? items.get(itemId)?.messages?.find((m) => m.id === turn.sinceId) : undefined;
      return { wants: turn.wants, sinceAt: sinceMsg?.sentAt ?? null };
    })
    .filter((entry): entry is { wants: string; sinceAt: string | null } => entry !== null);
  const waitingTurn = waitingTurns.length === 1 ? waitingTurns[0] : null;

  return {
    personId: person.id,
    status: statusOf(person, listed.length, only, onThem, draft, items.get(talked.itemId), wroteSince, waitingTurn, newestRow?.turnReading),
    facts: factsOf(person, own, isGroup ? [...items.values()] : [], isTheirs),
    waitingOnYou: onYou.map(shown),
    waitingOnThem: onThem.map(shown),
    draft,
    calls: { next: null, last: lastCall(store, calls) },
    work: linkedWork.of(person.workspace, own, linkedWork.namesOf(isGroup ? [] : own, found.fullNames), hidden),
    summary,
  };
}

/** Whether the operator asked the agent to change this draft. A new version of it is another draft. */
function wasSentBack(store: Store, draftId: string): boolean {
  return store.db.prepare("SELECT 1 FROM audit_log WHERE action = 'draft_revision' AND target_id = ? LIMIT 1").get(draftId) !== undefined;
}

/** What the operator asked and they did not answer, over all channels. */
function askedOfThem(
  person: CommsPerson, own: readonly StoredRow[], items: ReadonlyMap<string, CommsItem>, isTheirs: (message: CommsMessage) => boolean,
  names: string[], team: string[]
): FoundPoint[] {
  // A linked account files one conversation per message, and what was sent from here is with the message it answers.
  type Placed = CommsMessage & { itemId: string };
  const threads = new Map<string, { messages: Placed[]; key: string | null; channelGroup: string; open: boolean }>();
  for (const { itemId, next, channelGroup, kind } of person.conversations) {
    const item = kind === 'chat' ? items.get(itemId) : undefined;
    if (!item) continue;
    const key = `${channelGroup}:${item.conversationKey ?? itemId}`;
    // Newest first, so the first one says whether the thread is over. "Thanks", a sticker and a word to somebody else answer nothing.
    // An answer in a Slack channel may not have reached Dusk.
    const open = !isSlackChannel(item) &&
      (next === 'you' || next === 'them' || ['acknowledged', 'bridge_stub', 'for_someone_else', 'dismissed', 'operator_reacted'].includes(item.waitReason ?? ''));
    const thread = threads.get(key) ?? { messages: [], key: item.conversationKey ?? null, channelGroup, open };
    threads.set(key, thread);
    const answer = item.linkedReply?.answer;
    thread.messages.push(...(item.messages ?? []).map((message) => ({ ...message, itemId })));
    if (answer) thread.messages.push({ id: '', sender: '', isOperator: true, sentAt: answer.at, text: answer.text, itemId });
  }
  const all = [...threads.values()];
  for (const { messages } of all) messages.sort((a, b) => ms(a.sentAt) - ms(b.sentAt));

  const isAnsweredIn = (theirs: CommsMessage[], ask: string, at: string | null) =>
    theirs.some((later) => ms(later.sentAt) > ms(at) && speaksAbout(ask, later.text));
  const points = all.filter(({ open }) => open).flatMap((thread) => {
    const asked = openQuestions({ conversationKey: thread.key, messages: thread.messages }, names, team)
      .flatMap(({ message, asks }) => toPoints((message as Placed).itemId, [{ message, asks }], () => null));
    // An answer on another channel closes the question too, when it is about the same thing.
    const elsewhere = asked.length === 0 ? [] : all.filter((other) => other !== thread).flatMap(({ messages }) => messages).filter(isTheirs);
    return asked.filter((point) => !isAnsweredIn(elsewhere, point.text, point.at));
  });

  // A draft confirmed as sent is a message too, until the channel is read again and shows it.
  for (const { itemId, next, channelGroup, kind } of person.conversations) {
    const item = kind === 'draft' && next === 'them' ? items.get(itemId) : undefined;
    if (!item) continue;
    const message = { id: '', sender: '', isOperator: true, sentAt: item.updatedAt, text: draftWords(item.fullText).trim() };
    const said = all.flatMap(({ messages }) => messages);
    const yours = said.filter(({ isOperator }) => isOperator).map(({ text }) => clipLine(text, Infinity));
    const since = all.filter((thread) => thread.channelGroup === channelGroup).flatMap(({ messages }) => messages).filter(({ sentAt }) => ms(sentAt) > ms(message.sentAt));
    const asks = openQuestions({ messages: [message, ...since] }, names, team).find(({ message: { sentAt } }) => sentAt === message.sentAt)?.asks ?? [];
    // It may have gone out, and been answered, before you confirmed it.
    const open = asks.filter((ask) => !yours.some((text) => text.includes(clipLine(ask, Infinity))) && !isAnsweredIn(said.filter(isTheirs), ask, item.createdAt));
    if (open.length > 0) points.push(...toPoints(itemId, [{ message, asks: open }], () => null));
  }
  return points.sort(oldestFirst);
}

function factsOf(
  person: CommsPerson, own: readonly StoredRow[], groupItems: readonly CommsItem[], isTheirs: (message: CommsMessage) => boolean
): CommsFact[] {
  const facts: CommsFact[] = [];
  const channels = [...new Set(person.conversations.filter(({ kind }) => kind === 'chat').map(({ channelGroup }) => channelGroup))];
  if (channels.length > 1) facts.push({ label: 'Channels', value: channels.join(', ') });

  const addresses = new Map<string, CommsFact>();
  for (const { row } of [...own].reverse()) {
    for (const address of row.addresses) {
      if (address.includes('@')) {
        // The sender chose the address, and a "?" in it would add a copy to somebody else.
        if (!isRelayAddress(address)) addresses.set(address, { label: 'Email', value: address, href: `mailto:${encodeURIComponent(address).replace('%40', '@')}` });
      } else if (row.channelGroup === 'WhatsApp') {
        // WhatsApp knows every number with its country. Elsewhere it can be a local one.
        addresses.set(address, { label: 'Phone', value: `+${address}`, href: `tel:+${address}` });
      } else if (!addresses.has(address)) addresses.set(address, { label: 'Phone', value: address });
    }
  }
  facts.push(...[...addresses.values()].slice(0, LISTED_ADDRESSES));

  const writers = [...new Set(groupItems.flatMap((item) => item.messages ?? []).filter(isTheirs).map(({ sender }) => commsDisplayName(sender)))];
  if (writers.length > 0) {
    const more = writers.length - LISTED_WRITERS;
    facts.push({ label: 'Who writes here', value: writers.slice(0, LISTED_WRITERS).join(', ') + (more > 0 ? ` and ${more} more` : '') });
  }
  for (const account of new Set(person.conversations.flatMap((entry) => entry.account ?? []))) facts.push({ label: 'You answer from', value: account });

  for (const [side, label] of [['theirsAt', person.kind === 'group' ? 'Last message' : 'They last wrote'], ['yoursAt', 'You last wrote']] as const) {
    const last = newestOf(own, side);
    if (last) facts.push({ label, value: last.row.channelGroup === 'Other' ? '' : last.row.channelGroup, at: last[side]! });
  }
  const first = own.flatMap(({ firstAt }) => firstAt ?? []).sort((a, b) => ms(a) - ms(b))[0];
  if (first) facts.push({ label: `In ${BRAND.name} since`, value: '', at: first });
  return facts;
}

function lastCall(store: Store, calls: readonly StoredRow[]): CommsCall | null {
  const [call] = calls.toSorted((a, b) => b.row.time - a.row.time);
  const item = call && store.getCommsById(call.row.itemId);
  return item ? { itemId: item.id, title: call.row.name, at: call.firstAt, line: clipLine(plain(item.preview), LINE_CHARS) || null } : null;
}
