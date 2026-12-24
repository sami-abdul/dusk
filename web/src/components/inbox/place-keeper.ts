/** How long a press counts as the reason for a change of the dock. */
const PRESS_MS = 800;

/** The field inside the conversation that a person is in, or null. */
export function fieldIn(view: Element): Element | null {
  const active = document.activeElement;
  return active && view.contains(active) && active.matches('input, textarea') ? active : null;
}

/** Where a message ends in the conversation, however far that is scrolled. */
export const footIn = (view: HTMLElement, row: Element): number =>
  row.getBoundingClientRect().bottom - view.getBoundingClientRect().top + view.scrollTop;

/** The day stands this far into the top of the conversation. */
const HEAD = 40;
/** Room below a sent message for the head of the decisions, clear of the fade at the foot. */
const BELOW = 160;

/** Brings a message that the person just sent into sight, and goes no further than that. */
export function showSent(view: HTMLElement, row: Element): void {
  const { top, height } = row.getBoundingClientRect();
  const at = top - view.getBoundingClientRect().top;
  view.scrollTop += at - Math.max(HEAD, Math.min(at, view.clientHeight - height - BELOW));
}

/** The letters and digits of a text, because its marks and spaces are drawn another way than they are written. */
const lettersOf = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** A headline can be cut, and this much of it still says which words it was. */
const ENOUGH = 48;
const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote';

/** The last part of a message that says these words, because an agent asks at the end. Null when none does. */
export function partThatSays<T extends { textContent: string | null }>(parts: readonly T[], words: string): T | null {
  const sought = lettersOf(words).slice(0, ENOUGH);
  return sought === '' ? null : parts.findLast(({ textContent }) => lettersOf(textContent ?? '').includes(sought)) ?? null;
}

/**
 * What a person has to see of an ask before they can answer it: what can be pressed, or else the words of the question.
 * Null when neither is found, and then the end of the ask says it best.
 */
export function whatIsAsked(ask: Element, answers: HTMLElement | null, words: string): Element | null {
  if (answers && answers.offsetHeight > 0) return answers;
  return ask.querySelector('[data-question-form], [data-sign-in], [data-runtime-request], [data-tracker-triage]')
    ?? partThatSays([...ask.querySelectorAll(BLOCKS)], words);
}

/**
 * Keeps the field that a person types in where it stands in the view, whatever joins or grows above it:
 * the rest of the conversation, the full text of a long question, a picture.
 */
export function fieldKeeper(view: HTMLElement) {
  let held: { field: Element; top: number } | null = null;
  /** The last press was on a button beside the field, which may open something. A phone leaves the caret in the field then. */
  let beside = false;
  const topOf = (field: Element) => field.getBoundingClientRect().top - view.getBoundingClientRect().top;

  /** Reads where the field stands. Call it after everything that may move it. One that is out of sight is not held. */
  const note = () => {
    const field = fieldIn(view);
    const top = field ? topOf(field) : 0;
    held = field && top < view.clientHeight && top + field.clientHeight > 0 ? { field, top } : null;
  };

  /** Call it once messages have joined. False when nobody is in a field that is in sight. */
  const joined = (): boolean => {
    beside = false;
    if (!held || fieldIn(view) !== held.field) return false;
    view.scrollTop += topOf(held.field) - held.top;
    return true;
  };

  return {
    note,
    joined,
    /** Call it when the person goes into the field or types in it. */
    used() {
      beside = false;
      note();
    },
    pressed(target: EventTarget | null) {
      beside = target !== fieldIn(view) && Boolean((target as Element | null)?.closest('button, summary, label'));
    },
    /** Call it once something has another size. What a press beside the field opens above it stays in sight instead. */
    resized() {
      if (!beside) joined();
    },
  };
}

const focusedDecision = (view: HTMLElement): Element | null => {
  const active = document.activeElement;
  return active && view.contains(active) ? active.closest('[data-decision-row]') : null;
};

/**
 * Keeps a person's place in the conversation when the room for it changes on a phone or in a narrow column.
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
    if (field) return field.scrollIntoView({ block: keyboard ? 'center' : 'nearest' });
    if (keyboard || foot > end - 8) view.scrollTop = Math.max(0, foot - next);
    // The button that was just pressed is never covered by what it brought up, nor is the decision that a key acts on
    const acted = performance.now() - press.at < PRESS_MS ? press.target : focusedDecision(view);
    if (acted?.isConnected) acted.scrollIntoView({ block: 'nearest' });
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
