import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND, type AboutResponse } from '@dusk/shared';
import { toast } from '@/components/liquid-glass/glass-toast';
import { apiFetch } from './api';
import { awayNow, useAgainWhenBack, useAway } from './away';
import { hasUnsentWork } from './chunk-recovery';
import { isChanging, reach } from './reach';

/**
 * Keeps an open page at the version that runs.
 *
 * After an update the page on the screen is still the one of the version before, and the server may no
 * longer know what it asks for. The page finds that out when Dusk is back, and loads itself anew as soon
 * as that takes nothing from anybody. Until then the line on top has a button for it.
 */

/** After this long without a press or a key nobody is in the middle of something, and no notice offers "Undo" any more. */
export const PAUSE_MS = 30_000;
const LOOK_EVERY_MS = 1_000;
/** A question that got no answer is asked again after this long. */
const ASK_AGAIN_MS = 5_000;

/** The file this page was loaded anew for. It stays until the new page has seen that it is made of it. */
const TAKEN_KEY = 'ci.page-taken';

function takenFor(): string | null {
  try {
    return window.sessionStorage.getItem(TAKEN_KEY);
  } catch {
    return null;
  }
}

/** False where the browser keeps nothing. Then nothing would keep the page from loading itself anew again and again. */
function take(file: string): boolean {
  try {
    window.sessionStorage.setItem(TAKEN_KEY, file);
    return true;
  } catch {
    return false;
  }
}

/** The first file of the page that Dusk gives out now which this page does not have. The build puts a hash of each file in its name. */
async function newerFile(): Promise<string | null> {
  const answer = await reach('/', { cache: 'no-store' });
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
  const given = await answer.text();
  const own = new Set(Array.from(document.querySelectorAll('script[src], link[href]'), (el) => el.getAttribute('src') ?? el.getAttribute('href')));
  return given.match(/\/assets\/[^"]+\.(?:js|css)/g)?.find((file) => !own.has(file)) ?? null;
}

/** Every way to have a window or a menu open, but for the chat with the maintenance agent: the new page finds that as it was. */
const WINDOWS = '[role="dialog"]:not([data-maintenance-chat]), [role="menu"], [role="listbox"], dialog[open]';
/** A field for words. What a person ticks or picks is done with the press, and a time saves itself. */
const WORDS = ':read-write:not([type="time"])';
const TOUCHES = ['pointerdown', 'touchmove', 'wheel', 'keydown'] as const;
const WRITES = ['beforeinput', 'input'] as const;

let touchedAt = 0;
/** The fields somebody wrote in, with what each of them held before, as long as they are on the page. */
const written = new Map<HTMLInputElement, string>();

const touch = () => { touchedAt = Date.now(); };
const write = ({ type, target }: Event) => {
  const field = target as HTMLInputElement;
  for (const one of written.keys()) if (!one.isConnected) written.delete(one);
  // What a browser fills in by itself is told only once it is there.
  if (field.matches(WORDS) && !written.has(field)) written.set(field, type === 'beforeinput' ? field.value : '');
};

/** Whether somebody is in the middle of something that ends when the page is loaded anew. */
const isInUse = (): boolean =>
  Date.now() - touchedAt < PAUSE_MS || document.activeElement?.matches(WORDS) || hasUnsentWork() || isChanging() ||
  [...written].some(([field, before]) => field.isConnected && !['', before].includes(field.value)) || document.querySelector(WINDOWS) !== null;

async function sayVersion(): Promise<void> {
  const about = await apiFetch<AboutResponse>('/api/about').catch(() => null);
  toast.success(`${BRAND.name} runs ${about?.version ? `version ${about.version.name}` : 'another version'} now`);
}

/**
 * Loads the page anew after an update. `busy` says that a view holds something that would end with it, such
 * as a selection, `refused` that Dusk does not let this browser in now, and `address` leads back to what is
 * on the screen. Gives a function that does it at once while the page is from another version than the one
 * that runs, and null otherwise or while nothing runs.
 */
export function useNewestPage(busy: boolean, refused: boolean, address: () => string): (() => void) | null {
  const [newer, setNewer] = useState<string | null>(null);
  const isAway = useAway() !== null;
  const now = useRef({ busy, address });
  now.current = { busy, address };

  // It looks each time Dusk is back, and once after it was loaded anew.
  const [looks, setLooks] = useState(() => (takenFor() === null ? 0 : 1));
  const lookAgain = () => setLooks((count) => count + 1);
  useAgainWhenBack(true, lookAgain);
  // A page that is not let in has no live connection, so it hears of no update. It looks once it is let in.
  useEffect(() => { if (refused) lookAgain(); }, [refused]);
  useEffect(() => {
    if (looks === 0 || refused) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isOver = false;
    const look = () => void newerFile().then((file) => {
      if (isOver) return;
      setNewer(file);
      if (file !== null || takenFor() === null) return;
      window.sessionStorage.removeItem(TAKEN_KEY);
      void sayVersion();
    }, () => {
      if (!isOver) timer = setTimeout(look, ASK_AGAIN_MS);
    });
    look();
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [looks, refused]);

  useEffect(() => {
    for (const event of TOUCHES) document.addEventListener(event, touch, { capture: true, passive: true });
    for (const event of WRITES) document.addEventListener(event, write, true);
    return () => {
      for (const event of TOUCHES) document.removeEventListener(event, touch, true);
      for (const event of WRITES) document.removeEventListener(event, write, true);
    };
  }, []);

  const load = useCallback(() => {
    // What is on the browser's own list of steps back stays there.
    window.history.replaceState(window.history.state, '', now.current.address());
    window.location.reload();
  }, []);

  useEffect(() => {
    if (newer === null) return;
    const step = () => {
      // Once for each version, however long it takes to load, and also when it brings this page again.
      if (takenFor() === newer || awayNow() !== null || now.current.busy || isInUse()) return;
      if (take(newer)) load();
    };
    step();
    const timer = setInterval(step, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [newer, load]);

  if (newer === null || isAway) return null;
  return () => {
    take(newer);
    load();
  };
}
