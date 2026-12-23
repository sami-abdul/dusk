import { onDuskComputer } from '@/components/connectors/tool-words';

/** Hosts that name the computer itself, or all of its addresses at once. A phone can open neither. */
const nowhere = (host: string) => onDuskComputer(host) || host === '0.0.0.0' || host === '[::]';

/**
 * The address of this Dusk that a phone can open, or null when none is set. `configured` is
 * `tailscaleUrl` of the settings, which names this computer itself until somebody sets it. The one
 * this page is open at does not count, because the server takes changes from no other address.
 */
export function phoneAddress(configured = ''): string | null {
  try {
    const url = new URL(configured);
    return /^https?:$/.test(url.protocol) && !nowhere(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}
