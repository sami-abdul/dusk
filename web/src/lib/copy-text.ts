/** What an awaited answer needs to put text on the clipboard. */
export type TextClipboard = Pick<Clipboard, 'writeText'> & Partial<Pick<Clipboard, 'write'>>;

/** A browser has no clipboard for a page that came over plain http. */
export const pageClipboard = (): TextClipboard | undefined => (typeof navigator === 'undefined' ? undefined : navigator.clipboard);

/** Puts text on the clipboard, also where the browser offers none or refuses it. Says whether it worked. */
export async function copyText(text: string, clipboard = pageClipboard()): Promise<boolean> {
  try {
    if (clipboard) {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused: try the older way.
  }
  return copySelected(text);
}

/** The older way: the browser copies what is selected, so the text goes into a field that nobody sees. */
function copySelected(text: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const before = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  // 16px, or an iPhone zooms in.
  Object.assign(field.style, { position: 'fixed', top: '0', left: '0', opacity: '0', fontSize: '16px' });
  // A window that covers the page lets nothing outside it have the keyboard.
  (before?.closest('dialog, [role="dialog"]') ?? document.body).appendChild(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    // An iPhone selects nothing with `select` alone.
    field.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    (before as HTMLElement | null)?.focus?.({ preventScroll: true });
  }
}
