import { T3_WINDOW } from '@dusk/shared/types';

/*
 * T3's desktop app can show this page in a frame of its own window, when a person built its interface with
 * `scripts/inside-t3.sh`. A frame cannot open one of T3's threads by its address, so it asks the window around it.
 * What it says goes to T3's window alone: the browser delivers it to no other page.
 */

const isInsideT3 = () => globalThis.window !== undefined && window.parent !== window && window.location.ancestorOrigins?.[0] === T3_WINDOW;
const say = (words: object) => window.parent.postMessage(words, T3_WINDOW);

/** Has T3 open a thread in the window around this page. False where there is none, or for another address. */
export function openInThisWindow(href: string): boolean {
  const [, machine, thread] = /^t3code:\/\/threads\/([^/?#]+)\/([^/?#]+)$/.exec(href) ?? [];
  if (!machine || !thread || !isInsideT3()) return false;
  say({ type: 'command-inbox:thread', machine: decodeURIComponent(machine), thread: decodeURIComponent(thread) });
  return true;
}

/** Tells T3 that this page is here, since a frame does not say whether it loaded, and leads links to threads there. */
export function speakToT3(): void {
  if (!isInsideT3()) return;
  say({ type: 'command-inbox:here' });
  window.addEventListener('click', (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (link && !event.defaultPrevented && openInThisWindow(link.getAttribute('href')!)) event.preventDefault();
  });
}
