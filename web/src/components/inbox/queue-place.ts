import { isTypingTarget } from '@/lib/key-scope';
import type { InboxCard } from '@/lib/types';

/** What a person last saw in one list: one tab in one workspace. */
export interface ListPlace {
  /** Every card of the list, in the order it stood. */
  ids: readonly string[];
  open: InboxCard;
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

/** The workspace the Inbox last showed. It can change while another view is on the screen. */
export const lastShown: { workspace: string | null } = { workspace: null };

const LIST_KEY = 'ci.inbox.list';

/** The workspace and the tab that were on the screen before a reload. */
export function recallList(): { workspace?: string; tab?: string } {
  try {
    return JSON.parse(window.sessionStorage.getItem(LIST_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function rememberList(part: { workspace?: string; tab?: string }): void {
  try {
    window.sessionStorage.setItem(LIST_KEY, JSON.stringify({ ...recallList(), ...part }));
  } catch {
    // Storage can be blocked: a reload then starts with Open in All.
  }
}

/** The card nearest to where the open one stood: the next one below, or else the closest above. */
function neighbourOf({ ids, open }: ListPlace, cards: readonly InboxCard[]): InboxCard | null {
  const at = ids.indexOf(open.id);
  if (at === -1) return null;
  const left = new Map(cards.map((card) => [card.id, card]));
  const id = ids.slice(at + 1).find((other) => left.has(other)) ?? ids.slice(0, at).findLast((other) => left.has(other));
  return (id && left.get(id)) || null;
}

/**
 * Which card is open. The one the person chose stays open as long as it is in the tab, also when
 * a filter hides its row. Without a choice, the one last open in this list opens again. When that
 * one has left, a card that replaces it opens, or else the next one in the list.
 */
export function openCardFor({
  listed,
  tab,
  chosenId,
  place,
  replacementFor,
}: {
  /** The cards on the screen, in order. */
  listed: readonly InboxCard[];
  /** All cards of the tab, which a filter narrows down to `listed`. */
  tab: readonly InboxCard[];
  chosenId: string | null;
  place: ListPlace | undefined;
  replacementFor: (gone: InboxCard, place: ListPlace) => InboxCard | null;
}): InboxCard | null {
  const chosen = tab.find((card) => card.id === chosenId);
  if (chosen) return chosen;
  if (!place) return listed[0] ?? null;
  return (
    tab.find((card) => card.id === place.open.id) ??
    replacementFor(place.open, place) ??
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
  cardId: string,
  container: ParentNode | null = typeof document !== 'undefined' ? document : null
): boolean {
  if (!container || typeof document === 'undefined') return false;
  const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-queue-row]'));
  const targetRow = rows.find((el) => el.getAttribute('data-card-id') === cardId) ?? null;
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
