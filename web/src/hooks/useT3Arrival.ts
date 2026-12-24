import { useEffect } from 'react';
import { BRAND, type T3Health } from '@dusk/shared';
import { toast } from '@/components/liquid-glass/glass-toast';

/** Set while this browser has seen the computer without a T3, also after a reload. */
const KEY = 'command-inbox-no-t3-yet';

function remember(without: boolean): boolean {
  try {
    const had = window.localStorage.getItem(KEY) !== null;
    if (without) window.localStorage.setItem(KEY, '1');
    else window.localStorage.removeItem(KEY);
    return had;
  } catch {
    // A browser that keeps nothing says nothing either.
    return false;
  }
}

/**
 * Says once that T3 is connected on a computer that had none when this browser looked before. The server connects it by
 * itself, so nobody pressed anything. Setup shows it in its own words, so while that is open nothing is said.
 */
export function useT3Arrival(t3: T3Health | undefined, inSetup: boolean) {
  const without = t3?.state === 'absent';
  const here = t3?.machines.some(({ thisDevice, state }) => thisDevice && state === 'connected') ?? false;
  useEffect(() => {
    if (without) remember(true);
    else if (here && remember(false) && !inSetup) {
      toast.success('T3 Code is connected', { description: `${BRAND.name} shows what your agents need from you from now on.` });
    }
  }, [without, here, inSetup]);
}
