/**
 * Guards global non-modifier keyboard shortcuts against firing right after a focused editable
 * field (`input`, `textarea`, `select`, `contenteditable`) is unexpectedly removed or disabled
 * (for example, when an open card is externally closed/snoozed/hidden while the operator is
 * mid-sentence in its reply composer).
 *
 * Browsers do NOT reliably fire `blur`/`focusout` when a focused element is unmounted from the
 * DOM, so we track `lastFocusedEditable` via a capture-phase document `focusin` listener and
 * latch suppression when that element disconnects (or its container unmounts) until the operator
 * intentionally interacts again (`pointerdown`, intentional `focusin`, or `Escape`).
 */

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

let installedDoc: Document | null = null;
let lastFocusedEditable: HTMLElement | null = null;
let involuntaryBlurLocked = false;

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

function handleFocusIn(event: Event): void {
  const editable = isEditableTarget(event.target);
  if (editable) {
    lastFocusedEditable = editable;
    involuntaryBlurLocked = false;
  } else {
    lastFocusedEditable = null;
    involuntaryBlurLocked = false;
  }
}

function handlePointerDown(): void {
  lastFocusedEditable = null;
  involuntaryBlurLocked = false;
}

function handleKeyDown(event: Event): void {
  if ((event as KeyboardEvent).key === 'Escape') {
    lastFocusedEditable = null;
    involuntaryBlurLocked = false;
  }
}

function uninstallFrom(doc: Document): void {
  if (installedDoc !== doc) return;
  doc.removeEventListener('focusin', handleFocusIn, true);
  doc.removeEventListener('pointerdown', handlePointerDown, true);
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
  targetDoc.addEventListener('pointerdown', handlePointerDown, true);
  targetDoc.addEventListener('keydown', handleKeyDown, true);
  return () => uninstallFrom(targetDoc);
}

export function ensureShortcutGuardInstalled(doc?: Document): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc || typeof targetDoc.addEventListener !== 'function') return;
  if (installedDoc === targetDoc) return;
  installShortcutGuard(targetDoc);
}

/**
 * Latches involuntary-blur suppression when a container (such as `CardDetail`) unmounts while an
 * editable element inside it held focus or was the tracked active editable.
 */
export function notifyEditableContainerUnmounting(container: ParentNode | null): void {
  if (!container) return;
  const active =
    typeof document !== 'undefined' && document.activeElement
      ? isEditableTarget(document.activeElement)
      : null;
  const contains = (node: Node): boolean =>
    typeof (container as Node).contains === 'function' && (container as Node).contains(node);
  const containedActive = Boolean(active && contains(active));
  const containedTracked = Boolean(
    lastFocusedEditable &&
      (contains(lastFocusedEditable) || isEditableIncapacitated(lastFocusedEditable))
  );
  if (containedActive || containedTracked) {
    involuntaryBlurLocked = true;
    lastFocusedEditable = null;
  }
}

/**
 * Returns `true` when global non-modifier shortcuts must be suppressed because a focused editable
 * element disappeared or was disabled without an intentional blur/click/Escape.
 */
export function isShortcutSuppressedAfterInvoluntaryBlur(): boolean {
  if (involuntaryBlurLocked) return true;
  if (lastFocusedEditable !== null && isEditableIncapacitated(lastFocusedEditable)) {
    involuntaryBlurLocked = true;
    lastFocusedEditable = null;
    return true;
  }
  return false;
}

/** Resets guard state and listeners (for unit tests). */
export function resetShortcutGuardForTest(): void {
  if (installedDoc) {
    uninstallFrom(installedDoc);
  }
  lastFocusedEditable = null;
  involuntaryBlurLocked = false;
}

/**
 * True while any modal dialog is open, wherever it was rendered. Global shortcuts check this so
 * they never open the palette or the shortcuts guide over a dialog they do not own.
 */
export function modalDialogOpen(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  return doc.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}
