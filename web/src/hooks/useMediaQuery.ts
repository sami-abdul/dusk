import { useCallback, useSyncExternalStore } from 'react';

const canMatch = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';

/** Whether the window fits a media query. Known from the first drawing on, so nothing jumps afterwards. */
export function useMediaQuery(query: string): boolean {
  const read = () => canMatch() && window.matchMedia(query).matches;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!canMatch()) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query]
  );
  return useSyncExternalStore(subscribe, read, read);
}

/** Whether a finger works the page. `touch.css` asks the same. */
export const useFinger = (): boolean => useMediaQuery('(pointer: coarse)');
