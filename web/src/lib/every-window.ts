/**
 * What every window of the browser has the same of: the text in each reply box, and the messages on their way.
 *
 * The browser keeps it when a window closes, also when a phone puts the app away. What it has no room for lasts as
 * long as its page.
 */

const unstored = new Map<string, string>();
/** What reads it. It hears whether the change came from another window. */
type Reader = (elsewhere?: boolean) => void;
const readers = new Set<{ prefix: string; reader: Reader }>();

/** What changed so far of several changes that count as one. */
let together: Set<string | null> | null = null;

const tell = (keys: ReadonlySet<string | null>, elsewhere = false): void => {
  for (const { prefix, reader } of [...readers]) if ([...keys].some((key) => key === null || key.startsWith(prefix))) reader(elsewhere);
};

/** Calls whoever reads this key, or everybody. */
export function tellReaders(key: string | null, elsewhere = false): void {
  if (together) together.add(key);
  else tell(new Set([key]), elsewhere);
}

/** Makes several changes as one. Whoever reads them hears of it once all are made, and acts on none of the states between. */
export function asOne<T>(change: () => T): T {
  if (together) return change();
  const keys = (together = new Set<string | null>());
  try {
    return change();
  } finally {
    together = null;
    tell(keys);
  }
}

/** Whether a reload of the page would lose some of it. */
export const holdsUnstored = (): boolean => unstored.size > 0;
export const isUnstored = (key: string): boolean => unstored.has(key);

const onStorage = ({ key }: StorageEvent) => tellReaders(key, true);
/** Closing the page would lose what is only in it, so the browser asks first. */
const onLeave = (event: BeforeUnloadEvent) => { if (holdsUnstored()) event.preventDefault(); };
/** A window that was put aside hears of nothing until it is back. */
const onBack = () => tellReaders(null, true);
const HEARS = ['pageshow', 'visibilitychange'] as const;

/** Calls `reader` when something changes, in whichever window, whose key begins with `prefix`. */
export function subscribeShared(prefix: string, reader: Reader): () => void {
  if (readers.size === 0) {
    window.addEventListener('storage', onStorage);
    window.addEventListener('beforeunload', onLeave);
    for (const name of HEARS) window.addEventListener(name, onBack);
  }
  const one = { prefix, reader };
  readers.add(one);
  return () => {
    readers.delete(one);
    if (readers.size > 0) return;
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('beforeunload', onLeave);
    for (const name of HEARS) window.removeEventListener(name, onBack);
  };
}

export function readShared(key: string): string | null {
  try {
    return unstored.get(key) ?? window.localStorage.getItem(key);
  } catch {
    // A browser that blocks its storage keeps nothing in it.
    return null;
  }
}

/** All whose key begins with `prefix`, by the rest of the key. */
export function sharedUnder(prefix: string): Map<string, string> {
  const found = new Map<string, string>();
  const add = (key: string | null, text: string | null) => { if (key?.startsWith(prefix) && text) found.set(key.slice(prefix.length), text); };
  try {
    const { localStorage } = window;
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      add(key, key && localStorage.getItem(key));
    }
  } catch {
    // Nothing is stored.
  }
  for (const [key, text] of unstored) add(key, text);
  return found;
}

/** Keeps a text for every window, or removes it. */
export function share(key: string, text: string | null): void {
  unstored.delete(key);
  try {
    if (text === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, text);
  } catch {
    if (text !== null) unstored.set(key, text);
  }
  tellReaders(key);
}

/** Changes a note within a text that is kept already. Where the browser has no room for it, the text stays as it was. */
export function amend(key: string, text: string): void {
  if (unstored.has(key)) unstored.set(key, text);
  else {
    try {
      window.localStorage.setItem(key, text);
    } catch {
      return;
    }
  }
  tellReaders(key);
}
