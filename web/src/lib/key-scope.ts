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

let cardKeys = false;
const cardKeyListeners = new Set<() => void>();

/**
 * A card can stand beside another list, as the asks of a workstream do. Its keys are its own only while the person is
 * in it, and meanwhile the list leaves them alone. The place of the card claims them here.
 */
export function claimCardKeys(active: boolean): void {
  if (cardKeys === active) return;
  cardKeys = active;
  for (const listener of cardKeyListeners) listener();
}

export const cardKeysClaimed = (): boolean => cardKeys;

/** Tells a listener whenever that changes. Returns how to stop it. */
export function onCardKeys(listener: () => void): () => void {
  cardKeyListeners.add(listener);
  return () => void cardKeyListeners.delete(listener);
}

function asElement(target: EventTarget | null): Element | null {
  return typeof (target as Partial<Element> | null)?.closest === 'function' ? (target as Element) : null;
}

/** The operator is typing: no single-key shortcut may fire. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  return el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null;
}

/**
 * Inside a dialog, a menu or a listbox, keys belong to that surface. A menu that was closed fades out with the
 * focus still in it, for a second where the page is busy. The next key is for what lies below: the page, or a
 * dialog that is open. The chat with the maintenance agent lies beside the page, not between it and its menus.
 */
export function isOverlayTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  if (el.closest('[role="dialog"], [role="menu"]:not([data-state="closed"]), [role="listbox"], [data-lightbox]')) return true;
  return el.closest('[role="menu"]') !== null && el.ownerDocument.querySelector('[role="dialog"]:not([data-maintenance-chat])') !== null;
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
