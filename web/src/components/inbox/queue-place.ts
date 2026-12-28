import { isTypingTarget } from '@/lib/key-scope';
import type { InboxCard } from '@/lib/types';
import { openPlacesOf, rowKey, type CardRow } from '@/lib/urgency';

/** What a person last saw in one list: one tab in one workspace. */
export interface ListPlace {
  /** The key of every row of the list, in the order it stood. */
  ids: readonly string[];
  open: CardRow;
}

/** The row that a person looks at, by its questions: its day can change, and rows of one card can part and join. */
export interface SeenRow {
  cardId: string;
  /** Its open questions, by their places on the card. */
  questions: readonly number[];
  /** Whether it is the only row of its card. */
  alone: boolean;
}

export const seenRow = (row: CardRow, rows: readonly CardRow[]): SeenRow =>
  ({ cardId: row.id, questions: openPlacesOf(row), alone: rows.filter(({ id }) => id === row.id).length < 2 });

/** That row among the rows of now: the one with most of its questions. Null once they are all dealt with. */
export function rowAgain(rows: readonly CardRow[], { cardId, questions, alone }: SeenRow): CardRow | null {
  const mine = rows.filter(({ id }) => id === cardId);
  if (mine.length === 0 || (mine.length === 1 && (alone || mine[0].status !== 'open'))) return mine[0] ?? null;
  const has = mine.map((row) => openPlacesOf(row).filter((place) => questions.includes(place)).length);
  const most = Math.max(...has);
  return most > 0 ? mine[has.indexOf(most)] : alone ? mine[0] : null;
}

/** The place in every list, kept as long as the page is open, so a look at another list or view loses nothing. */
export const listPlaces = new Map<string, ListPlace>();

/** How far each list was scrolled, and which card was open then. */
export const listScrolls = new Map<string, { top: number; openId: string | null }>();

/** What a person has seen above the cards of a list, kept as long as the page is open. */
const seenAbove = new Set<string>();

/**
 * What came in above the cards is the first thing a person sees when the list comes back. Under their eyes the list
 * never jumps.
 */
export function showAbove(list: Pick<HTMLElement, 'scrollTop'>, ids: readonly string[], { covered, wasCovered }: {
  /** Whether something else is on the screen in place of the list, and whether it was until now. */
  covered: boolean;
  wasCovered: boolean;
}): void {
  if (wasCovered && ids.some((id) => !seenAbove.has(id))) list.scrollTop = 0;
  if (!covered && list.scrollTop === 0) for (const id of ids) seenAbove.add(id);
}

/** The workspace and the row the Inbox last showed. The workspace can change while another view is on the screen. */
export const lastShown: { workspace: string | null; row: SeenRow | null } = { workspace: null, row: null };

const LIST_KEY = 'ci.inbox.list';

interface KeptList {
  workspace?: string;
  tab?: string;
  row?: SeenRow | null;
}

/** The workspace, the tab and the row that were on the screen before a reload. */
export function recallList(): KeptList {
  try {
    return JSON.parse(window.sessionStorage.getItem(LIST_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function rememberList(part: KeptList): void {
  try {
    window.sessionStorage.setItem(LIST_KEY, JSON.stringify({ ...recallList(), ...part }));
  } catch {
    // Storage can be blocked: a reload then starts with Open in All.
  }
}

/** The row nearest to where the open one stood: the next one below, or else the closest above. */
function neighbourOf({ ids, open }: ListPlace, rows: readonly CardRow[]): CardRow | null {
  const at = ids.indexOf(rowKey(open));
  if (at === -1) return null;
  const left = new Map(rows.map((row) => [rowKey(row), row]));
  const id = ids.slice(at + 1).find((other) => left.has(other)) ?? ids.slice(0, at).findLast((other) => left.has(other));
  return (id && left.get(id)) || null;
}

/**
 * Which row is open. The one the person chose stays open as long as it is in the tab, also when
 * a filter hides it. Without a choice, the one last open in this list opens again. When that
 * one has left, a card that replaces it opens, or else the next row in the list, which can be of the same card.
 */
export function openCardFor({
  listed,
  tab,
  chosenId,
  place,
  replacementFor,
}: {
  /** The rows on the screen, in order. */
  listed: readonly CardRow[];
  /** All rows of the tab, which a filter narrows down to `listed`. */
  tab: readonly CardRow[];
  /** The key of a row. */
  chosenId: string | null;
  place: ListPlace | undefined;
  replacementFor: (gone: InboxCard, place: ListPlace) => CardRow | null;
}): CardRow | null {
  const chosen = tab.find((row) => rowKey(row) === chosenId);
  if (chosen) return chosen;
  if (!place) return listed[0] ?? null;
  const { ids, open } = place;
  const alone = !ids.some((key) => key !== rowKey(open) && (key === open.id || key.startsWith(`${open.id}~`)));
  return (
    rowAgain(tab, { ...seenRow(open, []), alone }) ??
    (tab.some(({ id }) => id === open.id) ? null : replacementFor(open, place)) ??
    neighbourOf(place, listed) ??
    listed[0] ??
    null
  );
}

/**
 * Scrolls a card's row into view, no further than needed. One that is nowhere near comes to the
 * middle, so the rows around it show too. The focus moves along when it is on another row or in
 * the list, so Enter opens the row that is marked. It is never taken from a text field.
 */
export function revealQueueRow(
  key: string,
  container: ParentNode | null = typeof document !== 'undefined' ? document : null
): boolean {
  if (!container || typeof document === 'undefined') return false;
  const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-queue-row]'));
  const targetRow = rows.find((el) => el.getAttribute('data-row-key') === key) ?? null;
  if (!targetRow) return false;
  if (typeof targetRow.scrollIntoView === 'function') {
    const view = targetRow.closest('[role="tabpanel"]')?.getBoundingClientRect();
    const row = view && targetRow.getBoundingClientRect();
    const far = view && row && (row.top > view.bottom + row.height || row.bottom < view.top - row.height);
    targetRow.scrollIntoView({ block: far ? 'center' : 'nearest' });
  }
  const activeEl = document.activeElement;
  if (activeEl && typeof (activeEl as Element).closest === 'function') {
    const el = activeEl as Element;
    const isTyping =
      (typeof Element !== 'undefined' && isTypingTarget(el)) ||
      Boolean((el as HTMLElement).isContentEditable) ||
      Boolean(el.closest('input, textarea, select, [contenteditable]'));
    if (!isTyping) {
      const inQueueRow = Boolean(el.closest('[data-queue-row]'));
      const inQueueList = Boolean(el.closest('[data-inbox-queue]'));
      if (
        inQueueRow ||
        (inQueueList && !el.closest('[role="tablist"], [data-batch-bar], [data-select-toggle]'))
      ) {
        if (typeof targetRow.focus === 'function') {
          targetRow.focus({ preventScroll: true });
        }
      }
    }
  }
  return true;
}
