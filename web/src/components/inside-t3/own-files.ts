import { toast } from '@/components/liquid-glass/glass-toast';
import { failedWords, isSignedInT3 } from '@/lib/access-api';
import { ApiError } from '@/lib/api';

/** Has T3 ask where to save a file that is fetched with the sign-in of this page. */
async function save(url: URL): Promise<void> {
  const answer = await fetch(url);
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
  const pressed = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a[href][target="_blank"]') : null;
    const { origin } = window.location;
    const href = link?.getAttribute('href') ?? '';
    if (!link || event.defaultPrevented || !URL.canParse(href, origin)) return;
    const url = new URL(href, origin);
    if (url.origin !== origin || url.pathname !== '/api/media') return;
    event.preventDefault();
    void isSignedInT3().then(async (signedIn) => {
      if (!signedIn) return void window.open(url.href, '_blank', 'noopener,noreferrer');
      await save(url).catch((err) => toast.error('Could not save the file', { description: failedWords(err) }));
    });
  };
  window.addEventListener('click', pressed, true);
  return () => window.removeEventListener('click', pressed, true);
}
