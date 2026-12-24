import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND, type AboutResponse } from '@dusk/shared';
import { toast } from '@/components/liquid-glass/glass-toast';
import { apiFetch } from './api';
import { awayNow, useAgainWhenBack } from './away';
import { hasUnsentWork } from './chunk-recovery';
import { isTypingTarget } from './key-scope';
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
  const given = await (await reach('/', { cache: 'no-store' })).text();
  const own = new Set(Array.from(document.querySelectorAll('script[src], link[href]'), (el) => el.getAttribute('src') ?? el.getAttribute('href')));
  return given.match(/\/assets\/[^"]+\.(?:js|css)/g)?.find((file) => !own.has(file)) ?? null;
}

/** Every way to have a window or a menu open. */
const WINDOWS = '[role="dialog"], [role="menu"], [role="listbox"], dialog[open]';
const TOUCHES = ['pointerdown', 'touchmove', 'wheel', 'keydown'] as const;

let touchedAt = 0;
/** The fields somebody wrote in, as long as they are on the page. */
const written = new Set<HTMLInputElement>();

const touch = () => { touchedAt = Date.now(); };
const write = ({ target }: Event) => {
  for (const field of written) if (!field.isConnected) written.delete(field);
  written.add(target as HTMLInputElement);
};

/** Whether somebody is in the middle of something that ends when the page is loaded anew. */
const isInUse = (): boolean =>
  Date.now() - touchedAt < PAUSE_MS || isTypingTarget(document.activeElement) || hasUnsentWork() || isChanging() ||
  [...written].some((field) => field.isConnected && field.value !== '') || document.querySelector(WINDOWS) !== null;

async function sayVersion(): Promise<void> {
  const { version } = await apiFetch<AboutResponse>('/api/about');
  toast.success(`${BRAND.name} runs ${version ? `version ${version.name}` : 'another version'} now`);
}

/**
 * Loads the page anew after an update. `busy` says that a view holds something that would end with it, such
 * as a selection, and `address` leads back to what is on the screen. Gives a function that does it at once
 * while the page is from another version than the one that runs, and null otherwise.
 */
export function useNewestPage(busy: boolean, address: string): (() => void) | null {
  const [newer, setNewer] = useState<string | null>(null);
  const now = useRef({ busy, address });
  now.current = { busy, address };

  const look = useCallback(async () => {
    const file = await newerFile();
    setNewer(file);
    if (file !== null || takenFor() === null) return;
    window.sessionStorage.removeItem(TAKEN_KEY);
    await sayVersion();
  }, []);
  // What gets no answer is asked again when Dusk is back.
  useAgainWhenBack(true, () => void look().catch(() => undefined));
  useEffect(() => {
    if (takenFor() !== null) look().catch(() => undefined);
  }, [look]);

  useEffect(() => {
    for (const event of TOUCHES) document.addEventListener(event, touch, { capture: true, passive: true });
    document.addEventListener('input', write, true);
    return () => {
      for (const event of TOUCHES) document.removeEventListener(event, touch, true);
      document.removeEventListener('input', write, true);
    };
  }, []);

  const load = useCallback(() => {
    // What is on the browser's own list of steps back stays there.
    window.history.replaceState(window.history.state, '', now.current.address);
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

  if (newer === null) return null;
  return () => {
    take(newer);
    load();
  };
}
