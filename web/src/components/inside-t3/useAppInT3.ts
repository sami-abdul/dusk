import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isInsideT3, onT3Press, tellCount, tellPlaces, type T3Place, type T3Press } from '@/lib/inside-t3';
import { copyClosedLinks } from './closed-links';
import { saveOwnFiles } from './own-files';

/** After this long without the server its number is old. A restart is over before that. */
const LOST_MS = 30_000;

/**
 * Tells T3's window what waits and which pages there are, and does what a person presses there. `places` is null while the
 * page has none to show, such as before the sign-in. A press that comes that early waits, since T3 can open this page with it.
 */
export function useAppInT3({ count, away, places, onPress }: { count: number; away: boolean; places: T3Place[] | null; onPress: (press: T3Press) => void }): void {
  const ready = places !== null;
  const early = useRef<T3Press | null>(null);
  const now = useRef({ ready, onPress });
  useLayoutEffect(() => { now.current = { ready, onPress }; });

  useEffect(() => (isInsideT3() ? copyClosedLinks() : undefined), []);
  useEffect(() => (isInsideT3() ? saveOwnFiles() : undefined), []);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (!away || !isInsideT3()) return;
    const timer = setTimeout(() => setLost(true), LOST_MS);
    return () => {
      clearTimeout(timer);
      setLost(false);
    };
  }, [away]);
  // T3's window cannot see that the server is gone, and would show the number for ever.
  useEffect(() => tellCount(ready && !lost ? count : 0), [ready, lost, count]);
  // It says so only when one of them changed.
  useEffect(() => tellPlaces(places?.map(({ id, name, count: open, here }) => ({ id, name, count: open, here })) ?? []));

  useEffect(() => (isInsideT3() ? onT3Press((press) => {
    if (now.current.ready) now.current.onPress(press);
    else early.current = press;
  }) : undefined), []);
  useEffect(() => {
    const press = early.current;
    if (!ready || !press) return;
    early.current = null;
    now.current.onPress(press);
  }, [ready]);
}
