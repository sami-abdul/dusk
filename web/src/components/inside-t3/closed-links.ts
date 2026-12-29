import { toast } from '@/components/liquid-glass/glass-toast';
import { copyText } from '@/lib/copy-text';

/** What the links that T3's window opens in no program lead to. */
const NAMES: Record<string, string> = { mailto: 'Mail address', tel: 'Number' };

/** T3's window opens web pages in the browser and no other program. So a mail address or a number is copied when it is pressed. */
export function copyClosedLinks(): () => void {
  const pressed = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const [, kind, rest] = /^(mailto|tel):([^?]+)/i.exec(link?.getAttribute('href') ?? '') ?? [];
    if (!kind || event.defaultPrevented) return;
    event.preventDefault();
    let words = rest;
    try {
      words = decodeURIComponent(rest);
    } catch {
      // As it stands then.
    }
    void copyText(words).then((copied) => {
      if (copied) toast.success(`${NAMES[kind.toLowerCase()]} copied`, { description: words });
      else toast.error('Could not copy it', { description: words });
    });
  };
  window.addEventListener('click', pressed, true);
  return () => window.removeEventListener('click', pressed, true);
}
