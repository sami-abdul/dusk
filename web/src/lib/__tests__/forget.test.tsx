import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeStorage } from '@/components/access/__tests__/browser';

const reload = vi.fn();
const session = () => window.sessionStorage as unknown as FakeStorage;
const local = () => window.localStorage as unknown as FakeStorage;
let caches: Set<string>;
let alerts: string[];

/** What a phone holds, and a page that starts there. */
function open(kept: { session?: Record<string, string>; local?: Record<string, string> } = {}) {
  caches = new Set(['pages']);
  alerts = ['Pick the retry limit'];
  vi.stubGlobal('window', {
    sessionStorage: new FakeStorage(kept.session), localStorage: new FakeStorage(kept.local),
    location: { reload }, caches: { keys: async () => [...caches], delete: async (name: string) => caches.delete(name) },
  });
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: async () => ({ getNotifications: async () => alerts.map((text) => ({ close: () => { alerts = alerts.filter((one) => one !== text); } })) }),
    },
  });
}
/** The page loads, and runs this file for the first time. */
const start = async () => {
  vi.resetModules();
  return import('@/lib/forget');
};
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => reload.mockClear());
afterEach(() => vi.unstubAllGlobals());

describe('A phone that is not let in any more', () => {
  const HELD = { session: { 'ci.draft.card-1': 'Three retries, then stop.' }, local: { 'command-inbox-theme-v2': 'dark', 'command-inbox-alerts-off': '1', 'ci.comms.sort': 'name' } };

  it('drops all it holds but what was chosen for the device itself, and loads the page again', async () => {
    open(HELD);
    const { forget } = await start();
    expect(forget(true)).toBe(true);
    await settled();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(local().all()).toEqual({ 'command-inbox-theme-v2': 'dark', 'command-inbox-alerts-off': '1' });
    expect(Object.values(session().all()).join()).not.toContain('retries');
    expect([...caches]).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it('finishes that as the page starts again, and does not load it a second time', async () => {
    open(HELD);
    (await start()).forget(true);
    // The old page still writes what was typed, as it does whenever it goes.
    session().setItem('ci.draft.card-1', 'Three retries, then stop.');
    const { forget } = await start();
    expect(session().all()).toEqual({});
    expect(forget(false)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('loads the page again when it found something as it started, although it showed nothing yet', async () => {
    open(HELD);
    expect((await start()).forget(false)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('stays where it is when it never held anything', async () => {
    open({ local: { 'command-inbox-theme-v2': 'dark' } });
    expect((await start()).forget(false)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('manages without storage, caches and alerts', async () => {
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('window', {
      get sessionStorage() { throw new Error('Blocked'); }, get localStorage() { throw new Error('Blocked'); }, location: { reload },
    });
    const { forget } = await start();
    expect(forget(true)).toBe(true);
    expect(forget(false)).toBe(false);
    await settled();
  });

  it('leaves everything alone until then', async () => {
    open(HELD);
    await start();
    await settled();
    expect(session().all()).toEqual(HELD.session);
    expect(local().all()).toEqual(HELD.local);
    expect(caches.size).toBe(1);
    expect(alerts).toHaveLength(1);
  });
});
