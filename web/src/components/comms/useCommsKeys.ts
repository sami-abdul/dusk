import { useEffect, useRef, type RefObject } from 'react';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import { ensureShortcutGuardInstalled, isShortcutSuppressedAfterInvoluntaryBlur, modalDialogOpen } from '@/lib/shortcut-guard';

/** Where the arrow keys scroll or move something of their own. */
const OWN_ARROWS = '[role="region"], [role="toolbar"], [role="tablist"], [role="slider"], [data-about]';

export interface CommsKeys {
  /** Opens the person above or below. Null while only the list shows, where the keys move along the rows. */
  step: ((by: 1 | -1) => void) | null;
  /** Dismisses what waits on the operator. Returns false when nothing open or focused waits. */
  dismiss?: (() => boolean | void) | null;
  listRef: RefObject<HTMLElement | null>;
  detailRef: RefObject<HTMLElement | null>;
}

/** J and K or the arrows walk through the people, E dismisses what waits, R or / goes to the field, Escape leaves it. */
export function useCommsKeys(keys: CommsKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    ensureShortcutGuardInstalled();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainKey(event) || event.shiftKey) return;
      const { step, dismiss, listRef, detailRef } = latest.current;
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === 'Escape' && target?.matches('[data-composer-field]')) {
        event.preventDefault();
        (target as HTMLElement).blur();
        return;
      }
      if (isTypingTarget(event.target) || isOverlayTarget(event.target) || modalDialogOpen()) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      const key = event.key.toLowerCase();
      if (key === 'e' && dismiss) {
        if (event.repeat) {
          event.preventDefault();
          return;
        }
        if (dismiss() !== false) event.preventDefault();
        return;
      }
      if (key === 'r' || key === '/') {
        const field = detailRef.current?.querySelector<HTMLElement>('[data-composer-field]');
        if (!field) return;
        event.preventDefault();
        field.focus();
        return;
      }
      const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
      if (arrow && target?.closest(OWN_ARROWS)) return;
      const by = key === 'j' || event.key === 'ArrowDown' ? 1 : key === 'k' || event.key === 'ArrowUp' ? -1 : 0;
      if (by === 0) return;
      event.preventDefault();
      if (step) return step(by);
      const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-comms-row]') ?? [])];
      const at = rows.indexOf(document.activeElement as HTMLElement);
      rows[at < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + by))]?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
