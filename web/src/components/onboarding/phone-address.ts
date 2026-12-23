import { onDuskComputer } from '@/components/connectors/tool-words';

/** Hosts that name the computer itself, or all of its addresses at once. A phone can open neither. */
const nowhere = (host: string) => onDuskComputer(host) || host === '0.0.0.0' || host === '[::]';

/**
 * An address of this Dusk that a phone can open, or null when none is known. The address this page is
 * open at goes first, since it has just worked from a device. `configured` is `tailscaleUrl` of the
 * settings, which names this computer itself until somebody sets it.
 */
export function phoneAddress(configured = '', page = globalThis.window?.location?.origin ?? ''): string | null {
  for (const address of [page, configured]) {
    if (!URL.canParse(address)) continue;
    const url = new URL(address);
    if (/^https?:$/.test(url.protocol) && !nowhere(url.hostname)) return url.origin;
  }
  return null;
}
