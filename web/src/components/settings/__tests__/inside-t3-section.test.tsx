import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InsideT3Here, InsideT3State } from '@dusk/shared';
import { windowSaid } from '@/lib/inside-t3-window';
import { words } from '../../access/__tests__/browser';
import { call, findAll, mount, settle, stubWindow, unmountAll, type Mounted } from '../../onboarding/__tests__/harness';
import { againIn, InsideT3Section } from '../InsideT3Section';

const LISTING = 'https://example.test/dusk.json';
const here = (more: Partial<InsideT3Here> = {}): InsideT3Here => ({
  here: true, listing: LISTING, app: true, phase: 'none', path: null, version: null, t3: '0.1.18', getting: null, better: null, problem: null, busy: false, tells: true, menuHides: false, ...more,
});
const placed = { path: '/Users/me/.dusk-inside-t3/interface', version: '0.1.18' };

let state: InsideT3State;
let next: InsideT3State;
const http = vi.fn<typeof fetch>();
const calls = () => http.mock.calls.map(([url, init]) => [init?.method ?? 'GET', String(url), init?.body ?? ''].join(' ').trim());

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  stubWindow();
  Object.assign(window, { location: { protocol: 'https:', hostname: 'studio.example.ts.net', origin: 'https://studio.example.ts.net' } });
  http.mockReset().mockImplementation(async (_, init) => {
    if (init?.method && init.method !== 'GET') state = next;
    return Response.json(state);
  });
});
afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = async (first: InsideT3State) => {
  state = first;
  const screen = await mount(() => InsideT3Section());
  await settle();
  return screen;
};
const reads = (screen: Mounted) => words(screen.markup()).replaceAll('&gt;', '>');
const buttons = (screen: Mounted) => findAll(screen.view(), (el) => typeof el.props.onClick === 'function' && typeof el.props.children === 'string');
const names = (screen: Mounted) => buttons(screen).map((one) => one.props.children);
const press = async (screen: Mounted, name: string) => {
  await call(buttons(screen).find((one) => one.props.children === name)!.props.onClick);
  await settle();
};

describe('"In T3" in Settings', () => {
  it('has one thing to press in each state', async () => {
    for (const [now, label] of [
      [here(), ['Set it up']],
      [here({ phase: 'ready', ...placed }), ['Take it away']],
      [here({ phase: 'used', ...placed }), ['Take it away']],
      [here({ phase: 'used', ...placed, better: { version: '0.1.19', is: 'here', why: null } }), ['Load it now', 'Take it away']],
      [here({ phase: 'used', ...placed, better: { version: '0.1.19', is: 'coming', why: null } }), ['Take it away']],
      [here({ phase: 'none', problem: 'This computer does not reach GitHub.' }), ['Try again']],
      [here({ phase: 'used', ...placed, problem: 'Two T3 Code apps are open.' }), ['Take it away', 'Try again']],
      [here({ phase: 'leaving', ...placed, tells: false, problem: 'A file is in the way.' }), ['Keep it', 'Try again']],
      [here({ phase: 'waiting' }), ['Take it away']],
      [here({ phase: 'leaving', ...placed }), ['Keep it']],
      [here({ phase: 'leaving', ...placed, tells: false }), ['Keep it', 'Remove the files']],
    ] as const) {
      const screen = await open(now);
      expect(names(screen), JSON.stringify(now)).toEqual(label);
      await unmountAll();
    }
  });

  it('leads from the press over the download to the three steps', async () => {
    const screen = await open(here());
    expect(reads(screen)).toContain('not affiliated with, endorsed by or maintained by T3 Tools, Inc.');
    next = here({ phase: 'getting', getting: { version: '0.1.18', done: 4_000_000, of: 12_000_000 } });
    await press(screen, 'Set it up');
    expect(calls().at(-1)).toBe('POST /api/inside-t3');
    expect(reads(screen)).toContain('4.0 of 12 MB');
    state = here({ phase: 'ready', ...placed, menuHides: true });
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    await settle();
    const text = reads(screen);
    for (const word of ['View > Use Custom Frontend…', placed.path, 'Trust and Use', 'Tap Alt']) expect(text).toContain(word);
    state = here({ phase: 'used', ...placed });
    await act(() => vi.advanceTimersByTimeAsync(2_600));
    await settle();
    expect(reads(screen)).toContain('In use');
    expect(reads(screen)).toContain('for T3 Code 0.1.18');
  });

  it('names what T3 needs when it is newer than the newest build', async () => {
    expect(reads(await open(here({ phase: 'used', ...placed, better: { version: '0.1.20', is: 'coming', why: null } }))))
      .toContain('T3 Code is at 0.1.20, and there is no build for it yet. T3 goes on with the one for 0.1.18. The new one comes by itself.');
  });

  it('asks for the menu first when it is taken away', async () => {
    const screen = await open(here({ phase: 'used', ...placed }));
    next = here({ phase: 'leaving', ...placed });
    await press(screen, 'Take it away');
    expect(calls().at(-1)).toBe('POST /api/inside-t3/leaving {"leaving":true}');
    expect(reads(screen)).toContain('View > Restore Bundled Frontend');
  });

  it('shows the one command for another computer, and no button', async () => {
    const screen = await open({ here: false, listing: LISTING });
    expect(reads(screen)).toContain(`npx t3extensions@latest install ${LISTING}`);
    expect(reads(screen)).toContain('https://studio.example.ts.net');
    expect(names(screen)).toEqual([]);
    await unmountAll();
    // Dusk's own computer has no T3 app, and 127.0.0.1 would lead nowhere on the one that has.
    Object.assign(window, { location: { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:8470' } });
    const own = reads(await open(here({ app: false })));
    expect(own).toContain('begins with https');
    expect(own).not.toContain('127.0.0.1');
    await unmountAll();
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', maxTouchPoints: 5 });
    expect((await open({ here: false, listing: LISTING })).markup()).toBe('');
  });

  it('asks again only while something can change by itself', () => {
    expect([here(), here({ phase: 'used', ...placed }), null, { here: false, listing: LISTING } as const].map(againIn)).toEqual([null, null, null, null]);
    expect(againIn(here({ phase: 'used', ...placed, busy: true }))).toBe(1_000);
    expect([here({ phase: 'ready' }), here({ phase: 'leaving' }), here({ phase: 'waiting' })].every((one) => againIn(one) !== null)).toBe(true);
  });
});

describe('What T3\'s window says', () => {
  it('goes to the server only with the word of a folder, and only what is as agreed', () => {
    const there = { type: 'command-inbox:there', app: '0.1.19', next: null, interface: '0.1.18', key: 'word', opened: 900, parts: 'x', draws: ['count'] };
    expect(windowSaid(there)).toEqual({ app: '0.1.19', next: null, interface: '0.1.18', key: 'word', opened: 900 });
    expect(windowSaid({ ...there, app: 7, opened: '900' })).toMatchObject({ app: null, opened: null });
    for (const other of [null, 'there', { type: 'command-inbox:there' }, { ...there, key: null }, { ...there, key: 'x'.repeat(101) }, { ...there, type: 'command-inbox:look' }]) expect(windowSaid(other)).toBeNull();
  });
});
