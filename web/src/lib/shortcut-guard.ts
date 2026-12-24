/**
 * Holds back the single-key shortcuts when the field a person types in goes away under their hands,
 * for example because its card was answered on another device. The letters that follow are the rest of
 * their sentence, and must not mark the next card done.
 *
 * The keys count again once the person has looked up: after a press of the mouse, Escape, focus on
 * something else, or two seconds without a key. A text they had just sent with Enter is no unfinished
 * sentence, so after an answer the very next key counts.
 *
 * Browsers do not reliably fire `blur` when a focused element is removed, so the guard remembers the
 * field and looks whether it is still there.
 *
 * A field can also lose the focus to the button of a menu. A menu gives it back to that button once it
 * has faded out, also when the person has gone on to the reply by then. Here it leaves it there.
 */

/** A person who has pressed no key for this long is not in the middle of a sentence. */
export const TYPING_PAUSE_MS = 2_000;

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

let installedDoc: Document | null = null;
/** The field with the focus. `sent` while nothing was written in it since Enter was pressed. */
let typedIn: { field: HTMLElement; sent: boolean } | null = null;
/** Until when keys are held back, on the clock of `performance.now()`. */
let heldUntil = 0;

function isEditableTarget(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== 'object') return null;
  const candidate = target as Partial<HTMLElement>;
  if (typeof candidate.closest === 'function') {
    const matched = candidate.closest(EDITABLE_SELECTOR);
    if (matched) return matched as HTMLElement;
  }
  if (candidate.isContentEditable === true) {
    return candidate as HTMLElement;
  }
  const tag = typeof candidate.tagName === 'string' ? candidate.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return candidate as HTMLElement;
  }
  return null;
}

function isEditableIncapacitated(el: HTMLElement): boolean {
  if ('isConnected' in el && el.isConnected === false) return true;
  if ((el as HTMLTextAreaElement).disabled === true) return true;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) return true;
  return false;
}

function hold(): void {
  heldUntil = performance.now() + TYPING_PAUSE_MS;
}

function letGo(): void {
  typedIn = null;
  heldUntil = 0;
}

function fieldGone(): void {
  if (!typedIn?.sent) hold();
  typedIn = null;
}

/** The event with which Radix asks a menu that is gone where the focus goes. */
const MENU_GONE = 'focusScope.autoFocusOnUnmount';

function keepFocus(event: Event): void {
  const menu = event.currentTarget as Element;
  const { activeElement, body } = menu.ownerDocument;
  if (!activeElement || activeElement === body || menu.contains(activeElement)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

function handleFocusIn(event: Event): void {
  // Added once for each menu, however often the focus comes to it, and before the menu's own.
  (event.target as Partial<Element> | null)?.closest?.('[role="menu"]')?.addEventListener(MENU_GONE, keepFocus);
  const field = isEditableTarget(event.target);
  // The same field gets the focus again when the person comes back from another window.
  const sent = field !== null && field === typedIn?.field && typedIn.sent;
  letGo();
  if (field) typedIn = { field, sent };
}

function handleInput(event: Event): void {
  const field = isEditableTarget(event.target);
  if (field) typedIn = { field, sent: false };
}

function handleKeyDown(event: Event): void {
  const { key, isComposing } = event as KeyboardEvent;
  if (key === 'Escape') return letGo();
  const field = isEditableTarget(event.target);
  if (field) {
    // Where Enter starts a new line instead, the `input` event that follows says so. ArrowUp brings an
    // earlier text back.
    if ((key === 'Enter' && !isComposing) || key === 'ArrowUp') typedIn = { field, sent: key === 'Enter' };
  } else if (isShortcutSuppressedAfterInvoluntaryBlur()) {
    hold();
  }
}

function uninstallFrom(doc: Document): void {
  if (installedDoc !== doc) return;
  doc.removeEventListener('focusin', handleFocusIn, true);
  doc.removeEventListener('input', handleInput, true);
  doc.removeEventListener('pointerdown', letGo, true);
  doc.removeEventListener('keydown', handleKeyDown, true);
  installedDoc = null;
}

export function installShortcutGuard(doc?: Document): () => void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || typeof targetDoc.addEventListener !== 'function') {
    return () => {};
  }
  if (installedDoc === targetDoc) {
    return () => uninstallFrom(targetDoc);
  }
  if (installedDoc) {
    uninstallFrom(installedDoc);
  }
  installedDoc = targetDoc;
  targetDoc.addEventListener('focusin', handleFocusIn, true);
  targetDoc.addEventListener('input', handleInput, true);
  targetDoc.addEventListener('pointerdown', letGo, true);
  targetDoc.addEventListener('keydown', handleKeyDown, true);
  return () => uninstallFrom(targetDoc);
}

export function ensureShortcutGuardInstalled(doc?: Document): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || typeof targetDoc.addEventListener !== 'function') return;
  if (installedDoc === targetDoc) return;
  installShortcutGuard(targetDoc);
}

/** Says that Enter sent nothing, so a text that is still in the field is unfinished. */
export function notifyNothingSent(): void {
  if (typedIn && (typedIn.field as HTMLTextAreaElement).value) typedIn.sent = false;
}

/** Says that a part of the page, such as a card, is going. The keys wait if a person was typing in it. */
export function notifyEditableContainerUnmounting(container: ParentNode | null): void {
  if (!container) return;
  const active =
    typeof document !== 'undefined' && document.activeElement
      ? isEditableTarget(document.activeElement)
      : null;
  const contains = (node: Node): boolean =>
    typeof (container as Node).contains === 'function' && (container as Node).contains(node);
  if (
    (active && contains(active)) ||
    (typedIn && (contains(typedIn.field) || isEditableIncapacitated(typedIn.field)))
  ) {
    fieldGone();
  }
}

/** True while single-key shortcuts must wait, because the keys may be the rest of a sentence. */
export function isShortcutSuppressedAfterInvoluntaryBlur(): boolean {
  if (typedIn && isEditableIncapacitated(typedIn.field)) fieldGone();
  return performance.now() < heldUntil;
}

/** Resets guard state and listeners (for unit tests). */
export function resetShortcutGuardForTest(): void {
  if (installedDoc) {
    uninstallFrom(installedDoc);
  }
  letGo();
}

/**
 * True while any modal dialog is open, wherever it was rendered. Global shortcuts check this so
 * they never open the palette or the shortcuts guide over a dialog they do not own.
 */
export function modalDialogOpen(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  return doc.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}
