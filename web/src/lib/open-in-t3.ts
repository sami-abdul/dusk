import { createContext, useContext } from 'react';
import { BRAND } from '@dusk/shared/brand';
import { isPhone, T3_ON_THE_WEB, type OpenInT3, type RouteKind, type T3Health } from '@dusk/shared/types';
import { onDuskComputer } from './dusk-computer';
import { isInsideT3, openInThisWindow } from './inside-t3';
import { thisDevice } from './this-device';

/*
 * How a thread opens in T3 from this page. Every button that opens one asks here, so all of them lead to the
 * same place, and none is shown that would lead nowhere.
 */

/**
 * The network over which another device opened this page, as far as the page's own address tells. A name without a dot is
 * one of a local network, but nobody can tell where Tailscale is in use, which gives its machines such names too.
 */
function networkOf(hostname: string, machines: OpenInT3['machines']): RouteKind | null {
  if (hostname.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(hostname)) return 'tailscale';
  if (/\.local$|^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(hostname)) return 'lan';
  const onTailscale = Object.values(machines).some(({ pages }) => pages.some(({ kind }) => kind === 'tailscale'));
  return /^[^.:]+$/.test(hostname) && !onTailscale ? 'lan' : null;
}

/** An ID as T3 itself writes it into an address. A dot in one would make some servers look for a file. */
const part = (id: string) => encodeURIComponent(id).replace(/[.!~*'()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The thread on T3's own page, at an address that a page on `hostname` reaches too. Nothing where there is none. T3 on
 * this computer shows the threads of the machines it is linked to on its own page, where the person is signed in.
 */
function ownPage(machine: string, thread: string, { here, machines }: OpenInT3, hostname: string): string | undefined {
  const to = `${part(machine)}/${part(thread)}`;
  const nearby = onDuskComputer(hostname);
  const network = networkOf(hostname, machines);
  // A computer on two networks of one kind has an address in each. The one this page came from is surely reached.
  const page = (id: string) => {
    const pages = machines[id]?.pages ?? [];
    return (pages.find(({ origin }) => new URL(origin).hostname === hostname) ?? pages.find(({ kind }) => nearby || kind === network))?.origin;
  };
  const home = machine !== here && machines[machine]?.linked && page(here);
  if (home) return `${home}/linked/${part(here)}/${to}`;
  const own = page(machine);
  return own && `${own}/threads/${to}`;
}

/** T3's own page on the web for the plans of a machine, where a person signs in to one. */
export const plansPage = (machine: string) => `${T3_ON_THE_WEB}/settings/providers?environmentId=${encodeURIComponent(machine)}`;

/** What a link needs to open a thread. A page gets a tab of its own, so this one stays. T3's app needs none. */
export interface ThreadLink {
  href: string;
  target?: '_blank';
  rel?: 'noopener noreferrer';
}

/** Opens it as a press on a link does. */
export function follow({ href, target }: ThreadLink): void {
  if (target) window.open(href, target, 'noopener,noreferrer');
  else if (!openInThisWindow(href)) window.location.assign(href);
}

export interface OpenThread {
  /** Null where nothing would open it from here. Then there is no button. */
  link: ThreadLink | null;
  /**
   * The thread on T3's own page, where `link` leads to T3's app and nobody knows whether that shows it: on a phone, which
   * may have T3 in the browser alone, and here for a machine that the T3 on this computer does not link to.
   */
  inBrowser: ThreadLink | null;
  /** Without a link, where the thread is, such as "T3 on Studio". */
  place: string | null;
}

const namedIn = (threadLink: string | null | undefined) => /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec((threadLink ?? '').trim()) ?? [];
/** The machine that a thread is on, as its link names it. `local` is this computer. */
export const machineIn = (threadLink: string | null | undefined): string | undefined => namedIn(threadLink)[1];

/** The words for `link` on a card. Beside `inBrowser` it names the app. */
export const threadWords = (inBrowser: ThreadLink | null) => (inBrowser ? "Open in T3's app" : 'Open in T3');
export const IN_THE_BROWSER = 'Open T3 in the browser';

const NOWHERE: OpenThread = { link: null, inBrowser: null, place: null };
const onAPage = (href: string): ThreadLink => ({ href, target: '_blank', rel: 'noopener noreferrer' });

/**
 * How a thread opens from this page. The link of something else, such as an issue, opens as it is.
 *
 * - On the computer that runs the server: T3's desktop app when it is installed, else T3's own page there. The app says
 *   so itself when it is not connected to the machine.
 * - On a phone: T3's app, which takes over the address of T3's page on the web and no other one.
 * - On another computer: T3's own page at an address it reaches, else T3's page on the web, which leads on to the app.
 */
export function openThread(
  threadLink: string | null | undefined,
  t3: T3Health | undefined,
  hostname = globalThis.window?.location?.hostname ?? '',
  device = thisDevice().device
): OpenThread {
  const url = (threadLink ?? '').trim();
  const [, named, thread] = namedIn(threadLink);
  if (!thread) return { ...NOWHERE, link: /^https?:\/\/[^/]/i.test(url) ? onAPage(url) : null };
  if (!t3?.openIn) return NOWHERE;
  const { here, app, machines } = t3.openIn;
  const nearby = onDuskComputer(hostname);
  // A card from before the T3 there had said who it is. Until it does, T3 would not know the thread by this ID.
  const machine = named === 'local' ? here : named;
  if (machine !== 'local') {
    const to = `${part(machine)}/${part(thread)}`;
    const onTheWeb = onAPage(`${T3_ON_THE_WEB}/threads/${to}`);
    if (machines[machine]?.linkOut === 'web') return { ...NOWHERE, link: onTheWeb };
    const address = ownPage(machine, thread, t3.openIn, hostname);
    const own = address ? onAPage(address) : null;
    // In the window of T3's app it is there, also where the server did not find it or listens at another address.
    if (isInsideT3() || (nearby && app)) {
      const known = machine === here || machines[machine]?.linked;
      return { ...NOWHERE, link: { href: `t3code://threads/${to}` }, inBrowser: known ? null : own };
    }
    if (!nearby && isPhone(device)) return { ...NOWHERE, link: onTheWeb, inBrowser: own };
    if (own || !nearby) return { ...NOWHERE, link: own ?? onTheWeb };
  }
  const home = nearby ? 'this computer' : `the computer that runs ${BRAND.name}`;
  return { ...NOWHERE, place: `T3 on ${machine === here ? home : t3.machines.find(({ id }) => id === machine)?.name ?? 'another computer'}` };
}

/** What the server last said of T3, for every button that opens a thread. */
export const T3State = createContext<T3Health | undefined>(undefined);

/**
 * What a person should know before they type a secret into this page, or null: over plain http others on its network can
 * read along. Tailscale lets nobody do that, and on the computer the server runs on there is no network between them.
 */
export function readAlong(t3: T3Health | undefined, { protocol, hostname }: Partial<Pick<Location, 'protocol' | 'hostname'>> = globalThis.window?.location ?? {}): string | null {
  if (protocol !== 'http:' || !hostname || onDuskComputer(hostname)) return null;
  const network = networkOf(hostname, t3?.openIn?.machines ?? {});
  if (network === 'tailscale') return null;
  const others = 'others on the same network could read what you type here.';
  return network || hostname.includes('.') ? `The address of this page starts with http, so ${others}` : `Unless you opened this page over Tailscale, ${others}`;
}

/** How threads open from this page. */
export function useOpenInT3(): (threadLink: string | null | undefined) => OpenThread {
  const t3 = useContext(T3State);
  return (threadLink) => openThread(threadLink, t3);
}
