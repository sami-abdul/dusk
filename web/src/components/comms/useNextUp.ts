import { useCallback, useEffect, useMemo, useRef } from 'react';
import { nextToAnswer, type CommsPerson, type PersonHit } from '@/lib/comms-people';
import { useThenNext } from './ThenNext';

/** The slider shows that it worked before the next person takes its place. */
const MOVE_ON_MS = 450;

/**
 * Who needs an answer after the open person, and whether they open after a send. `goOn` runs only
 * after the server confirmed, and opens the person the choice named at that moment. Someone who
 * moved on already stays where they are.
 */
export function useNextUp({ hits, openPersonId, lastPlace, inNeedsYou, onOpen }: {
  hits: readonly PersonHit[];
  openPersonId: string | null;
  lastPlace: number;
  inNeedsYou: ReadonlySet<string>;
  onOpen: (person: CommsPerson) => void;
}): { next: CommsPerson | null; thenNext: boolean; setThenNext: (on: boolean) => void; goOn: () => void } {
  const next = useMemo(() => nextToAnswer(hits, openPersonId, lastPlace, inNeedsYou), [hits, openPersonId, lastPlace, inNeedsYou]);
  const [thenNext, setThenNext] = useThenNext();
  const now = useRef(openPersonId);
  now.current = openPersonId;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const goOn = useCallback(() => {
    if (!thenNext || !next || !openPersonId) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => now.current === openPersonId && onOpen(next), MOVE_ON_MS);
  }, [thenNext, next, openPersonId, onOpen]);
  return { next, thenNext, setThenNext, goOn };
}
