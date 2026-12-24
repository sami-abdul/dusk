import { findCommsPerson } from '@dusk/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildThreads,
  findAgain,
  isArchived,
  threadItemId,
  threadItemIds,
  threadToOpen,
  threadsIn,
  threadWith,
  type ChannelFilter,
  type CommsPerson,
  type CommsThread,
  type PeopleDirectory,
  type PeopleTab,
  type PersonHit,
} from '@/lib/comms-people';
import type { CommsItem } from '@/lib/types';

/** What stays open while data comes and goes. */
interface Held {
  /** The `CommsItem.id` a card, a link or the saved selection names. */
  itemId: string;
  personId: string;
  threadKey: string;
}

export interface OpenView {
  person: CommsPerson;
  threads: CommsThread[];
  thread: CommsThread;
  /** `gone`: the server has the conversation no more, so this is how it last looked. */
  status: 'open' | 'archived' | 'gone';
}

const heldOf = (person: CommsPerson, thread: CommsThread, itemId: string): Held =>
  ({ itemId, personId: person.id, threadKey: thread.key });

/** Finds the held conversation in new data. It never settles for another person. `last` is how it stood until now. */
function resolve(held: Held, everyone: readonly CommsPerson[], items: ReadonlyMap<string, CommsItem>, last: OpenView | null): OpenView | null {
  const person = findCommsPerson(everyone, held.itemId)?.person ??
    everyone.find(({ id }) => id === held.personId) ??
    (last ? findAgain(everyone, last.person) : null);
  if (!person) return null;
  const threads = buildThreads(person, items, last?.person.id === person.id && last.thread.key === held.threadKey ? last.thread : null);
  const thread = threads.find(({ key }) => key === held.threadKey) ?? threadWith(threads, held.itemId) ??
    threads.find(({ key }) => key === last?.thread.key) ?? threadToOpen(threads, 'all');
  if (!thread) return null;
  const conversations = [...thread.entries, ...thread.drafts, ...(thread.sent ? [thread.sent] : [])];
  const archived = conversations.every(({ conversation }) => isArchived(conversation, items));
  return { person, threads, thread, status: archived ? 'archived' : 'open' };
}

export interface OpenConversationOptions {
  directory: PeopleDirectory;
  /** The snapshot's conversations and the ones read by ID. */
  items: ReadonlyMap<string, CommsItem>;
  hits: readonly PersonHit[];
  tab: PeopleTab;
  channel: ChannelFilter;
  selectedId: string | null;
  onSelectId: (itemId: string | null) => void;
  /** With room for two columns the first person is open before anybody picked one. */
  openFirst: boolean;
}

/**
 * Which conversation is open. It is picked by a press, a key, a card or a link, and stays open while
 * data arrives: new messages, a new order of the list or a closed conversation never swap it for
 * another. The first one of the list opens without a choice, and is held like any other.
 */
export function useOpenConversation({
  directory, items, hits, tab, channel, selectedId, onSelectId, openFirst,
}: OpenConversationOptions) {
  const { everyone, group } = directory;
  const lastView = useRef<OpenView | null>(null);
  const lastHeld = useRef<Held | null>(null);

  const heldFromHit = useCallback(
    (hit: PersonHit, from: PeopleTab = tab, on: ChannelFilter = channel): Held | null => {
      const threads = buildThreads(hit.person, items);
      const found = hit.found ? threadWith(threads, hit.found.itemId) : null;
      const thread = found ?? threadToOpen(threadsIn(group, hit.person, threads), from, on);
      if (!thread) return null;
      return heldOf(hit.person, thread, found && hit.found ? hit.found.itemId : threadItemId(thread, from));
    },
    [items, tab, channel, group]
  );
  const heldFromItem = useCallback(
    (itemId: string): Held | null => {
      const found = findCommsPerson(everyone, itemId);
      if (!found) return null;
      const open = lastView.current;
      const threads = buildThreads(found.person, items, open?.person.id === found.person.id ? open.thread : null);
      const thread = threadWith(threads, itemId) ?? threadToOpen(threads, 'all');
      return thread ? heldOf(found.person, thread, itemId) : null;
    },
    [everyone, items]
  );

  const [held, setHeld] = useState<Held | null>(
    () => (selectedId ? heldFromItem(selectedId) : null) ?? (openFirst && hits[0] ? heldFromHit(hits[0]) : null)
  );
  // The choice the app remembers. The first person is not one until the operator touches them.
  const reported = useRef(held?.itemId === selectedId ? selectedId : null);
  const adopted = useRef(selectedId);
  // The app picked another one: a card, or a result of the search over everything
  useEffect(() => {
    if (adopted.current === selectedId) return;
    adopted.current = selectedId;
    if (!selectedId || selectedId === reported.current) return;
    const next = heldFromItem(selectedId);
    if (!next) return;
    reported.current = selectedId;
    setHeld(next);
  }, [selectedId, heldFromItem]);
  const report = useCallback(
    (itemId: string | null) => {
      if (reported.current === itemId) return;
      reported.current = itemId;
      onSelectId(itemId);
    },
    [onSelectId]
  );

  const view = useMemo<OpenView | null>(() => {
    if (!held) return null;
    const before = lastView.current;
    const last = lastHeld.current === held || before?.person.id === held.personId ? before : null;
    return resolve(held, everyone, items, last) ?? (last && { ...last, status: 'gone' });
  }, [held, everyone, items]);
  lastView.current = view;
  lastHeld.current = held;

  // Nothing is open and there is room: open the first person, then hold them.
  const first = hits[0] ?? null;
  useEffect(() => {
    if (!openFirst || view || !first) return;
    const next = heldFromHit(first);
    if (next) setHeld(next);
  }, [openFirst, view, first, heldFromHit]);

  const place = view ? hits.findIndex(({ person }) => person.id === view.person.id) : -1;
  // Someone who was answered leaves the list. The walk goes on from where they stood.
  const lastPlace = useRef(0);
  if (place >= 0) lastPlace.current = place;

  const openHit = useCallback(
    (hit: PersonHit) => {
      const next = heldFromHit(hit);
      if (!next) return;
      setHeld(next);
      report(next.itemId);
    },
    [heldFromHit, report]
  );
  const openPerson = useCallback((person: CommsPerson) => openHit({ person, found: null }), [openHit]);
  /** False when nothing on the server has this ID. */
  const openItem = useCallback(
    (itemId: string): boolean => {
      const next = heldFromItem(itemId);
      if (!next) return false;
      setHeld(next);
      report(itemId);
      return true;
    },
    [heldFromItem, report]
  );
  const openThread = useCallback(
    (thread: CommsThread) => {
      if (!view) return;
      const next = heldOf(view.person, thread, threadItemId(thread));
      setHeld(next);
      report(next.itemId);
    },
    [view, report]
  );
  /**
   * After another tab, channel or group was picked: keeps the person when they are in the list,
   * and turns to the conversation that puts them there.
   */
  const settleIn = useCallback(
    (list: readonly PersonHit[], from: PeopleTab, on: ChannelFilter) => {
      const same = view && list.find(({ person }) => person.id === view.person.id);
      if (same) {
        const { channelGroup, drafts, next } = view.thread;
        const fits = (on === 'all' || channelGroup === on) && threadsIn(group, view.person, view.threads).includes(view.thread) &&
          (from === 'all' || (from === 'drafts' ? drafts.length > 0 : next === 'you'));
        const turned = fits ? null : heldFromHit(same, from, on);
        if (!turned) return;
        setHeld(turned);
        if (reported.current) report(turned.itemId);
        return;
      }
      setHeld(openFirst && list[0] ? heldFromHit(list[0], from, on) : null);
      report(null);
    },
    [view, group, openFirst, heldFromHit, report]
  );
  const close = useCallback(() => {
    setHeld(null);
    report(null);
  }, [report]);
  /** The `CommsItem.id` that stands for what is open. */
  const itemId = !view || !held ? null : threadItemIds(view.thread).includes(held.itemId) ? held.itemId : threadItemId(view.thread);
  /** A touch or focus inside the conversation makes it the operator's choice. */
  const pin = useCallback(() => {
    if (itemId && !reported.current) report(itemId);
  }, [itemId, report]);

  const step = useCallback(
    (by: 1 | -1) => {
      const at = place >= 0 ? place + by : by > 0 ? lastPlace.current : lastPlace.current - 1;
      const hit = hits[at];
      if (hit) openHit(hit);
    },
    [hits, place, openHit]
  );
  const canStep = {
    next: hits.length > 0 && (place >= 0 ? place < hits.length - 1 : lastPlace.current < hits.length),
    prev: hits.length > 0 && (place >= 0 ? place > 0 : lastPlace.current > 0),
  };

  return { view, itemId, place, lastPlace: lastPlace.current, canStep, openHit, openPerson, openItem, openThread, settleIn, close, pin, step };
}
