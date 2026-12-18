/**
 * Who owns a key right now. Single-key shortcuts live at window level in three places (the app
 * shell, the Inbox and the decision list), so they share these tests instead of each guessing.
 */

let decisionDigits = false;

/**
 * The digit keys switch views (1 to 4) unless the open card lists two or more open decisions.
 * Then the digits pick a decision, and the decision list claims them here.
 */
export function claimDecisionDigits(active: boolean): void {
  decisionDigits = active;
}

export function decisionDigitsClaimed(): boolean {
  return decisionDigits;
}

function asElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

/** The operator is typing: no single-key shortcut may fire. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  return el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null;
}

/** Inside a dialog, a menu or a listbox, keys belong to that surface. */
export function isOverlayTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  return el.closest('[role="dialog"], [role="menu"], [role="listbox"], [data-lightbox]') !== null;
}

/** A control that uses Space, Enter or the arrows itself. */
export function isControlTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  return el.closest('button, a[href], summary, [role="slider"], [role="tab"], [role="button"], [role="switch"]') !== null;
}

/** A plain key press: no Cmd, Ctrl or Alt held, and not an input method composing a character. */
export function isPlainKey(event: KeyboardEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing;
}
