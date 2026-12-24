import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { commsApi } from '@/lib/comms-api';
import { withOlder, type CommsPerson } from '@/lib/comms-people';
import type { CommsItem } from '@/lib/types';
import type { ReadState } from './useStoredItems';

/** What the server says about one conversation. `failed`: it did not answer. */
export type AskedAnswer = { item: CommsItem; person: CommsPerson | null } | 'gone' | 'failed';

interface Whole {
  person: CommsPerson;
  /** They were on the list when this was read. Without that they are here only because someone asked for them. */
  listed: boolean;
}

/** Changes when something new came in or was put away, so the older part is read again. */
const stampOf = ({ lastActivityAt, conversations, olderConversations }: CommsPerson) =>
  `${lastActivityAt}:${conversations.length}:${conversations.filter(({ archived }) => archived).length}:${olderConversations ?? 0}`;

/**
 * Everyone the snapshot lists, with the older conversations of those that were opened. The snapshot
 * carries only the newest conversations of a person, and not everybody who ever wrote.
 */
export function useWholePeople(listed: readonly CommsPerson[]): {
  everyone: readonly CommsPerson[];
  /** Reads what is missing of a person. Call it whenever they change. */
  readAll: (person: CommsPerson) => void;
  stateOf: (person: CommsPerson) => ReadState;
  retry: () => void;
  /** Reads the older part of whoever is open again. */
  readAgain: () => void;
  /** Asks the server for a conversation the page does not know. Its person joins `everyone`. */
  ask: (itemId: string) => Promise<AskedAnswer>;
} {
  const [whole, setWhole] = useState<ReadonlyMap<string, Whole>>(() => new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const asked = useRef(new Map<string, string>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const latest = useRef(listed);
  latest.current = listed;

  const everyone = useMemo(() => {
    if (whole.size === 0) return listed;
    const rest = new Map(whole);
    const all = listed.map((person) => {
      const read = whole.get(person.id);
      rest.delete(person.id);
      return read ? withOlder(person, read.person.conversations) : person;
    });
    for (const { person, listed: wasListed } of rest.values()) if (!wasListed) all.push(person);
    return all;
  }, [listed, whole]);

  const ask = useCallback(async (id: string): Promise<AskedAnswer> => {
    try {
      const { item, person } = await commsApi.item(id);
      if (person && alive.current) {
        const isListed = latest.current.some((entry) => entry.id === person.id);
        setWhole((prev) => new Map(prev).set(person.id, { person, listed: isListed }));
      }
      return { item, person };
    } catch (error) {
      return error instanceof ApiError && error.status === 404 ? 'gone' : 'failed';
    }
  }, []);

  const readAll = useCallback(
    (shown: CommsPerson) => {
      // With their older part read, nobody has one any more. The list still says that there is one
      const person = latest.current.find(({ id }) => id === shown.id) ?? shown;
      if (!person.olderConversations || failed.has(person.id)) return;
      const stamp = stampOf(person);
      if (asked.current.get(person.id) === stamp) return;
      asked.current.set(person.id, stamp);
      const readBefore = whole.has(person.id);
      void ask(person.id).then((answer) => {
        if (answer !== 'failed') return;
        asked.current.delete(person.id);
        // What was read before still shows, and the next change asks again
        if (alive.current && !readBefore) setFailed((prev) => new Set(prev).add(person.id));
      });
    },
    [ask, failed, whole]
  );
  const stateOf = useCallback(
    (person: CommsPerson): ReadState =>
      !person.olderConversations ? 'ready' : failed.has(person.id) ? 'failed' : whole.has(person.id) ? 'ready' : 'loading',
    [failed, whole]
  );
  const retry = useCallback(() => setFailed(new Set()), []);
  useAgainWhenBack([...failed], retry);
  const readAgain = useCallback(() => asked.current.clear(), []);

  return { everyone, readAll, stateOf, retry, readAgain, ask };
}
