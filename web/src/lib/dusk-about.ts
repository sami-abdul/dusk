import { useEffect } from 'react';
import type { RestartStatusResponse } from '@dusk/shared';
import { apiFetch } from './api';
import { UPDATE_LIMIT_MS } from './away-words';
import { onDuskComputer } from './dusk-computer';

/**
 * What a page remembers of its Dusk, for the time when Dusk cannot be asked. The page that a browser
 * keeps for then reads the same entry: see web/shell/away.html.
 */
export interface DuskAbout {
  /** The name of the computer Dusk runs on. Empty when not known. */
  name: string;
  /** What starts Dusk in a terminal there. Known on that computer only. */
  command: string;
  /** Until when an update that Dusk spoke of is why it is away. 0 when it spoke of none. */
  updateEnds: number;
}

export const ABOUT_KEY = 'command-inbox-about';

export function duskAbout(): DuskAbout {
  try {
    const kept = JSON.parse(localStorage.getItem(ABOUT_KEY) ?? '{}') as Partial<Record<keyof DuskAbout, unknown>> | null;
    const read = (key: 'name' | 'command') => (typeof kept?.[key] === 'string' ? kept[key] : '');
    return { name: read('name'), command: read('command'), updateEnds: Number(kept?.updateEnds) || 0 };
  } catch {
    return { name: '', command: '', updateEnds: 0 };
  }
}

function remember(part: Partial<DuskAbout>): void {
  try {
    localStorage.setItem(ABOUT_KEY, JSON.stringify({ ...duskAbout(), ...part }));
  } catch {
    // Storage can be blocked: the page then says what is known without a name.
  }
}

/** Dusk said that it stops for an update. */
export const rememberUpdate = (): void => remember({ updateEnds: Date.now() + UPDATE_LIMIT_MS });

/** Keeps what is known of Dusk up to date while it answers. Its way of starting can change with each start. */
export function useRememberDusk(hostName: string | undefined, bootId: string | undefined): void {
  useEffect(() => {
    if (hostName) remember({ name: hostName.replace(/\.local$/, '') });
  }, [hostName]);
  useEffect(() => {
    if (bootId) remember({ updateEnds: 0 });
    if (!bootId || !onDuskComputer()) return;
    const leave = new AbortController();
    apiFetch<RestartStatusResponse>('/api/restart', { signal: leave.signal })
      .then(({ command }) => remember({ command }))
      .catch(() => undefined);
    return () => leave.abort();
  }, [bootId]);
}
