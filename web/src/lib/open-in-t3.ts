import { createContext, useContext } from 'react';
import { BRAND } from '@dusk/shared/brand';
import { T3_ON_THE_WEB, type OpenInT3, type RouteKind, type T3Health } from '@dusk/shared/types';
import { onDuskComputer } from './dusk-computer';

/*
 * How a thread opens in T3 from this page. Every button that opens one asks here, so all of them lead to the
 * same place, and none is shown that would lead nowhere.
 */

/** The network over which another device opened this page, as far as the page's own address tells. */
function networkOf(hostname: string): RouteKind | null {
  if (hostname.endsWith('.ts.net') || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(hostname)) return 'tailscale';
  return hostname.endsWith('.local') || /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(hostname) ? 'lan' : null;
}

/** An ID as T3 itself writes it into an address. A dot in one would make some servers look for a file. */
const part = (id: string) => encodeURIComponent(id).replace(/[.!~*'()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The address that opens a thread from a page on `hostname`, or null where nothing would open it.
 *
 * - On the computer that runs the server: T3's desktop app when it is installed, else T3's own page there.
 * - On another device: T3's own page at an address that this device reaches, else T3's page on the web, which
 *   leads on to T3's app.
 *
 * T3 on this computer shows the threads of the machines it is linked to on its own page, where the person is signed in.
 */
function threadAddress(machine: string, thread: string, { here, app, machines }: OpenInT3, hostname: string): string | null {
  const to = `${part(machine)}/${part(thread)}`;
  const onTheWeb = `${T3_ON_THE_WEB}/threads/${to}`;
  if (machines[machine]?.linkOut === 'web') return onTheWeb;
  const nearby = onDuskComputer(hostname);
  if (nearby && app) return `t3code://threads/${to}`;
  const network = networkOf(hostname);
  const page = (id: string) => machines[id]?.pages.find(({ kind }) => nearby || kind === network)?.origin;
  const home = machine !== here && machines[machine]?.linked && page(here);
  if (home) return `${home}/linked/${part(here)}/${to}`;
  const own = page(machine);
  if (own) return `${own}/threads/${to}`;
  return nearby ? null : onTheWeb;
}

/** T3's own page on the web for the plans of a machine, where a person signs in to one. */
export const plansPage = (machine: string) => `${T3_ON_THE_WEB}/settings/providers?environmentId=${encodeURIComponent(machine)}`;

/** What a link needs to open a thread. A page gets a tab of its own, so this one stays. T3's app needs none. */
export interface ThreadLink {
  href: string;
  target?: '_blank';
  rel?: 'noopener noreferrer';
}

export interface OpenThread {
  /** Null where nothing would open it from here. Then there is no button. */
  link: ThreadLink | null;
  /** Then where the thread is, such as "T3 on Studio". */
  place: string | null;
}

const onAPage = (href: string): ThreadLink => ({ href, target: '_blank', rel: 'noopener noreferrer' });

/** How a thread opens from this page. The link of something else, such as an issue, opens as it is. */
export function openThread(
  threadLink: string | null | undefined,
  t3: T3Health | undefined,
  hostname = globalThis.window?.location?.hostname ?? ''
): OpenThread {
  const url = (threadLink ?? '').trim();
  const [, named, thread] = /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec(url) ?? [];
  if (!thread) return { link: /^https?:\/\/[^/]/i.test(url) ? onAPage(url) : null, place: null };
  if (!t3?.openIn) return { link: null, place: null };
  const { here } = t3.openIn;
  // A card from before the T3 there had said who it is. Until it does, T3 would not know the thread by this ID.
  const machine = named === 'local' ? here : named;
  const href = machine === 'local' ? null : threadAddress(machine, thread, t3.openIn, hostname);
  if (href) return { link: href.startsWith('http') ? onAPage(href) : { href }, place: null };
  const home = onDuskComputer(hostname) ? 'this computer' : `the computer that runs ${BRAND.name}`;
  return { link: null, place: `T3 on ${machine === here ? home : t3.machines.find(({ id }) => id === machine)?.name ?? 'another computer'}` };
}

/** What the server last said of T3, for every button that opens a thread. */
export const T3State = createContext<T3Health | undefined>(undefined);

/** How threads open from this page. */
export function useOpenInT3(): (threadLink: string | null | undefined) => OpenThread {
  const t3 = useContext(T3State);
  return (threadLink) => openThread(threadLink, t3);
}
