import { isInsideT3, takeNoticeBack } from './inside-t3';

/** The notices that T3's window shows. All windows of this browser share the list, so each request is in one of them. */
const SHOWN_KEY = 'command-inbox-t3-notices';
const KEPT_AT_MOST = 50;

/** What a card asks, for the day that has come if one has. */
export interface Asked {
  card: string;
  day?: string;
  /** It changes with a new ask in the card, or once the person moves what it asks for. */
  ask: string;
}
type Shown = Record<string, Asked[]>;

/** The list in a browser that keeps nothing. It lasts as long as the page. */
let unkept: Shown = {};

/** Each notice, by its name, with the cards it tells of. */
export function shownInT3(): Shown {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? 'null');
    return kept && typeof kept === 'object' && Object.values(kept).every(Array.isArray) ? (kept as Shown) : {};
  } catch {
    return unkept;
  }
}

export function keepShown(shown: Shown): void {
  unkept = Object.fromEntries(Object.entries(shown).slice(-KEPT_AT_MOST));
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify(unkept));
  } catch {
    // `shownInT3` has it from the page.
  }
}

/** Takes every notice back, for a page that is not let in any more. */
export function takeAllBack(): void {
  if (!isInsideT3()) return;
  for (const id of Object.keys(shownInT3())) takeNoticeBack(id);
  keepShown({});
}
