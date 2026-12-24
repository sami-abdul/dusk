import { useEffect, useRef } from 'react';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import { isShortcutSuppressedAfterInvoluntaryBlur } from '@/lib/shortcut-guard';

/**
 * Single keys that act on the open card, such as E for Done, unless a text field, a menu or a dialog has the keyboard.
 * A key that is held down acts once: the card it was pressed for goes, and the next one opens under the same key.
 */
export function useCardKeys(on: boolean, keys: Record<string, () => void>): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (!on) return;
    const onKey = (event: KeyboardEvent) => {
      const act = latest.current[event.key.toLowerCase()];
      if (!act || event.defaultPrevented || !isPlainKey(event) || event.shiftKey) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur() || isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      event.preventDefault();
      if (!event.repeat) act();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on]);
}
