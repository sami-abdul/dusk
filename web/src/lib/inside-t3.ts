import { T3_WINDOW } from '@dusk/shared/types';

/*
 * T3's desktop app can show this page in a frame of its own window, when a person built its interface with
 * `scripts/inside-t3.sh`. A frame cannot open one of T3's threads by its address, so it asks the window around it.
 * What it says goes to T3's window alone: the browser delivers it to no other page.
 */

export const isInsideT3 = () => globalThis.window !== undefined && window.parent !== window && window.location?.ancestorOrigins?.[0] === T3_WINDOW;
const say = (words: object) => window.parent.postMessage(words, T3_WINDOW);

/** Has T3 open a thread in the window around this page. False where there is none, or for another address. */
export function openInThisWindow(href: string): boolean {
  const [, machine, thread] = /^t3code:\/\/threads\/([^/?#]+)\/([^/?#]+)$/.exec(href) ?? [];
  if (!machine || !thread || !isInsideT3()) return false;
  try {
    say({ type: 'command-inbox:thread', machine: decodeURIComponent(machine), thread: decodeURIComponent(thread) });
    return true;
  } catch {
    // No name of T3's, such as a lone "%". The browser says what it makes of that.
    return false;
  }
}

/** Tells T3 that this page is here, now and when asked, since a frame does not say what it holds. Leads links to threads there. */
export function speakToT3(): void {
  if (!isInsideT3()) return;
  const here = () => say({ type: 'command-inbox:here' });
  here();
  window.addEventListener('message', ({ source, data }) => {
    if (source === window.parent && data?.type === 'command-inbox:there') here();
  });
  // On the way down: a panel that lies over the page keeps the presses inside it from coming up to the window.
  window.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (link && !event.defaultPrevented && openInThisWindow(link.getAttribute('href')!)) event.preventDefault();
  }, true);
}
