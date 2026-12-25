import {
  answerFromHere,
  commsDisplayName,
  commsFullName,
  conversationsIn,
  countCommsPeople,
  findCommsPerson,
  groupCommsPeople,
  hasQuestionMark,
  inGroup,
  isOnItsWay,
  isPendingDraft,
  isPutAway,
  isWaitingOnOperator,
  namesNobody,
  normalizeChannelGroup,
  type CommsChannelGroup,
  type CommsPerson,
  type CommsPersonConversation,
  type Grouped,
} from '@dusk/shared';
import { draftIdsOf } from '@dusk/shared/drafts';
import { plainWords } from '@dusk/shared/markdown';
import { isWhatsAppMacConversation } from '@dusk/shared/whatsapp';
import type { ChatMessage } from '@/components/chat/grouping';
import { typedSlotOf } from './draft-store';
import type { CommsItem, CommsMessage, DashboardSnapshot, InboxCard } from './types';

/**
 * What the Comms screen shows, worked out from the snapshot and nothing else: who is listed, in
 * which order, and which messages and drafts make up the conversation that is open.
 */

export type PeopleTab = 'waiting_on_you' | 'drafts' | 'all';
export const PEOPLE_TABS: readonly PeopleTab[] = ['waiting_on_you', 'drafts', 'all'];

export type PeopleSort = 'newest' | 'longest_wait';
export type ChannelFilter = 'all' | CommsChannelGroup;

/** The order channels keep everywhere, so a tab never moves because a message arrived. */
export const CHANNEL_ORDER: readonly CommsChannelGroup[] = ['WhatsApp', 'Missive', 'Email', 'Slack', 'Calls', 'Other'];

export interface PeopleDirectory {
  /** The group whose people are listed, or `all`. */
  group: string;
  /** Everyone the server knows, in every group, also those whose conversations are all archived. */
  everyone: readonly CommsPerson[];
  /** Everyone listed in the open group, newest first. Someone stands in each group that one of their conversations is in. */
  people: CommsPerson[];
  /** The conversations the snapshot carries. Older ones are read by ID when they are opened. */
  items: ReadonlyMap<string, CommsItem>;
  /** Drafts that are a card in Needs you. They are answered there, so Drafts leaves them out. */
  inNeedsYou: ReadonlySet<string>;
}

const flat = (value: string) => value.trim().replace(/\s+/g, ' ');
const text = (value: unknown) => (typeof value === 'string' ? value : null);

/**
 * Whether a card is about this draft. A card names its drafts by ID, or else one by thread, contact,
 * channel and body, so two asks in one thread stay apart. With the ID the two may name the thread
 * differently, as they do for a thread of a linked machine.
 */
function isAbout(card: InboxCard, item: CommsItem): boolean {
  const named = draftIdsOf(card.metadata);
  if (named.length > 0) return named.includes(item.id);
  if (card.threadId !== item.threadId) return false;
  const contact = text(card.metadata?.draftContact) ?? card.sender ?? '';
  if (flat(contact).toLowerCase() !== flat(item.contact).toLowerCase()) return false;
  const channel = text(card.metadata?.draftChannel)?.trim().toLowerCase();
  if (channel && channel !== item.channel.trim().toLowerCase()) return false;
  const body = text(card.metadata?.draftBody) ?? text(card.metadata?.draftText);
  if (body && flat(body) !== flat(item.fullText)) return false;
  return !(item.sourceMessageId && card.askMessageId && item.sourceMessageId !== card.askMessageId);
}

/** The Comms draft IDs carried by a card's unanswered plan-read brought messages. */
export function broughtDraftIdsOf(card: Pick<InboxCard, 'askMessageId' | 'items' | 'metadata'>): string[] {
  if (!card.items?.length) return [];
  const raw = card.metadata?.answeredDecisions;
  const state = raw && typeof raw === 'object' && 'items' in raw && raw.items && typeof raw.items === 'object'
    ? (raw as { askMessageId?: string | null; items: Record<string, unknown> })
    : null;
  const answered = state && (state.askMessageId ?? null) === (card.askMessageId ?? null) ? state.items : {};
  const ids = new Set<string>();
  for (let i = 0; i < card.items.length; i += 1) {
    if (answered[i]) continue;
    for (const brought of card.items[i]?.reading?.brings ?? []) {
      if (brought.what === 'message' && typeof brought.draftId === 'string' && brought.draftId) {
        ids.add(brought.draftId);
      }
    }
  }
  return [...ids];
}

/** The drafts in Comms that a card asks a person to send, while they wait, in the order they were written. */
export function draftsOfCard(
  card: InboxCard,
  comms: readonly CommsItem[],
  { excludeBrought = true }: { excludeBrought?: boolean } = {}
): CommsItem[] {
  if (card.kind !== 'outbound_draft' || !card.threadId) return [];
  const shownInReading = excludeBrought ? new Set(broughtDraftIdsOf(card)) : null;
  const waiting = comms.filter(
    (item) => isPendingDraft(item) && item.threadId && (!shownInReading || !shownInReading.has(item.id)) && isAbout(card, item)
  );
  const named = draftIdsOf(card.metadata);
  // Without an ID the first one that fits is meant
  return named.length > 0 ? waiting.sort((a, b) => named.indexOf(a.id) - named.indexOf(b.id)) : waiting.slice(0, 1);
}

/** Drafts with an open card in Needs you. */
export function draftsInNeedsYou(snapshot: Pick<DashboardSnapshot, 'cards' | 'comms'>): ReadonlySet<string> {
  const openCards = snapshot.cards
    .filter((card) => card.status === 'open')
    .flatMap((card) => (card.request?.ask ? [card, card.request.ask] : [card]))
    .filter((card) => card.threadId);
  if (openCards.length === 0) return new Set();
  const outboundCards = openCards.filter((card) => card.kind === 'outbound_draft');
  const broughtIds = new Set(openCards.flatMap((card) => broughtDraftIdsOf(card)));
  return new Set(snapshot.comms
    .filter((item) => isPendingDraft(item) && item.threadId && (broughtIds.has(item.id) || outboundCards.some((card) => isAbout(card, item))))
    .map((item) => item.id));
}

/**
 * Whether a conversation was put away. One that was read by itself says it only as of then, so the
 * snapshot's own item counts too.
 */
export function isArchived(conversation: CommsPersonConversation, items: ReadonlyMap<string, CommsItem>): boolean {
  const item = items.get(conversation.itemId);
  return conversation.archived ?? (item ? isPutAway(item) : false);
}

/** Everyone the open group lists. Someone whose conversations there are all put away is not listed. */
export function readDirectory(snapshot: Pick<DashboardSnapshot, 'cards' | 'comms' | 'people'>, group: string): PeopleDirectory {
  const items = new Map(snapshot.comms.map((item) => [item.id, item]));
  const everyone = snapshot.people ?? groupCommsPeople(snapshot.comms);
  return {
    group,
    everyone,
    items,
    inNeedsYou: draftsInNeedsYou(snapshot),
    people: everyone.filter((person) => conversationsIn(person, group).some((conversation) => !isArchived(conversation, items))),
  };
}

/**
 * The same person in newer data. When the first thing the server had of them is gone they have another
 * ID, and a conversation finds them.
 */
export const findAgain = (everyone: readonly CommsPerson[], person: CommsPerson): CommsPerson | undefined =>
  everyone.find(({ id }) => id === person.id) ??
  everyone.find(({ conversations }) => conversations.some(({ itemId }) => person.conversations.some((own) => own.itemId === itemId)));

/** A draft that closed while the operator was in the middle of it. Nobody knows yet whether it was sent. */
interface ClosedDraft extends CommsPersonConversation {
  closed: true;
}
export const isClosedDraft = (conversation: CommsPersonConversation): boolean => 'closed' in conversation;

/** A draft the operator is in the middle of, as it last looked in the composer, and whose it was. */
export interface HeldDraft {
  item: CommsItem;
  person: CommsPerson;
  /** A slide has no answer yet that says how it ended. */
  unheard: boolean;
}

/**
 * Keeps the drafts on the list that closed while the operator was in the middle of them, and their people
 * with them. One that still waits is there anyway, and one that was sent is over.
 */
export function withHeldDrafts(directory: PeopleDirectory, held: readonly HeldDraft[]): PeopleDirectory {
  let all = directory;
  for (const { item, person, unheard } of held) {
    const { everyone, people, items } = all;
    const whoHas = (fits: (entry: CommsPersonConversation) => boolean) => everyone.find(({ conversations }) => conversations.some(fits));
    if (whoHas(({ itemId, next }) => itemId === item.id && next === 'draft')) continue;
    if (!unheard && items.get(item.id)?.state === 'approved') continue;

    const heir = whoHas(({ itemId, next }) => {
      const other = next === 'draft' ? items.get(itemId) : undefined;
      return other?.workspace === item.workspace && typedSlotOf(other) === typedSlotOf(item);
    });
    const home = heir ?? findAgain(everyone, person);
    // A single name makes a person of every draft. While this one asks they stay who they were, or the open field would go
    const id = home && (!heir || everyone.some((other) => other.id === person.id)) ? home.id : person.id;

    const alone = groupCommsPeople([item])[0]!;
    const closed: ClosedDraft = { ...alone.conversations[0]!, closed: true };
    const joined = (other: CommsPerson): CommsPerson => ({
      ...other,
      id,
      ...(other.next === 'you' ? {} : { next: 'draft' as const, waitingSince: null }),
      // Where nothing was said yet the row shows a draft, and this is the one it asks about
      lastLine: other.lastLine && !other.lastLine.unsent ? other.lastLine : alone.lastLine,
      conversations: [closed, ...other.conversations.filter(({ itemId }) => itemId !== item.id)]
        .sort((a, b) => timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt)),
    });
    const whole = home ? joined(home) : { ...alone, id, kind: person.kind, name: person.name, conversations: [closed] };
    const isListed = people.some((other) => other.id === home?.id);
    all = {
      ...all,
      everyone: home ? everyone.map((other) => (other === home ? whole : other)) : [...everyone, whole],
      people: isListed ? people.map((other) => (other.id === home?.id ? joined(other) : other))
        : inGroup(item, directory.group) ? [...people, whole]
        : people,
      items: new Map(items).set(item.id, item),
    };
  }
  return all;
}

const onlyOn = <T extends { channelGroup: CommsChannelGroup }>(list: readonly T[], channel: ChannelFilter): readonly T[] =>
  channel === 'all' ? list : list.filter(({ channelGroup }) => channelGroup === channel);

/** Whether a tab lists someone. With one channel or one group picked, only what happened there counts. */
export function inTab(
  person: CommsPerson, tab: PeopleTab, inNeedsYou: ReadonlySet<string>, channel: ChannelFilter = 'all', group = 'all'
): boolean {
  const seen = onlyOn(conversationsIn(person, group), channel);
  if (tab === 'waiting_on_you') return seen.some(({ next }) => next === 'you');
  if (tab === 'drafts') return seen.some(({ next, itemId }) => next === 'draft' && !inNeedsYou.has(itemId));
  return seen.some(({ archived }) => !archived);
}

/** The person's drafts that stand in a field: those that wait to be checked, and those that closed and still ask. */
export const standingDrafts = (person: CommsPerson): ReadonlySet<string> =>
  new Set(person.conversations.filter(({ next }) => next === 'draft').map(({ itemId }) => itemId));

/** Of these the ones that wait to be checked. */
export const waitingDrafts = (person: CommsPerson): ReadonlySet<string> =>
  new Set(person.conversations.filter((entry) => entry.next === 'draft' && !isClosedDraft(entry)).map(({ itemId }) => itemId));

/** People per tab. Search and the channel filter never change these: the badge counts the same people. */
export function countTabs({ people, inNeedsYou, group }: PeopleDirectory): Record<PeopleTab, number> {
  return {
    waiting_on_you: countCommsPeople(people, group).waiting,
    drafts: people.filter((person) => inTab(person, 'drafts', inNeedsYou, 'all', group)).length,
    all: people.length,
  };
}

/** Lower case and without accents, so "jose" finds "José". */
export const foldText = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const foldedMessages = new WeakMap<CommsItem, string>();
function foldedMessagesOf(item: CommsItem): string {
  let folded = foldedMessages.get(item);
  if (folded === undefined) {
    const raw = [
      item.subject,
      ...(item.messages ?? []).map((m) => m.text),
      item.fullText,
      item.state === 'approved' ? (item.sentText ?? '') : '',
    ];
    folded = foldText([...raw, ...raw.map((text) => plainWords(text))].join('\n'));
    foldedMessages.set(item, folded);
  }
  return folded;
}

export interface PersonHit {
  person: CommsPerson;
  /** The message that matched, when neither the name nor the last line shows why the person is here. */
  found: { itemId: string; messageId: string | null; fromYou: boolean; text: string } | null;
}

/** The part of a long message around the first match, so the reader sees why it matched. */
function around(text: string, words: readonly string[]): string {
  const line = plainWords(text);
  const at = Math.min(...words.map((word) => foldText(line).indexOf(word)).filter((index) => index >= 0));
  return Number.isFinite(at) && at > 24 ? `…${line.slice(at - 16)}` : line;
}

/** People whose name, channel, subject or messages hold every word of the search. */
export function searchPeople(
  people: readonly CommsPerson[], query: string, items: ReadonlyMap<string, CommsItem>
): PersonHit[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return people.map((person) => ({ person, found: null }));
  const hits: PersonHit[] = [];
  for (const person of people) {
    const shown = foldText([
      person.name, person.lastLine?.text ?? '',
      ...person.conversations.flatMap((c) => [c.channel, c.channelGroup, c.subject ?? '']),
    ].join('\n'));
    const missing = words.filter((word) => !shown.includes(word));
    if (missing.length === 0) {
      hits.push({ person, found: null });
      continue;
    }
    for (const conversation of person.conversations) {
      const item = items.get(conversation.itemId);
      if (!item || !missing.every((word) => foldedMessagesOf(item).includes(word))) continue;
      const message = [...(item.messages ?? [])].reverse().find((m) => {
        const words = foldText(`${m.text}\n${plainWords(m.text)}`);
        return missing.some((word) => words.includes(word));
      });
      hits.push({
        person,
        found: {
          itemId: item.id,
          messageId: message?.id ?? null,
          fromYou: message ? message.isOperator : item.direction === 'outbound_draft',
          text: around(message?.text ?? (item.state === 'approved' && item.sentText?.trim() ? item.sentText : item.fullText), missing),
        },
      });
      break;
    }
  }
  return hits;
}

/** A moment as a number, whatever way it is written. 0 when it is unknown. */
export const timeOf = (iso: string | null | undefined): number => {
  const ms = Date.parse(iso ?? '');
  return Number.isFinite(ms) ? ms : 0;
};

/** When the line a row shows was written: the last message, or the draft that waits to be checked. */
export function lastLineAt(person: CommsPerson): string | null {
  const { conversations } = person;
  const shown = person.next === 'draft'
    ? conversations.find(isClosedDraft) ?? conversations.find(({ next }) => next === 'draft')
    : conversations.find(({ kind, next }) => kind !== 'call' && next !== 'draft') ?? conversations.find(({ kind }) => kind === 'call');
  return shown?.lastActivityAt ?? person.lastActivityAt;
}

/** Newest line first, or whoever has waited longest first and everyone else after them. */
export function sortHits(hits: readonly PersonHit[], sort: PeopleSort): PersonHit[] {
  const at = new Map(hits.map(({ person }) => [person.id, timeOf(lastLineAt(person))]));
  const newest = (a: PersonHit, b: PersonHit) => at.get(b.person.id)! - at.get(a.person.id)!;
  if (sort === 'newest') return [...hits].sort(newest);
  return [...hits].sort((a, b) => {
    const [aWaits, bWaits] = [a.person.next === 'you', b.person.next === 'you'];
    if (aWaits !== bWaits) return aWaits ? -1 : 1;
    return aWaits ? timeOf(a.person.waitingSince) - timeOf(b.person.waitingSince) || newest(a, b) : newest(a, b);
  });
}

/** How much older a wait has to be than the last line before a row names both. */
const WAIT_APART_MS = 60 * 60_000;

/**
 * The time at the end of a row, which is what the list is sorted by, and the start of the wait when
 * that lies well before it: someone can wait for two days and have written again just now.
 */
export function rowTimes(person: CommsPerson, sort: PeopleSort): { at: string | null; waitingSince: string | null } {
  const waits = person.next === 'you' ? person.waitingSince : null;
  if (sort === 'longest_wait' && waits) return { at: waits, waitingSince: null };
  const at = lastLineAt(person);
  return { at, waitingSince: waits && timeOf(at) - timeOf(waits) >= WAIT_APART_MS ? waits : null };
}

export interface ListQuery {
  tab: PeopleTab;
  channel: ChannelFilter;
  query: string;
  sort: PeopleSort;
}

/** The rows of the left column. */
export function listPeople(directory: PeopleDirectory, { tab, channel, query, sort }: ListQuery): PersonHit[] {
  const people = directory.people.filter((person) => inTab(person, tab, directory.inNeedsYou, channel, directory.group));
  return sortHits(searchPeople(people, query, directory.items), sort);
}

/** How many people of a tab each channel lists, for the filter menu. */
export function countChannels(directory: PeopleDirectory, tab: PeopleTab): { channel: CommsChannelGroup; count: number }[] {
  return CHANNEL_ORDER.map((channel) => ({
    channel,
    count: directory.people.filter((person) => inTab(person, tab, directory.inNeedsYou, channel, directory.group)).length,
  }));
}

// ---- One conversation ----

export interface ThreadEntry {
  conversation: CommsPersonConversation;
  /** Null while an older conversation is read. */
  item: CommsItem | null;
}

/** What the middle column shows at once: the messages of one conversation and the drafts that answer it. */
export interface CommsThread {
  /** Stays the same while messages and drafts come and go. */
  key: string;
  channelGroup: CommsChannelGroup;
  /** The channel as people call it: "Outlook" rather than "Email". */
  channel: string;
  subject: string | null;
  /** Conversations and calls, oldest first. Slack and linked mail file one conversation per message. */
  entries: ThreadEntry[];
  /** Drafts that wait to be checked, newest first. Before them those that closed while the operator was in the middle of them. */
  drafts: ThreadEntry[];
  /** The last draft that was sent, when the conversation does not show it as a message yet. */
  sent: ThreadEntry | null;
  next: CommsPersonConversation['next'];
  lastActivityAt: string | null;
}

/** "Re: Launch timeline" and "launch timeline" are one subject. */
const subjectKey = (subject: string) => foldText(flat(subject)).replace(/^(?:(?:re|aw|fwd?|wg)\s*:\s*)+/, '');

/** The subject a mail draft names in its first line, when it has one. */
function draftSubject(item: CommsItem | null): string | null {
  const line = /^\s*(?:subject|betreff)\s*:\s*(.+)$/im.exec(item?.fullText.split('\n').slice(0, 3).join('\n') ?? '');
  return line ? subjectKey(plainWords(line[1])) : null;
}

/** Every message of a day's calls or Slack mentions belongs in one flow. Other channels keep theirs apart. */
const ONE_FLOW: ReadonlySet<CommsChannelGroup> = new Set(['Slack', 'Calls']);

/** What a conversation belongs to. A linked mail account files every mail by itself, and names its thread. */
function threadKeyOf(person: CommsPerson, { conversation, item }: ThreadEntry): string {
  if (ONE_FLOW.has(conversation.channelGroup)) return `${conversation.channelGroup}:${person.id}`;
  return item?.linkedReply && item.conversationKey ? `${conversation.channelGroup}:${item.conversationKey}` : conversation.itemId;
}

const bySeen = (a: ThreadEntry, b: ThreadEntry) => timeOf(a.conversation.lastActivityAt) - timeOf(b.conversation.lastActivityAt);

/**
 * The conversations of a person as the middle column shows them. A draft joins the conversation it
 * answers: the only one on its channel, or the one with the subject the draft names. Without such a
 * conversation it stands alone, because messages above it would read as its context. A draft of the
 * conversation that is `open` stays there, also when a mail with another subject arrives meanwhile. One
 * that closed stands beside the one that took its place.
 */
export function buildThreads(person: CommsPerson, items: ReadonlyMap<string, CommsItem>, open: CommsThread | null = null): CommsThread[] {
  const threads: CommsThread[] = [];
  const place = (channel: CommsPersonConversation) => (channel.channelGroup === 'Other' ? channel.channel : channel.channelGroup);
  const loose: ThreadEntry[] = [];

  for (const conversation of person.conversations) {
    const entry: ThreadEntry = { conversation, item: items.get(conversation.itemId) ?? null };
    if (conversation.kind === 'draft') {
      loose.push(entry);
      continue;
    }
    const key = threadKeyOf(person, entry);
    const begun = threads.find((t) => t.key === key);
    if (begun) {
      begun.entries.push(entry);
      continue;
    }
    threads.push({
      key,
      channelGroup: conversation.channelGroup,
      channel: conversation.channel,
      subject: ONE_FLOW.has(conversation.channelGroup) ? null : conversation.subject,
      entries: [entry],
      drafts: [],
      sent: null,
      next: conversation.next,
      lastActivityAt: conversation.lastActivityAt,
    });
  }

  const openDrafts = new Set([...(open?.drafts ?? []), ...(open?.sent ? [open.sent] : [])].map(({ conversation }) => conversation.itemId));
  const isClosed = ({ conversation }: ThreadEntry) => Number(isClosedDraft(conversation));
  for (const entry of loose.sort((a, b) => isClosed(a) - isClosed(b))) {
    const { conversation, item } = entry;
    const held = openDrafts.has(conversation.itemId) ? threads.find((t) => t.key === open!.key) : undefined;
    const slot = item && isClosed(entry) ? typedSlotOf(item) : null;
    const newer = slot ? threads.find((t) => t.drafts.some((other) => other.item && typedSlotOf(other.item) === slot)) : undefined;
    const same = threads.filter((t) => t.entries.length > 0 && t.channelGroup !== 'Calls' && place(t.entries[0].conversation) === place(conversation));
    const named = same.length > 1 ? draftSubject(item) : null;
    let target = held ?? newer ?? (same.length === 1 ? same[0] : named ? same.find((t) => t.subject && subjectKey(t.subject) === named) : undefined);
    if (!target) {
      const key = `draft:${place(conversation)}:${person.id}`;
      target = threads.find((t) => t.key === key);
      if (!target) {
        target = {
          key,
          channelGroup: conversation.channelGroup,
          channel: conversation.channel,
          subject: null,
          entries: [],
          drafts: [],
          sent: null,
          next: 'none',
          lastActivityAt: conversation.lastActivityAt,
        };
        threads.push(target);
      }
    }
    if (conversation.next === 'draft') target.drafts.push(entry);
    else if (!target.sent) target.sent = entry;
  }

  for (const thread of threads) {
    thread.entries.sort(bySeen);
    thread.drafts.sort((a, b) => isClosed(b) - isClosed(a) || bySeen(b, a));
    const all = [...thread.entries, ...thread.drafts, ...(thread.sent ? [thread.sent] : [])];
    const newest = [...thread.entries].reverse()[0] ?? thread.drafts[0] ?? thread.sent;
    thread.next = all.some(({ conversation }) => conversation.next === 'you') ? 'you'
      : thread.drafts.length > 0 ? 'draft'
      : newest?.conversation.next ?? 'none';
    thread.lastActivityAt = [...all].sort(bySeen).at(-1)?.conversation.lastActivityAt ?? null;
  }
  return threads.sort(
    (a, b) =>
      CHANNEL_ORDER.indexOf(a.channelGroup) - CHANNEL_ORDER.indexOf(b.channelGroup) ||
      timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt)
  );
}

/** The drafts of a conversation that closed, and wait for the word whether they were sent. */
export const closedDrafts = ({ drafts }: Pick<CommsThread, 'drafts'>): ReadonlySet<string> =>
  new Set(drafts.flatMap(({ conversation }) => (isClosedDraft(conversation) ? [conversation.itemId] : [])));
export const hasClosedDraft = (thread: Pick<CommsThread, 'drafts'>): boolean => closedDrafts(thread).size > 0;

export const threadItemIds = (thread: CommsThread) =>
  [...thread.entries, ...thread.drafts, ...(thread.sent ? [thread.sent] : [])].map(({ conversation }) => conversation.itemId);

export const threadWith = (threads: readonly CommsThread[], itemId: string) =>
  threads.find((thread) => threadItemIds(thread).includes(itemId)) ?? null;

/** Where someone stands, or one conversation with them, as the names of the groups and the filter take it. */
export function placesOf({ workspace, conversations }: CommsPerson, thread?: CommsThread): Grouped[] {
  const shown = thread
    ? [...thread.entries, ...thread.drafts, ...(thread.sent ? [thread.sent] : [])].map(({ conversation }) => conversation)
    : conversations.filter(({ archived }) => !archived);
  return shown.map(({ groupId }) => ({ workspace, groupId }));
}

/** The conversations of a person that put them on the list: those in the open group. */
export function threadsIn(group: string, person: CommsPerson, threads: readonly CommsThread[]): readonly CommsThread[] {
  const there = threads.filter((thread) => placesOf(person, thread).some((place) => inGroup(place, group)));
  return there.length > 0 ? there : threads;
}

/**
 * The conversation a press on a person opens: the one that waits, then one with a draft, then the
 * newest. With one channel picked it is a conversation there.
 */
export function threadToOpen(everywhere: readonly CommsThread[], tab: PeopleTab, channel: ChannelFilter = 'all'): CommsThread | null {
  const there = onlyOn(everywhere, channel);
  const threads = there.length > 0 ? there : everywhere;
  const newestOf = (list: readonly CommsThread[]) => [...list].sort((a, b) => timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt))[0] ?? null;
  const waiting = newestOf(threads.filter((thread) => thread.next === 'you'));
  const drafted = newestOf(threads.filter(hasClosedDraft)) ?? newestOf(threads.filter((thread) => thread.drafts.length > 0));
  const first = tab === 'drafts' ? drafted ?? waiting : waiting ?? drafted;
  return first ?? newestOf(threads.filter((thread) => thread.channelGroup !== 'Calls')) ?? newestOf(threads);
}

/** The `CommsItem.id` that stands for a conversation in links and in the saved selection. */
export function threadItemId(thread: CommsThread, tab: PeopleTab = 'all'): string {
  if (tab === 'drafts' && thread.drafts.length > 0) return thread.drafts[0].conversation.itemId;
  const waiting = [...thread.entries].reverse().find(({ conversation }) => conversation.next === 'you');
  return (waiting ?? thread.entries.at(-1) ?? thread.drafts[0] ?? thread.sent!).conversation.itemId;
}

/** A teammate's comment in a shared inbox, which the person never saw. Slack marks all its messages like one. */
export const isComment = (item: Pick<CommsItem, 'channel'>, message: Pick<CommsMessage, 'external'>) =>
  message.external === false && normalizeChannelGroup(item.channel) === 'Missive';

const isOwn = (message: ChatMessage) => message.side === 'out' && message.variant !== 'note';

/** How far the account's clock and this one may differ. */
const CLOCK_SLACK_MS = 2 * 60_000;

/** The message that shows what was answered from here. The server takes one answer per conversation it stores. */
const answerId = (itemId: string) => `answer:${itemId}`;

/**
 * A conversation as chat messages. The reader keeps the recent messages of a conversation. A row
 * that has none, such as an email digest or a call record, reads as one message. A draft that waits
 * is not a message: it stands in the composer. An answer from here shows until the account reports it.
 */
export function buildCommsChat(item: CommsItem): ChatMessage[] {
  const out: ChatMessage[] = (item.messages ?? []).map((m) => {
    const comment = isComment(item, m);
    return {
      id: m.id,
      side: m.isOperator ? 'out' : 'in',
      sender: m.isOperator ? 'You' : commsDisplayName(m.sender),
      ...(m.knownBy === 'name' ? { signed: commsDisplayName(m.sender) } : {}),
      sentAt: m.sentAt,
      text: m.text,
      variant: comment ? 'note' : undefined,
      delivery: m.isOperator && !comment ? 'read' : undefined,
      ...(m.reactions?.length ? { reactions: m.reactions } : {}),
    };
  });
  if (isPendingDraft(item)) return [];
  const bodyText = item.direction === 'outbound_draft' && item.state === 'approved' && item.sentText?.trim()
    ? item.sentText
    : item.fullText;
  if (out.length === 0 && bodyText.trim()) {
    const outbound = item.direction === 'outbound_draft' || item.direction === 'waiting_external';
    out.push({
      id: `body:${item.id}`,
      side: outbound ? 'out' : 'in',
      sender: outbound ? 'You' : item.contact,
      sentAt: item.direction === 'outbound_draft' ? item.updatedAt : item.lastActivityAt ?? item.updatedAt,
      text: bodyText,
      delivery: outbound ? 'sent' : undefined,
    });
  }
  const answer = answerFromHere(item);
  if (answer?.text.trim() && !out.some((message) => isOwn(message) && timeOf(message.sentAt) >= timeOf(answer.at) - CLOCK_SLACK_MS)) {
    const delivery = isOnItsWay(item.linkedReply?.outgoing) ? 'pending' : 'sent';
    placeByTime(out, { id: answerId(item.id), side: 'out', sender: 'You', sentAt: answer.at, text: answer.text, delivery });
  }
  return out;
}

/** Puts a message before the first one that is newer. */
function placeByTime(messages: ChatMessage[], message: ChatMessage): void {
  const later = messages.findIndex(({ sentAt }) => timeOf(sentAt) > timeOf(message.sentAt));
  messages.splice(later < 0 ? messages.length : later, 0, message);
}

/** The message a point leads to when it names only the conversation: what was answered there, or else its first one. */
export function firstShown(item: CommsItem): string | null {
  const said = buildCommsChat(item);
  return ((answerFromHere(item) && said.findLast(isOwn)) || said[0])?.id ?? null;
}

/**
 * Whether the channel shows a draft that was sent: the operator wrote there since it was drafted. They
 * send it first, maybe in other words, and mark it as sent after that, so neither its words nor the
 * time of the mark can tell. Until then the draft stands in for the message.
 */
export function draftArrived(
  sent: Pick<CommsItem, 'createdAt' | 'updatedAt'>, own: readonly Pick<CommsMessage, 'sentAt'>[]
): boolean {
  const since = Math.min(timeOf(sent.createdAt), timeOf(sent.updatedAt) - CLOCK_SLACK_MS);
  return own.some(({ sentAt }) => timeOf(sentAt) >= since);
}

/** Every message of the open conversation, oldest first. A sent draft shows until its own message arrives. */
export function threadMessages(thread: CommsThread): ChatMessage[] {
  const seen = new Set<string>();
  const messages: ChatMessage[] = [];
  for (const { item } of thread.entries) {
    for (const message of item ? buildCommsChat(item) : []) {
      if (seen.has(message.id)) continue;
      seen.add(message.id);
      messages.push(message);
    }
  }
  if (thread.entries.length > 1) messages.sort((a, b) => timeOf(a.sentAt) - timeOf(b.sentAt));
  const sent = thread.sent?.item;
  if (sent && !draftArrived(sent, messages.filter(isOwn))) {
    const [body] = buildCommsChat(sent);
    if (body) placeByTime(messages, body);
  }
  return messages;
}

/** "Lee Park (Studio)" is Lee Park. Of a name with one word only the same word is one. */
function isSameName(a: string, b: string): boolean {
  const [one, other] = [commsFullName(a), commsFullName(b)];
  return one || other ? one === other : a.toLowerCase() === b.toLowerCase();
}

/**
 * Whether the messages on the left need a name: several people write there, or another one than the page names above.
 * The record of a call is no message of somebody.
 */
export function needsNames(person: Pick<CommsPerson, 'kind' | 'name'>, { channelGroup }: Pick<CommsThread, 'channelGroup'>, messages: readonly ChatMessage[]): boolean {
  if (channelGroup === 'Calls') return false;
  const senders = [...new Set(messages.filter(({ side }) => side === 'in').map(({ sender }) => sender))];
  return person.kind === 'group' || senders.length > 1 || senders.some((sender) => !namesNobody(sender) && !isSameName(sender, person.name));
}

/**
 * The one name in a conversation that nobody answered, when no message shows it. The operator may
 * have written there under a name that no tool knows as theirs.
 */
export function onlyWriter(person: Pick<CommsPerson, 'kind' | 'name'>, thread: CommsThread): string | null {
  if (thread.channelGroup === 'Calls' || !thread.entries.some(({ item }) => item?.messages?.length)) return null;
  const messages = threadMessages(thread);
  if (messages.some(({ side }) => side !== 'in') || needsNames(person, thread, messages)) return null;
  return namesNobody(messages[0].sender) ? null : messages[0].sender;
}

/** A reply that went out from this page. */
export interface SentReply {
  /** The `CommsItem.id` it answers. */
  itemId: string;
  text: string;
  at: string;
}

/** A reply, and the operator's own messages that stood in the conversation when it went out. */
export interface KeptReply extends SentReply {
  before: ReadonlySet<string>;
}

export const ownMessageIds = (messages: readonly ChatMessage[]): ReadonlySet<string> =>
  new Set(messages.filter(isOwn).map((message) => message.id));

/** Adds replies that went out from here, each until the account reports a message that was not there before. */
export function withSentReplies(messages: ChatMessage[], replies: readonly KeptReply[]): ChatMessage[] {
  if (replies.length === 0) return messages;
  const taken = new Set<string>();
  const missing = replies.filter((reply) => {
    // Its words are gone when another tab, or this browser before it was closed, sent it
    if (!reply.text.trim()) return false;
    const reported = messages.find((message) =>
      isOwn(message) && !reply.before.has(message.id) && !taken.has(message.id) && timeOf(message.sentAt) >= timeOf(reply.at) - CLOCK_SLACK_MS);
    if (reported) taken.add(reported.id);
    return !reported;
  });
  if (missing.length === 0) return messages;
  const all = [...messages];
  for (const { itemId, at, text } of missing) {
    placeByTime(all, { id: answerId(itemId), side: 'out', sender: 'You', sentAt: at, text, delivery: 'sent' });
  }
  return all;
}

/**
 * When the operator last answered from here, if that is where things stand: nothing else in the
 * conversation waits, and nobody wrote since.
 */
export function answeredFromHereAt(thread: CommsThread, replies: readonly SentReply[]): string | null {
  const at = new Map(replies.map((reply) => [reply.itemId, reply.at]));
  let lastInbound = 0;
  for (const { conversation, item } of thread.entries) {
    const answer = item && answerFromHere(item);
    if (answer) at.set(conversation.itemId, answer.at);
    else if (conversation.next === 'you' && !at.has(conversation.itemId)) return null;
    lastInbound = Math.max(lastInbound, timeOf(item?.lastInboundAt));
  }
  const last = [...at.values()].sort((a, b) => timeOf(a) - timeOf(b)).at(-1);
  return last && timeOf(last) >= lastInbound ? last : null;
}

/**
 * What Archive puts away: the open messages of a conversation, and the drafts that wait in it. What
 * was answered from here goes with the last one of its chat, so it is not named by itself. While a closed
 * draft stands before them, nobody has read the drafts that wait, so those stay.
 */
export function itemsToArchive(thread: CommsThread): { messages: CommsItem[]; drafts: CommsItem[] } {
  const open = (entries: readonly ThreadEntry[]) =>
    entries.flatMap(({ conversation, item }) => (item && !conversation.archived && !isPutAway(item) ? [item] : []));
  const messages = open([...thread.entries, ...(thread.sent ? [thread.sent] : [])]);
  const chatOf = (item: CommsItem) => item.conversationKey ?? item.id;
  const lastOf = new Map(messages.map((item) => [chatOf(item), item]));
  return {
    messages: messages.filter((item) => item.state !== 'archived' || lastOf.get(chatOf(item)) === item),
    drafts: hasClosedDraft(thread) ? [] : open(thread.drafts),
  };
}

/** Waiting conversations in a thread that Dismiss clears. Drafts stay where they are. */
export function itemsToDismiss(thread: CommsThread): CommsItem[] {
  return thread.entries.flatMap(({ conversation, item }) =>
    item && conversation.next === 'you' && isWaitingOnOperator(item) ? [item] : []
  );
}

/** Waiting conversations of a person in the open list that Dismiss on a row clears. Drafts stay where they are. */
export function personItemsToDismiss(
  person: CommsPerson,
  items: ReadonlyMap<string, CommsItem>,
  group = 'all',
  channel: ChannelFilter = 'all'
): CommsItem[] {
  return onlyOn(conversationsIn(person, group), channel).flatMap((conversation) => {
    if (conversation.kind === 'draft' || conversation.next !== 'you') return [];
    const item = items.get(conversation.itemId);
    return item && isWaitingOnOperator(item) ? [item] : [];
  });
}

/**
 * The person as the open group and channel filter show them: only matching conversations decide
 * whose turn it is and since when, so a filtered row never says "Your turn" when what waits is hidden.
 */
export function personInFilter(
  person: CommsPerson,
  group = 'all',
  channel: ChannelFilter = 'all',
  items?: ReadonlyMap<string, CommsItem>
): CommsPerson {
  if (group === 'all' && channel === 'all') return person;
  const matching = onlyOn(conversationsIn(person, group), channel);
  if (matching.length === 0 || matching.length === person.conversations.length) return person;
  const open = matching.filter(({ archived }) => !archived);
  const active = open.length > 0 ? open : matching;
  const waiting = active.filter(({ next }) => next === 'you');
  const talk = active.filter(({ kind, next }) => kind !== 'call' && next !== 'draft');
  const newest = talk[0] ?? active[0];
  const next: CommsPerson['next'] = waiting.length > 0 ? 'you'
    : active.some(({ next: n }) => n === 'draft') ? 'draft'
    : newest.next;
  const waitingSince = next === 'you'
    ? waiting
        .map((conversation) => {
          const item = items?.get(conversation.itemId);
          return (item ? waitingSinceOf(item) : null) ?? conversation.lastActivityAt;
        })
        .filter((at): at is string => Boolean(at))
        .sort((a, b) => timeOf(a) - timeOf(b))[0] ?? null
    : null;
  return { ...person, conversations: [...active], next, waitingSince };
}

/**
 * Inbound messages at the end of a conversation that still wait on the operator:
 * stops at the last operator message and removes messages settled by the operator's own reactions
 * (the reacted message and earlier non-question messages, keeping any earlier open question mark).
 */
export function openInboundMessages(item: CommsItem): CommsMessage[] {
  const run: CommsMessage[] = [];
  for (const message of [...(item.messages ?? [])].reverse()) {
    if (isComment(item, message) || !message.text.trim()) continue;
    if (message.isOperator) break;
    run.unshift(message);
  }
  let lastReacted = -1;
  for (let i = run.length - 1; i >= 0; i -= 1) {
    if (run[i].reactions?.some((reaction) => reaction.by === 'you')) {
      lastReacted = i;
      break;
    }
  }
  if (lastReacted < 0) return run;
  return run.filter((message, index) => {
    if (index > lastReacted) return true;
    if (message.reactions?.some((reaction) => reaction.by === 'you')) return false;
    return hasQuestionMark(message.text);
  });
}

/** When the oldest message without an answer came. */
export function waitingSinceOf(item: CommsItem): string | null {
  if (!isWaitingOnOperator(item)) return null;
  const open = openInboundMessages(item);
  const since = open.find((message) => Boolean(message.sentAt))?.sentAt ?? null;
  return since ?? item.lastInboundAt ?? item.lastActivityAt ?? item.updatedAt;
}

export type ComposerChoice =
  /** An agent's draft: change it, copy it, send it by hand, confirm. */
  | { kind: 'draft'; item: CommsItem }
  /** A linked account sends the reply, or saves it as a draft in Outlook. Also while one is on its way. */
  | { kind: 'reply'; item: CommsItem }
  /** WhatsApp on this Mac opens with the reply. */
  | { kind: 'whatsapp'; item: CommsItem };

/** The ways to answer in a conversation, first the one it opens with. */
export function composerChoices(thread: CommsThread): ComposerChoice[] {
  const present = (entries: readonly ThreadEntry[]) => entries.flatMap(({ item }) => (item ? [item] : []));
  const newestFirst = present([...thread.entries].reverse());
  const whatsapp = newestFirst.find((item) => isWhatsAppMacConversation(item.conversationKey));
  return [
    ...present(thread.drafts).filter(isPendingDraft).map((item) => ({ kind: 'draft' as const, item })),
    ...newestFirst
      .filter((item) => item.linkedReply && !item.linkedReply.draftSaved && (isWaitingOnOperator(item) || isOnItsWay(item.linkedReply.outgoing)))
      .map((item) => ({ kind: 'reply' as const, item })),
    ...(whatsapp ? [{ kind: 'whatsapp' as const, item: whatsapp }] : []),
  ];
}

/** Where an ID leads: a card, a link or a saved selection names a conversation or a draft. */
export function findThread(
  people: readonly CommsPerson[], items: ReadonlyMap<string, CommsItem>, itemId: string
): { person: CommsPerson; thread: CommsThread } | null {
  const found = findCommsPerson(people, itemId);
  if (!found) return null;
  const threads = buildThreads(found.person, items);
  const thread = (found.conversation && threadWith(threads, found.conversation.itemId)) ?? threadToOpen(threads, 'all');
  return thread ? { person: found.person, thread } : null;
}

/**
 * Why a conversation that was asked for does not open. `asking`: the page does not know it, so the
 * server is asked. `unread`: the server did not answer.
 */
export type LostReason = 'asking' | 'archived' | 'answered' | 'replaced' | 'sent' | 'gone' | 'unread';

/** A conversation that was asked for and cannot be opened, with its person when they have others here. */
export interface LostConversation {
  itemId: string;
  person: CommsPerson | null;
  why: LostReason;
}

/** What closed a conversation: an answer from here or Archive, or for a draft that it was sent, replaced or dropped. */
export function whyClosed(item: Pick<CommsItem, 'direction' | 'state' | 'linkedReply'>): LostReason {
  if (item.direction === 'outbound_draft') return item.state === 'approved' ? 'sent' : 'replaced';
  return item.linkedReply?.answer ? 'answered' : 'archived';
}

/** Null when the ID leads to a conversation that can be opened. `closedToo`: to read there, also one that is closed. */
export function lostConversation(
  { everyone, items }: PeopleDirectory, itemId: string, { closedToo = false }: { closedToo?: boolean } = {}
): LostConversation | null {
  const found = findCommsPerson(everyone, itemId);
  if (!found) return { itemId, person: null, why: 'asking' };
  if (closedToo || !found.conversation || !isArchived(found.conversation, items)) return null;
  const others = found.person.conversations.some((conversation) => !isArchived(conversation, items));
  const item = items.get(itemId);
  return { itemId, person: others ? found.person : null, why: item ? whyClosed(item) : 'archived' };
}

/**
 * Who comes next after the open person: the next one in the list who needs an answer, from the top
 * after the end. A draft that is a card in Needs you is answered there.
 */
export function nextToAnswer(
  hits: readonly PersonHit[], openPersonId: string | null, openIndex: number, inNeedsYou: ReadonlySet<string>
): CommsPerson | null {
  const at = hits.findIndex(({ person }) => person.id === openPersonId);
  const start = at >= 0 ? at + 1 : Math.max(0, openIndex);
  const turn = [...hits.slice(start), ...hits.slice(0, start)].map(({ person }) => person).filter((person) => person.id !== openPersonId);
  return turn.find((person) => person.next === 'you') ?? turn.find((person) => inTab(person, 'drafts', inNeedsYou)) ?? null;
}

/**
 * A person with the older conversations that were read on their own. The snapshot's word on a
 * conversation wins, and it lists every open one, so an older one is closed whatever it said then.
 */
export function withOlder(person: CommsPerson, older: readonly CommsPersonConversation[]): CommsPerson {
  const known = new Set(person.conversations.map(({ itemId }) => itemId));
  const more = older
    .filter(({ itemId }) => !known.has(itemId))
    .map((entry) => (entry.next === 'you' || entry.next === 'draft' ? { ...entry, next: 'none' as const, canSend: 'read_only' as const } : entry));
  if (more.length === 0) return person;
  return {
    ...person,
    conversations: [...person.conversations, ...more].sort((a, b) => timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt)),
    olderConversations: Math.max(0, (person.olderConversations ?? 0) - more.length),
  };
}

export { normalizeChannelGroup, type CommsChannelGroup, type CommsPerson, type CommsPersonConversation };
