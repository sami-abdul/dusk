import { thisDevice } from './this-device';

/** T3 on the web. */
export const T3_WEB = 'https://app.t3.codes';

/** The web address of a thread, or null for one of a machine Dusk has no ID of. T3's phone app opens it, and without the app T3's page does. */
export function webThread(link: string): string | null {
  const [, machine, thread] = /^t3-thread:\/\/v2\/([^/]+)\/(.+)$/.exec(link) ?? [];
  if (!machine || !thread || machine === 'local' || machine === 'thread') return null;
  const encode = (id: string) => encodeURIComponent(id).replaceAll('.', '%2E');
  return `${T3_WEB}/threads/${encode(machine)}/${encode(thread)}`;
}

/** A thread's link as this device can open it. Only T3's app for computers takes `t3-thread:` links, and a press on one on a phone or a tablet does nothing. */
export const threadLinkHere = (link: string): string | null =>
  ['iphone', 'ipad', 'android'].includes(thisDevice().device) ? webThread(link) : link;
