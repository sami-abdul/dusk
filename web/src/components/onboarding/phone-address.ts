import { onDuskComputer } from '@/components/connectors/tool-words';

/** Hosts that name the computer itself, or all of its addresses at once. A phone can open neither. */
const nowhere = (host: string) => onDuskComputer(host) || host === '0.0.0.0' || host === '[::]';

function reachable(address: string): string | null {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) && !nowhere(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * An address of this Dusk that a phone can open, or null when none is known. `configured` is
 * `tailscaleUrl` of the settings, which names this computer itself until somebody sets it. It goes
 * before the address this page is open at, because the server takes changes from no other address.
 */
export const phoneAddress = (configured = '', page = globalThis.window?.location?.origin ?? ''): string | null =>
  reachable(configured) ?? reachable(page);
