import { useEffect, useRef } from 'react';
import { cardKeysClaimed, isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import { ensureShortcutGuardInstalled, isShortcutSuppressedAfterInvoluntaryBlur, modalDialogOpen } from '@/lib/shortcut-guard';

/** Where the arrow keys scroll or move something of their own. */
const OWN_ARROWS = '[role="tablist"], [role="slider"], [data-work-side]';

/** What a letter does with the workstream or the group that is chosen. A goes into the first question that waits there. */
const LETTERS = { a: 'answer', r: 'rename', c: 'context', p: 'pin', g: 'move', m: 'merge', d: 'dismiss' } as const;
export type WorkLetter = (typeof LETTERS)[keyof typeof LETTERS];

export interface WorkKeys {
  /** Goes to the workstream above or below. */
  step: (by: 1 | -1) => void;
  search: () => void;
  /** Shows the tasks of the chosen one, or folds them. False when there is nothing to show or fold. */
  fold: (open: boolean) => boolean;
  /** Closes what lies on top. False when nothing does. */
  escape: () => boolean;
  /** False when there is nothing that it could change. */
  change: (letter: WorkLetter) => boolean;
  /** Takes the last change back. False when there is none. */
  undo: () => boolean;
}

/**
 * J and K or the arrows walk through the list, → unfolds a row and ← folds it, / goes to the search, Escape closes
 * what is open. A letter changes the chosen one, and ⌘Z takes the last change back. While the person is in a question
 * that is answered here, its own keys count, and Escape leaves it.
 */
export function useWorkKeys(keys: WorkKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    ensureShortcutGuardInstalled();
    const elsewhere = ({ target }: KeyboardEvent) => isTypingTarget(target) || isOverlayTarget(target) || modalDialogOpen();
    // On the way down, before the app itself takes back a card with the same press
    const onUndo = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.shiftKey || event.altKey || event.isComposing) return;
      const wantUndo = event.key.toLowerCase() === 'z' && (event.metaKey || event.ctrlKey || cardKeysClaimed());
      if (!wantUndo || elsewhere(event)) return;
      // Somebody whose field went away meant their own words
      if (isShortcutSuppressedAfterInvoluntaryBlur()) return;
      if (latest.current.undo()) event.preventDefault();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainKey(event) || event.shiftKey || elsewhere(event)) return;
      const { step, search, fold, escape, change } = latest.current;
      if (event.key === 'Escape') {
        if (escape()) event.preventDefault();
        return;
      }
      if (cardKeysClaimed() || isShortcutSuppressedAfterInvoluntaryBlur()) return;
      // Enter on a name shows it, and where a question waits it goes right into that
      if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('.work-name, .work-group-name')) {
        if (!event.repeat && change('answer')) event.preventDefault();
        return;
      }
      const key = event.key.toLowerCase();
      if (key === '/') {
        event.preventDefault();
        search();
        return;
      }
      if (key in LETTERS) {
        // A key that is held down would open a menu and press what stands in it
        if (!event.repeat && change(LETTERS[key as keyof typeof LETTERS])) event.preventDefault();
        return;
      }
      if (event.key.startsWith('Arrow') && event.target instanceof Element && event.target.closest(OWN_ARROWS)) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        if (fold(event.key === 'ArrowRight')) event.preventDefault();
        return;
      }
      const by = key === 'j' || event.key === 'ArrowDown' ? 1 : key === 'k' || event.key === 'ArrowUp' ? -1 : 0;
      if (by === 0) return;
      event.preventDefault();
      step(by);
    };
    window.addEventListener('keydown', onUndo, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onUndo, true);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
}
