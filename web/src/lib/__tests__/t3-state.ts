import type { OpenInT3, T3Health, ThreadPages } from '@dusk/shared';

/** A machine whose threads open in a browser at the given addresses. */
export const pages = (...addresses: [kind: ThreadPages['pages'][number]['kind'], origin: string][]): ThreadPages =>
  ({ linkOut: 'app', linked: false, pages: addresses.map(([kind, origin]) => ({ kind, origin })) });

/**
 * What the server says of a T3 that runs on this computer without its app, such as one that is open in a browser.
 * It is reached at 127.0.0.1, and by other devices over Tailscale and the local network. "Studio" is linked to it.
 */
export function t3State(change: Partial<OpenInT3> = {}): T3Health {
  const machine = (id: string, name: string, thisDevice: boolean) =>
    ({ id, name, thisDevice, kind: 'desktop' as const, state: 'connected' as const, route: null, reason: null, silent: false, lastSuccessAt: null });
  return {
    state: 'connected', otherProfile: false,
    machines: [machine('laptop', 'Laptop', true), machine('studio', 'Studio', false)],
    openIn: {
      here: 'laptop', app: false,
      machines: {
        laptop: pages(['local', 'http://127.0.0.1:3773'], ['tailscale', 'https://laptop.example.ts.net'], ['lan', 'http://192.168.1.20:3773']),
        studio: { ...pages(['tailscale', 'https://studio.example.ts.net']), linked: true },
      },
      ...change,
    },
  };
}
