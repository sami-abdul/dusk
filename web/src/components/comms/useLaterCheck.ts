import { useCallback, useEffect, useRef } from 'react';
import { ApiError } from '@/lib/api';
import { commsApi, type LaterCheck } from '@/lib/comms-api';
import type { CommsItem } from '@/lib/types';

/** How long a press waits for an answer that is still on its way. */
export const CHECK_WAIT_MS = 3_000;

/** Null when this server cannot be asked, so nothing is claimed. */
async function ask(itemId: string): Promise<LaterCheck | null> {
  try {
    return await commsApi.laterActivity(itemId);
  } catch (error) {
    // "Not found" says that the route does not exist, in the spelling of this server or of its framework
    if (error instanceof ApiError && error.status === 404) return error.message.toLowerCase() === 'not found' ? null : { state: 'gone' };
    return { state: 'unknown' };
  }
}

/**
 * Whether something came after a draft in its thread, asked before Copy puts its text on the
 * clipboard. The answer is fetched when the draft opens, when the window gets focus and when the
 * data changes, so a press rarely waits for it.
 */
export function useLaterCheck(item: CommsItem, stamp: string): {
  /** The kept answer. Undefined while it is not here yet. */
  kept: () => LaterCheck | null | undefined;
  /** The answer, waited for at most three seconds. */
  answer: () => Promise<LaterCheck | null>;
} {
  const kept = useRef<LaterCheck | null | undefined>(undefined);
  const running = useRef<Promise<LaterCheck | null> | null>(null);
  const { id, threadId } = item;

  const refresh = useCallback(() => {
    if (!threadId) {
      kept.current = { state: 'clear' };
      return Promise.resolve<LaterCheck | null>(kept.current);
    }
    if (running.current) return running.current;
    const next = ask(id).then((answer) => {
      kept.current = answer;
      if (running.current === next) running.current = null;
      return answer;
    });
    running.current = next;
    return next;
  }, [id, threadId]);

  useEffect(() => {
    void refresh();
  }, [refresh, stamp]);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  return {
    kept: useCallback(() => (running.current ? undefined : kept.current), []),
    answer: useCallback(async () => {
      if (!running.current && kept.current !== undefined) return kept.current;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<LaterCheck>((resolve) => {
        timer = setTimeout(() => resolve({ state: 'unknown' }), CHECK_WAIT_MS);
      });
      try {
        return await Promise.race([refresh(), late]);
      } finally {
        clearTimeout(timer);
      }
    }, [refresh]),
  };
}

/** What Copy does with an answer: copies, copies and says that nobody could check, or asks first. */
export function copyDecision(check: LaterCheck | null): 'copy' | 'copy_unchecked' | 'ask' {
  if (check === null || check.state === 'clear') return 'copy';
  return check.state === 'unknown' ? 'copy_unchecked' : 'ask';
}

export class CopyHeld extends Error {
  constructor(readonly check: LaterCheck) {
    super('Asked first');
  }
}

/**
 * Puts text on the clipboard after an answer that may still be on its way. A browser allows the
 * clipboard only right after a press, so the text goes in as a promise where that is possible.
 */
export async function copyAfter(
  text: string,
  answer: Promise<LaterCheck | null>,
  clipboard: Pick<Clipboard, 'writeText'> & Partial<Pick<Clipboard, 'write'>> = navigator.clipboard
): Promise<'copy' | 'copy_unchecked'> {
  let decided: 'copy' | 'copy_unchecked' = 'copy';
  const allowed = answer.then((check) => {
    const decision = copyDecision(check);
    if (decision === 'ask') throw new CopyHeld(check!);
    decided = decision;
    return text;
  });
  if (typeof ClipboardItem === 'function' && clipboard.write) {
    try {
      await clipboard.write([new ClipboardItem({ 'text/plain': allowed.then((value) => new Blob([value], { type: 'text/plain' })) })]);
      await allowed;
      return decided;
    } catch (error) {
      // The answer said to ask first, or this browser takes no promise: then write it plainly
      await allowed;
      if (error instanceof CopyHeld) throw error;
    }
  }
  await clipboard.writeText(await allowed);
  return decided;
}
