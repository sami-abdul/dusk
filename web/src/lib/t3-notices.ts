import { isInsideT3, takeNoticeBack } from './inside-t3';

/** The notices that T3's window shows. All windows of this browser share the list, so each request is in one of them. */
const SHOWN_KEY = 'command-inbox-t3-notices';
const KEPT_AT_MOST = 50;

/** What a card asks, for the day that has come if one has. */
export interface Asked {
  card: string;
  /** The card on the page that holds it, where the alert named only a part of that. */
  on?: string;
  day?: string;
  /** It changes with a new ask in the card, or once the person moves what it asks for. */
  ask: string;
}
type Shown = Record<string, Asked[]>;

/** The list in a browser that keeps nothing. It lasts as long as the page. */
let unkept: Shown = {};
/**
 * The ones that this window sent. Another window can strike them off the list, and only this one can take its own back. Its
 * session has them too, for a page that is loaded anew.
 */
let mine: Shown = {};
function keepMine(next: Shown): void {
  mine = next;
  try {
    sessionStorage.setItem(SHOWN_KEY, JSON.stringify(mine));
  } catch {
    // They last as long as the page.
  }
}
/** Before the page hears anything, so that none of those from before it was loaded gets lost. */
export function recallShown(): void {
  try {
    mine = { ...read(sessionStorage), ...mine };
  } catch {
    // This browser keeps nothing.
  }
}

function read(storage: Storage): Shown {
  const kept: unknown = JSON.parse(storage.getItem(SHOWN_KEY) ?? 'null');
  return kept && typeof kept === 'object' && Object.values(kept).every(Array.isArray) ? (kept as Shown) : {};
}

/** Each notice, by its name, with the cards it tells of. */
export function shownInT3(): Shown {
  try {
    return read(localStorage);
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

/** Notes a notice that this window sends. */
export function noteShown(id: string, asked: Asked[]): void {
  keepMine({ ...mine, [id]: asked });
  keepShown({ ...shownInT3(), [id]: asked });
}

/** What a notice of this window tells of. */
export const askedIn = (id: string): Asked[] => mine[id] ?? [];

/** Takes back each notice that is over. */
export function takeBackWhere(isOver: (asked: Asked[]) => boolean): void {
  const kept = shownInT3();
  const over = Object.entries({ ...kept, ...mine }).filter(([, asked]) => isOver(asked)).map(([id]) => id);
  if (over.length === 0) return;
  for (const id of over) takeNoticeBack(id);
  const without = (shown: Shown): Shown => Object.fromEntries(Object.entries(shown).filter(([id]) => !over.includes(id)));
  keepMine(without(mine));
  keepShown(without(kept));
}

/** Takes every notice back, for a page that is not let in any more. */
export function takeAllBack(): void {
  if (!isInsideT3()) return;
  takeBackWhere(() => true);
}
