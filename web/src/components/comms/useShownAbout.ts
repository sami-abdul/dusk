import type { CommsAbout } from '@dusk/shared';
import { useEffect, useMemo, useState } from 'react';
import { aboutFromPage, withClosedDraft } from '@/lib/comms-about';
import { isClosedDraft } from '@/lib/comms-people';
import { useCommsAbout, type AboutRead } from './useCommsAbout';
import type { OpenView } from './useOpenConversation';

/** A quick answer takes the place of nothing, so walking through people does not flicker. */
const GRACE_MS = 400;

/** Changes with everything that can change what is known about them. */
const stampOf = ({ person, status }: OpenView, synced: string) =>
  [
    synced, status, person.next, person.lastActivityAt,
    ...person.conversations.map((entry) => `${entry.itemId}=${isClosedDraft(entry) ? 'closed' : entry.next}`),
  ].join('|');

/**
 * What the panel shows of the open person: the server's answer, or what the page knows when that
 * takes long, fails or does not exist. Null for the short moment before either.
 */
export function useShownAbout(view: OpenView | null, synced: string): Omit<AboutRead, 'about'> & {
  about: CommsAbout | null;
  /** Whether `about` is the server's answer. */
  answered: boolean;
} {
  const personId = view?.person.id ?? null;
  const { about, state, retry } = useCommsAbout(personId, view ? stampOf(view, synced) : synced);
  const waits = about === null && state === 'loading';
  const [late, setLate] = useState<string | null>(null);
  useEffect(() => {
    if (!waits || !personId) return;
    const timer = setTimeout(() => setLate(personId), GRACE_MS);
    return () => clearTimeout(timer);
  }, [waits, personId]);
  const own = useMemo(() => (view ? aboutFromPage(view.person, view.threads, view.status) : null), [view]);
  const known = about ?? (waits && late !== personId ? null : own);
  const shown = useMemo(() => (known && view?.status === 'open' ? withClosedDraft(known, view.person) : known), [known, view]);
  return { about: shown, state, answered: about !== null, retry };
}
