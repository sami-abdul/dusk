import { toast } from '@/components/liquid-glass/glass-toast';
import { failedWords, isSignedInT3 } from '@/lib/access-api';
import { ApiError } from '@/lib/api';

/** A large picture over a slow network. */
const WITHIN_MS = 120_000;

/** Has T3 ask where to save a file that is fetched with the sign-in of this page. */
async function save(url: URL): Promise<void> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(WITHIN_MS) });
  if (!answer.ok) {
    const said: unknown = await answer.json().catch(() => null);
    const words = (said as { error?: unknown } | null)?.error;
    throw typeof words === 'string' ? new ApiError(words, answer.status) : new Error();
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await answer.blob());
  link.download = url.searchParams.get('path')?.split(/[\\/]/).pop() || 'file';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** T3's window leads a link with a tab of its own to the browser, and after a sign-in here the browser has none. So a file is saved instead. */
export function saveOwnFiles(): () => void {
  /** What is on its way. A second press on it waits for the first. */
  const coming = new Set<string>();
  const pressed = (event: MouseEvent) => {
    // `auxclick` is the middle button, which asks for a new tab too, and the right one.
    if (event.type === 'auxclick' && event.button !== 1) return;
    const link = event.target instanceof Element ? event.target.closest('a[href][target="_blank"]') : null;
    const { origin } = window.location;
    const href = link?.getAttribute('href') ?? '';
    if (!link || event.defaultPrevented || !URL.canParse(href, origin)) return;
    const url = new URL(href, origin);
    if (url.origin !== origin || url.pathname !== '/api/media') return;
    event.preventDefault();
    if (coming.has(url.href)) return;
    coming.add(url.href);
    void isSignedInT3()
      .then((signedIn) => (signedIn ? save(url) : void window.open(url.href, '_blank', 'noopener,noreferrer')))
      .catch((err) => toast.error('Could not open the file', { description: failedWords(err) }))
      .finally(() => coming.delete(url.href));
  };
  window.addEventListener('click', pressed, true);
  window.addEventListener('auxclick', pressed, true);
  return () => {
    window.removeEventListener('click', pressed, true);
    window.removeEventListener('auxclick', pressed, true);
  };
}
