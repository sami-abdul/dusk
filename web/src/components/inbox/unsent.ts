import { useCallback, useLayoutEffect, useMemo, useReducer, useSyncExternalStore } from 'react';
import { groupOf } from '@dusk/shared/groups';
import { carriedIn, groupIn, titleIn, typedIn, withNote } from '@/components/decision/logic';
import { changeDraft, wordsAsked } from '@/components/decision/useDecisionDraft';
import { isPutAway } from '@/lib/card-moves';
import { cardSource } from '@/lib/card-kinds';
import { cardToastRef } from '@/lib/cardToast';
import { endingOf, endSeen, putAwayByPerson, type Over } from '@/lib/closed-reason';
import { awaitsWords, subscribeDictation } from '@/lib/dictation';
import {
  cardsWithDrafts,
  cardsWithInput,
  draftStorageKey,
  endIn,
  fileKey,
  getStagedCardAttachments,
  readCardDraft,
  setStagedCardAttachments,
  subscribeCardDrafts,
  subscribeStagedCards,
  syncCardGroupMetadata,
  writeCardDraft,
  type UploadState,
} from '@/lib/draft-store';
import { asOne, share } from '@/lib/every-window';
import { isFinishedCard } from '@/lib/finished-card';
import { groupByNow, readGroups } from '@/lib/groups';
import {
  change, filesOf, isHeld, noteCard, outgoing, putBack, setOverHere, subscribeOutgoing, take, underWay, type Outgoing, type OverFor,
} from '@/lib/outgoing';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { nextAskOf } from './card-actions';

export type GroupScope = Pick<DashboardSnapshot, 'contextVisibility' | 'workspaces'>;

/**
 * What a person wrote for a card that closed before it was sent. When the agent asked something newer it goes along to
 * that card, and otherwise the Inbox lists it under "Not sent" as long as it still waits for the person.
 */
export interface Unsent {
  text: string;
  /** The names of files. */
  files: string[];
  /** Some of it may have reached the agent. */
  mayHaveArrived: boolean;
}

const draftOf = (cardId: string) => readCardDraft(draftStorageKey(cardId));
/** The Inbox cards, open or not, that somebody wrote or attached something for. Finished workstream pieces manage their own. */
const holding = () => new Set([...cardsWithInput(), ...outgoing().map(({ cardId }) => cardId)].filter((id) => !isFinishedCard(id)));

/** The messages of a card that wait for the person. All others go out by themselves. */
function waitingOn(cardId: string): Outgoing[] {
  const mine = outgoing().filter((one) => one.cardId === cardId);
  return mine.filter((one) => isHeld(one, mine));
}

/** How a closed card ended, unless it was put away. Null also while its words are on their way to a newer ask. */
function overOf(card: InboxCard, cards: readonly InboxCard[]): Over | null {
  if (card.status === 'open' || card.status === 'snoozed' || nextAskOf(card, cards)) return null;
  const ending = endingOf(card);
  return ending === 'put_away' ? null : ending;
}

/** What is over by these cards. What was kept with the words counts only for a card that is not among them. */
const overBy = (cards: readonly InboxCard[]): OverFor => (cardId, kept) => {
  const card = cards.find(({ id }) => id === cardId);
  return card ? overOf(card, cards) : kept?.as ?? null;
};

/** The parts of what nobody has got. With `cards`, those that still wait for the person: what is over took the rest along. */
function partsOn(cardId: string, cards?: readonly InboxCard[]) {
  const over: OverFor = cards ? overBy(cards) : () => null;
  const draft = draftOf(cardId);
  const staged = getStagedCardAttachments(cardId);
  return {
    draft: over(cardId, endIn(draft)) ? null : draft,
    staged: over(cardId, staged?.end) ? null : staged,
    // What the person had pressed Send for still waits after its question was settled in the conversation.
    messages: waitingOn(cardId).filter(({ end }) => over(cardId, end) !== 'at_source'),
  };
}

/** What a person wrote or attached for a card, open or not, that nobody has got. With `cards`, just what still waits for them. */
export function unsentOn(cardId: string, cards?: readonly InboxCard[]): Unsent | null {
  const { draft, staged, messages } = partsOn(cardId, cards);
  const { note, askChanged } = typedIn(draft);
  const texts = [note, ...messages.map((one) => typedIn(one.draft).note || one.text)].filter((text) => text.trim());
  const files = [...(staged?.files ?? []), ...messages.flatMap(({ id }) => filesOf(id))];
  if (texts.length === 0 && files.length === 0) return null;
  return {
    text: texts.join('\n\n'),
    files: files.map(({ name }) => name),
    mayHaveArrived: askChanged === 'reply' || messages.some((one) => one.mayHaveArrived),
  };
}

/** What the notice says when a person puts these cards away and something waits on them. */
export function leftBehind(cards: readonly InboxCard[]): string | undefined {
  const left = cards.flatMap(({ id }) => unsentOn(id) ?? []);
  if (left.length === 0) return undefined;
  return `What you ${left.some(({ text }) => text) ? 'wrote' : 'attached'} is kept under “Not sent”.`;
}

/** Throws that away. The function it returns brings it back. */
export function deleteUnsent(cardId: string, cards?: readonly InboxCard[]): () => void {
  const key = draftStorageKey(cardId);
  const { draft, staged, messages: waiting } = partsOn(cardId, cards);
  // As one, and newest first, so neither this window nor another sees a held message without the stopped one before it.
  const messages = asOne(() => {
    if (draft !== null) writeCardDraft(key, null);
    if (staged) setStagedCardAttachments(cardId, null);
    const takeable = waiting.filter((one) => !waiting.some((other) => other.ask === one.ask && underWay(other)));
    return takeable.reverse().flatMap(({ id }) => take(id)).reverse();
  });
  // Text that an earlier version kept shows again once nothing covers it.
  const left = draftOf(cardId);
  return () => asOne(() => {
    if (draft !== null && draftOf(cardId) === left) share(key, draft);
    if (staged && !getStagedCardAttachments(cardId)) setStagedCardAttachments(cardId, { ...staged, uploads: heardOf(staged.uploads) });
    for (const message of messages) putBack(message);
  });
}

/** Nobody heard how an upload went on whose file was attached nowhere, so it can be tried again. */
const heardOf = (uploads: Record<string, UploadState>): Record<string, UploadState> =>
  Object.fromEntries(Object.entries(uploads).map(([key, upload]) =>
    [key, upload.status === 'uploading' ? { status: 'error', message: 'The upload was stopped' } : upload]));

/** Whether `next` is a single edit of `prev` (typed, deleted, or overwritten at one spot), not unrelated late text. */
function isEditOf(prev: string, next: string): boolean {
  let start = 0;
  const limit = Math.min(prev.length, next.length);
  while (start < limit && prev[start] === next[start]) start += 1;
  let end = 0;
  while (end < limit - start && prev[prev.length - 1 - end] === next[next.length - 1 - end]) end += 1;
  return limit > 0 && (start + end >= limit || (limit >= 3 && start + end >= limit - 1));
}

function takeText(from: string, next: InboxCard): boolean {
  const rawFrom = draftOf(from);
  const { note, askChanged } = typedIn(rawFrom);
  if (note.trim()) {
    const carried = carriedIn(draftOf(next.id));
    const prev = carried[from];
    changeDraft(next, (current) => {
      // Another window can have been quicker.
      if (current.note === note || current.note.endsWith(`\n\n${note}`) || prev === note) return current;
      const mark = [askChanged, current.askChanged].some((one) => one === 'reply' || one === 'again') ? 'reply' : 'text';
      // A window that still showed the closed card open can write another keystroke to it; update the moved copy instead of doubling it.
      if (prev && isEditOf(prev, note)) {
        const at = current.note.lastIndexOf(prev);
        if (at !== -1) {
          return withNote(current, `${current.note.slice(0, at)}${note}${current.note.slice(at + prev.length)}`, mark);
        }
      }
      return withNote(current, current.note.trim() ? `${current.note}\n\n${note}` : note, mark);
    }, wordsAsked(next), { ...carriedIn(rawFrom), ...carried, [from]: note });
  }
  if (draftOf(from) === null) return false;
  writeCardDraft(draftStorageKey(from), null);
  return true;
}

function takeFiles(from: string, next: InboxCard): boolean {
  const staged = getStagedCardAttachments(from);
  if (!staged) return false;
  const there = getStagedCardAttachments(next.id);
  setStagedCardAttachments(next.id, {
    // The box says that they were attached for an earlier ask.
    ask: staged.files.length ? staged.ask : (there?.ask ?? staged.ask),
    files: [...new Map([...staged.files, ...(there?.files ?? [])].map((file) => [fileKey(file), file])).values()],
    uploads: { ...staged.uploads, ...there?.uploads },
    lane: there?.lane ?? staged.lane,
    missing: [...(there?.missing ?? []), ...(staged.missing ?? [])],
    group: groupOf(next),
  });
  setStagedCardAttachments(from, null);
  return true;
}

function takeMessages(from: string, next: InboxCard): boolean {
  const messages = waitingOn(from);
  if (messages.length === 0) return false;
  const title = cardToastRef(next).cardTitle ?? '';
  const group = groupOf(next);
  // Stop trailing held messages on their own while the group moves, so another window never sees one unheld on either card.
  const held = messages.filter((one) => !one.stopped);
  for (const { id } of held) change(id, (one) => ({ ...one, stopped: true }));
  for (const { id } of messages) change(id, (one) => ({ ...one, cardId: next.id, title, group: group ?? undefined, end: undefined }));
  const stillHeld = (one: Outgoing) =>
    outgoing().some((other) => other.cardId === next.id && other.id !== one.id && other.stopped && other.ask === one.ask && other.at < one.at);
  for (const { id } of held) change(id, (one) => (stillHeld(one) ? { ...one, stopped: undefined } : one));
  return true;
}

let following = false;
/**
 * Takes what waits on each card along to the one that took its place. Whether something went.
 *
 * It looks at how the cards stand and not at what changed, so it does not matter which window sees it first, or when.
 */
function follow(gaveWay: readonly { from: string; next: InboxCard }[]): boolean {
  // Each change it makes calls it again.
  if (following) return false;
  following = true;
  try {
    // As one, or a message would go out before the one that holds it back has come along.
    return asOne(() => {
      const holds = holding();
      let went = false;
      for (const { from, next } of gaveWay) {
        // While somebody speaks there, all of it waits for the words and then goes together.
        if (!holds.has(from) || awaitsWords(from)) continue;
        for (const take of [takeText, takeFiles, takeMessages]) went = take(from, next) || went;
      }
      return went;
    });
  } finally {
    following = false;
  }
}

const subscribeUnsent = (reader: (elsewhere?: boolean) => void): (() => void) => {
  const ends = [subscribeCardDrafts, subscribeStagedCards, subscribeOutgoing, subscribeDictation].map((subscribe) => subscribe(reader));
  return () => { for (const end of ends) end(); };
};

/** Whether any group is hidden in this snapshot. */
export const hasHiddenGroups = (scope?: GroupScope): boolean =>
  Boolean(
    scope?.contextVisibility &&
      (scope.contextVisibility.hiddenContextIds.length > 0 || scope.contextVisibility.contexts.some(({ hidden }) => hidden))
  );

/**
 * Keeps with what was written for a card how that card stands, for the day when `cards` no longer has it: whether it is
 * over, and its group.
 *
 * Syncs stored group metadata (`ci.draft.*`, `ci.staged.*`, `ci.message.*`) to `groupOf(card)` for every card present in
 * `cards`, so a card moved to another group (including while on Workstreams or Settings) does not carry a stale group.
 */
export function syncUnsentGroups(cards: readonly InboxCard[]): void {
  if (cards.length === 0) return;
  const held = new Set([...cardsWithDrafts(''), ...outgoing().map(({ cardId }) => cardId)]);
  if (held.size === 0) return;
  const byId = new Map(cards.map((card) => [card.id, card]));
  asOne(() => {
    for (const id of held) {
      if (isFinishedCard(id)) continue;
      const card = byId.get(id);
      if (!card) continue;
      const over = overOf(card, cards);
      syncCardGroupMetadata(id, groupOf(card), (kept) => endSeen(kept, over, card));
    }
    for (const message of outgoing()) {
      if (isFinishedCard(message.cardId)) continue;
      const card = byId.get(message.cardId);
      if (!card) continue;
      noteCard(message, groupOf(card) ?? undefined, endSeen(message.end, overOf(card, cards), card));
    }
  });
}

/**
 * Keeps that in step on every page. `cards` are the server's, also while this page still shows one of them open because the
 * person is at it. By `shown`, the cards as the page shows them, files hold a new version of the page back.
 */
export function useKeptEnds(cards?: readonly InboxCard[], shown?: readonly InboxCard[]): void {
  useLayoutEffect(() => (shown ? setOverHere(overBy(shown)) : undefined), [shown]);
  useLayoutEffect(() => {
    if (!cards) return;
    syncUnsentGroups(cards);
    // Words can still come to a card that is closed. Another window looks after its own, and two that changed one text at once would lose a letter.
    return subscribeUnsent((elsewhere) => { if (!elsewhere) syncUnsentGroups(cards); });
  }, [cards]);
}

/**
 * Resolves a stored group against the snapshot's groups: its current group ID (following moved groups and
 * pre-group workspace IDs), and whether it is hidden. A legacy groupless entry counts as hidden whenever any
 * group is hidden so nothing from a hidden group leaks or gets deleted.
 */
export function resolveUnsentGroup(group: string | null, scope?: GroupScope): { group: string | null; hidden: boolean } {
  if (group === null) return { group: null, hidden: hasHiddenGroups(scope) };
  if (!scope) return { group, hidden: false };
  const visibility = scope.contextVisibility;
  const resolved = groupByNow(readGroups(scope), group);
  if (resolved) {
    return {
      group: resolved.contextId,
      hidden: resolved.hidden || Boolean(visibility?.hiddenContextIds.includes(resolved.contextId)),
    };
  }
  const hidden = Boolean(
    visibility &&
      (visibility.hiddenContextIds.includes(group) || visibility.hiddenWorkspaceIds.includes(group))
  );
  return { group, hidden };
}

const storedGroupsOf = (cardId: string): string[] => [
  ...new Set(
    [
      groupIn(draftOf(cardId)),
      getStagedCardAttachments(cardId)?.group ?? null,
      ...outgoing().filter((one) => one.cardId === cardId).map((one) => one.group ?? null),
    ].filter((group): group is string => Boolean(group))
  ),
];

function storedGroupState(cardId: string, scope?: GroupScope): { group: string | null; hidden: boolean } {
  const stored = storedGroupsOf(cardId);
  if (stored.length === 0) return resolveUnsentGroup(null, scope);
  const resolved = stored.map((group) => resolveUnsentGroup(group, scope));
  return resolved.find(({ hidden }) => hidden) ?? resolved[0];
}

/** How long choices on a card put away in another window stay for Undo before localStorage clears them. */
const UNDO_WINDOW_MS = 60 * 60_000;

/** Lets what the person wrote follow the agent's asks while the Inbox is open. How often it went, for whoever draws it. */
export function useFollowAsks(cards: readonly InboxCard[], nowMs = Date.now(), scope?: GroupScope): number {
  const [times, drawAgain] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => {
    const gaveWay = cards.flatMap((card) => {
      const next = nextAskOf(card, cards);
      return next ? [{ from: card.id, next }] : [];
    });
    // The page shows the new card with the text in it at once, and never with an empty box before that.
    const look = () => { if (follow(gaveWay)) drawAgain(); };
    look();
    return subscribeUnsent(look);
  }, [cards]);
  useLayoutEffect(() => {
    // What nobody wrote or attached has no use on a closed card. A lane and the names of lost files would hold back a
    // new version of the page, and the browser would keep a choice for good.
    const known = new Map(cards.map((card) => [card.id, card]));
    for (const card of cards) {
      if ((card.status !== 'done' && card.status !== 'hidden') || isPutAway(card) || awaitsWords(card.id)) continue;
      if (getStagedCardAttachments(card.id)?.files.length === 0) setStagedCardAttachments(card.id, null);
      // A card the person put away in another window can still be undone there for a while, which brings its choices back.
      const resolvedAt = Date.parse(card.resolvedAt ?? '');
      if (putAwayByPerson(card) && Number.isFinite(resolvedAt) && nowMs - resolvedAt < UNDO_WINDOW_MS) continue;
      const draft = draftOf(card.id);
      if (draft !== null && !typedIn(draft).note.trim()) writeCardDraft(draftStorageKey(card.id), null);
    }
    // While any group is hidden, any card absent from snapshot.cards may live in (or have moved to) a hidden group, so
    // never delete missing-from-snapshot choice-only drafts until every group is visible again.
    if (cards.length === 0 || hasHiddenGroups(scope)) return;
    // Choice-only drafts whose cards have already left the snapshot can never be undone and would otherwise stay forever.
    for (const id of cardsWithInput()) {
      if (isFinishedCard(id) || known.has(id) || awaitsWords(id)) continue;
      if (storedGroupState(id, scope).hidden) continue;
      const draft = draftOf(id);
      if (draft !== null && !typedIn(draft).note.trim()) writeCardDraft(draftStorageKey(id), null);
    }
  }, [cards, nowMs, scope]);
  return times;
}

export interface NotSentCard extends Unsent {
  id: string;
  title: string;
  /** The resolved group this card stands in, or null when none is known. */
  group: string | null;
}

/**
 * What still waits for the person on cards that are closed, or that Dusk no longer has. Nothing does once a card is over
 * where it came from. The card that closed last comes first.
 */
export function notSentOn(cards: readonly InboxCard[], scope?: GroupScope): NotSentCard[] {
  const known = new Map(cards.map((card) => [card.id, card]));
  const closedAt = ({ id }: NotSentCard) => known.get(id)?.resolvedAt ?? '';
  const someHidden = hasHiddenGroups(scope);
  return [...holding()].flatMap((id) => {
    const card = known.get(id);
    // An open card shows it in its box, and a snoozed one will. What has a newer ask goes there right now.
    if (card && (card.status === 'open' || card.status === 'snoozed' || nextAskOf(card, cards))) return [];
    // While any group is hidden, a card absent from snapshot.cards is unverified (it may belong to, or have moved into,
    // a hidden group), so never display missing-from-snapshot entries under "Not sent".
    if (!card && someHidden) return [];
    const state = card ? { group: groupOf(card), hidden: false } : storedGroupState(id, scope);
    if (state.hidden) return [];
    const unsent = unsentOn(id, cards);
    const title = card ? cardSource(card) : titleIn(draftOf(id)) || waitingOn(id)[0]?.title;
    return unsent ? [{ ...unsent, id, group: state.group, title: title || 'A card that is no longer here' }] : [];
  }).sort((a, b) => closedAt(b).localeCompare(closedAt(a)));
}

/** The same, as long as none of it changes. What is typed on an open card draws nothing anew. */
export function useNotSent(cards: readonly InboxCard[], scope?: GroupScope): NotSentCard[] {
  const read = useCallback(() => JSON.stringify(notSentOn(cards, scope)), [cards, scope]);
  const found = useSyncExternalStore(subscribeUnsent, read, read);
  return useMemo(() => JSON.parse(found) as NotSentCard[], [found]);
}
