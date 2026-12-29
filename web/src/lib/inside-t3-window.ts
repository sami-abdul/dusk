import type { InsideT3Window } from '@dusk/shared';
import { T3_WINDOW } from '@dusk/shared/types';
import { apiFetch } from './api';
import { isInsideT3 } from './inside-t3';

const text = (value: unknown, most: number) => (typeof value === 'string' && value !== '' && value.length <= most ? value : null);

/**
 * What T3's window said of itself, for the server, which keeps the interface in step with T3's version. Null for a
 * window whose interface has no word of a folder that Dusk made: such a one is kept in step by somebody else.
 */
export function windowSaid(data: unknown): InsideT3Window | null {
  const said = data as Record<string, unknown> | null;
  if (typeof said !== 'object' || said?.type !== 'command-inbox:there') return null;
  const key = text(said.key, 100);
  if (!key) return null;
  const opened = typeof said.opened === 'number' && Number.isFinite(said.opened) && said.opened >= 0 ? said.opened : null;
  return { app: text(said.app, 79), next: text(said.next, 79), interface: text(said.interface, 79), key, opened };
}

/** Tells the server what T3's window says, each time it says something. Once it could not be told, the next word does. */
export function followT3Window(): void {
  if (!isInsideT3()) return;
  window.addEventListener('message', ({ source, origin, data }) => {
    if (source !== window.parent || origin !== T3_WINDOW) return;
    const said = windowSaid(data);
    if (said) void apiFetch('/api/inside-t3/window', { method: 'POST', body: JSON.stringify(said) }).catch(() => {});
  });
}
