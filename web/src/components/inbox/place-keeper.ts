/** How long a press counts as the reason for a change of the dock. */
const PRESS_MS = 800;

/** The field inside the conversation that a person is in, or null. */
export function fieldIn(view: Element): Element | null {
  const active = document.activeElement;
  return active && view.contains(active) && active.matches('input, textarea') ? active : null;
}

/**
 * Keeps the field that a person types in where it stands in the view, whatever joins or grows above it:
 * the rest of the conversation, the full text of a long question, a picture.
 */
export function fieldKeeper(view: HTMLElement) {
  let held: { field: Element; top: number } | null = null;
  const topOf = (field: Element) => field.getBoundingClientRect().top - view.getBoundingClientRect().top;
  return {
    /** Remembers where it stands. Call it after everything else that may move it. One that is out of sight is let go. */
    note() {
      const field = fieldIn(view);
      const top = field ? topOf(field) : 0;
      held = field && top < view.clientHeight && top + field.clientHeight > 0 ? { field, top } : null;
    },
    /** A press beside the field may open something above it, and then that stays in sight. */
    pressed(target: EventTarget | null) {
      if (target !== held?.field) held = null;
    },
    /** Puts it back. False when nobody types in a field that is in sight. */
    keep(): boolean {
      if (!held || fieldIn(view) !== held.field) return false;
      view.scrollTop += topOf(held.field) - held.top;
      return true;
    },
  };
}

/**
 * Keeps a person's place in the conversation when the room for it changes on a phone.
 *
 * A keyboard takes the lower half of the card, so the line above the reply field stays above it.
 * A field inside the conversation stands in the middle of what the keyboard leaves. When only the
 * dock grows, as it does for the row that sends, nothing moves under the finger.
 */
export function placeKeeper(view: HTMLElement, cardHeight: () => number) {
  let height = view.clientHeight;
  let whole = cardHeight();
  let foot = view.scrollTop + height;
  let end = view.scrollHeight;
  let press: { at: number; target: Element | null } = { at: -PRESS_MS, target: null };
  /** The keyboard came for a field inside the conversation, not for the reply field. */
  let writingInside = false;

  /** Reads where the view stands. Call it on every scroll. */
  const note = () => {
    foot = view.scrollTop + view.clientHeight;
    end = view.scrollHeight;
  };

  const move = (next: number) => {
    const keyboard = cardHeight() !== whole;
    if (next > height) {
      // The field keeps its place on the screen, and more shows under it
      if (keyboard && !writingInside) view.scrollTop = Math.max(0, foot - next);
      return;
    }
    const field = fieldIn(view);
    if (keyboard) writingInside = field !== null;
    if (field) return field.scrollIntoView({ block: 'center' });
    if (keyboard || foot > end - 8) view.scrollTop = Math.max(0, foot - next);
    // The button that was just pressed is never covered by what it brought up
    if (press.target?.isConnected && performance.now() - press.at < PRESS_MS) press.target.scrollIntoView({ block: 'nearest' });
  };

  return {
    note,
    pressed(target: EventTarget | null) {
      press = { at: performance.now(), target: (target as Element | null)?.closest('button') ?? null };
    },
    /** Call it after every change of size. With `hold` false it only takes the new sizes. */
    resized(hold: boolean) {
      const next = view.clientHeight;
      // Behind the list the card has no size. The browser brings its place back with it.
      if (next === 0) return;
      if (hold && height > 0 && next !== height) move(next);
      height = next;
      whole = cardHeight();
      note();
    },
  };
}
