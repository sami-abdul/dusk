import { useSyncExternalStore } from 'react';
import { T3_WINDOW } from '@dusk/shared/types';

/*
 * T3's desktop app can show this page in a frame of its own window, when a person built its interface with
 * `scripts/inside-t3.sh`. A frame cannot open one of T3's threads by its address, so it asks the window around it.
 * What it says goes to T3's window alone: the browser delivers it to no other page.
 *
 * Either side can be older than the other. So what is unknown is left alone, and nobody waits for an answer. What
 * T3's window says decides how this page looks and when it speaks up, and never what the server lets it do.
 */

export const isInsideT3 = () => globalThis.window !== undefined && window.parent !== window && window.location?.ancestorOrigins?.[0] === T3_WINDOW;

/** The oldest interface says nothing but `there`, once the page is loaded. After this long nothing more comes. */
const SAYS_IN_MS = 2_000;
const NAMES_AT_MOST = 20;
const TEXT_AT_MOST = 200;
const ID_AT_MOST = 500;

/** What this page can hear and say. */
const CAN = ['places', 'count', 'notices', 'look', 'open'] as const;

/** What T3's window says of itself. Null for what it did not say, or not as it should. */
export interface T3There {
  /** What it shows for this page, such as `places`. It can name things that this page does not know. */
  draws: readonly string[];
  /** The version of the T3 app that runs, and the one it has downloaded and will become. */
  app: string | null;
  next: string | null;
  /** The version of T3 that its interface was built for, and the fingerprint of what we added. */
  interface: string | null;
  parts: string | null;
  /** The word in the folder that T3 has its interface from. */
  key: string | null;
  /** How many milliseconds ago T3's window loaded its page. */
  opened: number | null;
}

export interface T3Window {
  /** What it said last, or null as long as it said nothing. */
  there: T3There | null;
  /** It said what it draws, or nothing more comes. Before that nothing shows that may have to go again. */
  settled: boolean;
  /** Whether T3 is dark. Null where it does not say so. */
  dark: boolean | null;
  /** Whether this page is the one on the screen. An older interface does not say so, and then it counts as shown. */
  shown: boolean;
}

/** One of the pages of Dusk, as T3 draws it in the head of its own page. */
export interface T3Place {
  id: string;
  name: string;
  count: number;
  here: boolean;
}

/** What a person pressed in T3's window. */
export type T3Press = { go: string } | { open: string; question?: number };

/** A notice for T3's window to show. */
export interface T3Notice {
  id: string;
  title: string;
  text: string;
  card: string;
  question?: number;
}

const NOTHING: T3Window = { there: null, settled: false, dark: null, shown: true };
let now = NOTHING;
const readers = new Set<() => void>();
const pressed = new Set<(press: T3Press) => void>();
const gotBack = new Set<(id: string) => void>();
/** What the page said last of each, for a window that asks anew. */
let count = 0;
let places: readonly T3Place[] = [];

const say = (words: object) => window.parent.postMessage(words, T3_WINDOW);
const become = (next: Partial<T3Window>) => {
  now = { ...now, ...next };
  for (const reader of [...readers]) reader();
};

export const t3Window = (): T3Window => now;
/** Calls `reader` on every change of it. */
export function followT3Window(reader: () => void): () => void {
  readers.add(reader);
  return () => void readers.delete(reader);
}
export const useT3Window = (): T3Window => useSyncExternalStore(followT3Window, t3Window, () => NOTHING);
/** Whether T3's window shows this for the page, such as `notices`. */
export const t3Draws = (what: (typeof CAN)[number]): boolean => now.there?.draws.includes(what) ?? false;

const text = (value: unknown, atMost = TEXT_AT_MOST): string | null =>
  (typeof value === 'string' && value.length > 0 && value.length <= atMost ? value : null);

function readThere(data: Record<string, unknown>): T3There {
  const { draws, opened } = data;
  return {
    draws: Array.isArray(draws) ? draws.slice(0, NAMES_AT_MOST).filter((name): name is string => text(name) !== null) : [],
    app: text(data.app), next: text(data.next), interface: text(data.interface), parts: text(data.parts), key: text(data.key),
    opened: typeof opened === 'number' && Number.isFinite(opened) && opened >= 0 ? opened : null,
  };
}

const sayHere = () => say({ type: 'command-inbox:here', can: CAN });
const sayCount = () => say({ type: 'command-inbox:count', open: count });
const sayPlaces = () => say({ type: 'command-inbox:places', places });

const HEARS: Record<string, (data: Record<string, unknown>) => void> = {
  there: (data) => {
    become({ there: readThere(data), settled: true });
    sayHere();
    sayCount();
    sayPlaces();
  },
  look: ({ dark }) => {
    if (typeof dark === 'boolean') become({ dark });
  },
  shown: ({ shown }) => {
    if (typeof shown !== 'boolean' || shown === now.shown) return;
    become({ shown });
    // Where T3's window is hidden itself, nothing changed for the page.
    if (visibleWindow()) document.dispatchEvent(new Event('visibilitychange'));
  },
  go: ({ place }) => {
    const id = text(place);
    if (id) press({ go: id });
  },
  yours: ({ id: named }) => {
    const id = text(named, ID_AT_MOST);
    if (id) for (const hear of [...gotBack]) hear(id);
  },
  open: ({ card, question }) => {
    const id = text(card, ID_AT_MOST);
    if (id) press({ open: id, ...(Number.isInteger(question) && (question as number) >= 0 ? { question: question as number } : {}) });
  },
};

const press = (what: T3Press) => { for (const hear of [...pressed]) hear(what); };

/** Hears what a person presses in T3's window. */
export function onT3Press(hear: (press: T3Press) => void): () => void {
  pressed.add(hear);
  return () => void pressed.delete(hear);
}

/** Hears which notice T3's window gives back, because the person has this page in front of them. */
export function onNoticeBack(hear: (id: string) => void): () => void {
  gotBack.add(hear);
  return () => void gotBack.delete(hear);
}

/** How many requests wait. */
export function tellCount(open: number): void {
  if (!isInsideT3() || open === count) return;
  count = open;
  sayCount();
}

/** The pages of Dusk, for T3 to draw. None while the person is not let in. */
export function tellPlaces(next: readonly T3Place[]): void {
  if (!isInsideT3() || JSON.stringify(next) === JSON.stringify(places)) return;
  places = next;
  sayPlaces();
}

const cut = (words: string, atMost: number) => (words.length > atMost ? `${words.slice(0, atMost - 1).trimEnd()}…` : words);
export const sendNotice = ({ title, text: words, ...rest }: T3Notice) =>
  say({ type: 'command-inbox:notice', ...rest, title: cut(title, 120), text: cut(words, 240) });
export const takeNoticeBack = (id: string) => say({ type: 'command-inbox:gone', id });

/** What the browser itself says: whether T3's window is in sight, whichever page it shows. */
let visibleWindow = () => true;

/**
 * In a frame `document.hidden` speaks of the whole window. Here it also counts whether T3 shows this page, so that all of
 * the page that goes by it does what it does in a tab behind another one.
 */
function goByWhatShows(): void {
  if (typeof Document === 'undefined') return;
  const own = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')?.get;
  if (!own) return;
  visibleWindow = () => own.call(document) === 'visible';
  const isInSight = () => now.shown && visibleWindow();
  Object.defineProperties(document, {
    hidden: { configurable: true, get: () => !isInSight() },
    visibilityState: { configurable: true, get: () => (isInSight() ? 'visible' : 'hidden') },
  });
}

/** Has T3 open a thread in the window around this page. False where there is none, or for another address. */
export function openInThisWindow(href: string): boolean {
  const [, machine, thread] = /^t3code:\/\/threads\/([^/?#]+)\/([^/?#]+)$/.exec(href) ?? [];
  if (!machine || !thread || !isInsideT3()) return false;
  try {
    say({ type: 'command-inbox:thread', machine: decodeURIComponent(machine), thread: decodeURIComponent(thread) });
    return true;
  } catch {
    // No name of T3's, such as a lone "%". The browser says what it makes of that.
    return false;
  }
}

/** Whether a link would put another page in the place of this one. One with a target of its own gets the browser from T3. */
const leavesThePage = (link: Element, href: string): boolean => {
  if (!/^https?:/i.test(href) || link.getAttribute('target') === '_blank' || link.hasAttribute('download')) return false;
  try {
    return new URL(href).origin !== window.location.origin;
  } catch {
    return false;
  }
};

/**
 * Tells T3 that this page is here, now and when asked, since a frame does not say what it holds. Hears what T3's window
 * says, and leads links to threads there and those to web pages to the browser.
 */
export function speakToT3(): void {
  if (!isInsideT3()) return;
  goByWhatShows();
  sayHere();
  window.addEventListener('message', ({ source, origin, data }) => {
    if (source !== window.parent || origin !== T3_WINDOW || typeof data?.type !== 'string') return;
    const [, name] = /^command-inbox:([a-z]+)$/.exec(data.type) ?? [];
    if (name && Object.hasOwn(HEARS, name)) HEARS[name](data);
  });
  // The page moves the keyboard as cards change, also out of sight. What a person types in T3 then must not act on a card. This one
  // stands before all others of the page.
  window.addEventListener('keydown', (event) => {
    if (now.shown) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener('load', () => setTimeout(() => become({ settled: true }), SAYS_IN_MS));
  // On the way down: a panel that lies over the page keeps the presses inside it from coming up to the window.
  window.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!link || event.defaultPrevented) return;
    const href = link.getAttribute('href')!;
    if (openInThisWindow(href)) event.preventDefault();
    else if (leavesThePage(link, href)) {
      event.preventDefault();
      window.open(href, '_blank', 'noopener,noreferrer');
    }
  }, true);
}
