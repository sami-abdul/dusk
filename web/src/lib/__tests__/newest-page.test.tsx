import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { toast } from '@/components/liquid-glass/glass-toast';
import { call, mount, settle, unmountAll } from '@/components/onboarding/__tests__/harness';
import { watchDusk } from '@/lib/away';
import { registerUnsentWorkGuard } from '@/lib/chunk-recovery';
import { PAUSE_MS, useNewestPage } from '@/lib/newest-page';
import { reach } from '@/lib/reach';

const PLACE = '/?view=comms&comms=c1';
const STEP_BACK = { uiLayer: 1 };

/** The names of the files that this page is made of, and of those that Dusk gives out. */
let own: string;
let given: string;
let store: Map<string, string>;
let open: boolean | 'chat';
let page: EventTarget & { activeElement: unknown };
const reload = vi.fn();
const replaceState = vi.fn();
const said = vi.spyOn(toast, 'success').mockReturnValue('');

/** A field for words, or one that is only ticked or picked. */
class Element {
  value = '';
  isConnected = true;
  constructor(private readonly takesWords = true) {}
  matches = () => this.takesWords;
}

const files = (name: string) => [`/assets/index-${name}.js`, `/assets/index-${name}.css`];
const answers: Record<string, () => unknown> = {
  '/': () => `<script type="module" crossorigin src="${files(given)[0]}"></script><link rel="stylesheet" crossorigin href="${files(given)[1]}">`,
  '/api/about': () => ({ version: { name: '2026-12-24 (d45abff)', changed: false } }),
  '/api/health': () => ({ ok: true }),
};

/** Each test begins a day later, because the page remembers when somebody last touched it. */
let day = new Date(2026, 11, 24).getTime();

beforeEach(() => {
  vi.useFakeTimers({ now: (day += 86_400_000) });
  [own, given, open, store] = ['old', 'old', false, new Map()];
  page = Object.assign(new EventTarget(), {
    hidden: false, activeElement: null, body: { nodeType: 1 },
    querySelector: (selector: string) => (open === 'chat' ? !selector.includes('[role="dialog"]:not([data-maintenance-chat])') : open) ? {} : null,
    querySelectorAll: () => [
      { getAttribute: (name: string) => (name === 'src' ? files(own)[0] : null) },
      { getAttribute: (name: string) => (name === 'href' ? files(own)[1] : null) },
    ],
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Element', Element);
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    HTMLIFrameElement: class {}, location: { hostname: '127.0.0.1', reload }, history: { state: STEP_BACK, replaceState },
    sessionStorage: {
      get length() { return store.size; }, key: (at: number) => [...store.keys()][at] ?? null,
      getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    },
  }));
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const body = answers[url]!();
    return { ok: true, status: 200, headers: new Headers({ 'content-type': typeof body === 'string' ? 'text/html' : 'application/json' }), text: async () => body, json: async () => body };
  }));
});

afterEach(async () => {
  await unmountAll();
  for (const mock of [reload, replaceState, said]) mock.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Opens the page, and gives what the line on top gets of it. */
let setBusy: (busy: boolean) => void;
let setRefused: (refused: boolean) => void;
async function show() {
  let button: (() => void) | null = null;
  await mount(() => {
    const [busy, holdBusy] = useState(false);
    const [refused, holdRefused] = useState(false);
    [setBusy, setRefused] = [holdBusy, holdRefused];
    button = useNewestPage(busy, refused, () => PLACE);
    return null;
  });
  await settle();
  return () => button;
}

async function comesBack() {
  const live = watchDusk(() => {});
  live.broken();
  await call(() => live.alive());
  await settle();
  live.stop();
}
const pass = (ms: number) => call(() => vi.advanceTimersByTimeAsync(ms));

describe('the page of the version that runs', () => {
  it('takes the place of an older one by itself, and comes back to the same place', async () => {
    const button = await show();
    given = 'new';
    await comesBack();
    expect(reload).toHaveBeenCalledOnce();
    expect(replaceState).toHaveBeenCalledWith(STEP_BACK, '', PLACE);
    expect(button()).not.toBeNull();
    // However long the new page takes to load.
    await pass(60_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('stays when Dusk only started again', async () => {
    const button = await show();
    await comesBack();
    await pass(PAUSE_MS);
    expect(reload).not.toHaveBeenCalled();
    expect(button()).toBeNull();
    expect(said).not.toHaveBeenCalled();
  });

  const typed = new Element();
  const type = (value: string) => {
    typed.value = value;
    page.dispatchEvent(Object.defineProperty(new Event('input'), 'target', { value: typed }));
  };
  let answer = () => {};
  let release = () => {};
  it.each<[string, () => void, () => void]>([
    ['text in a field', () => type('Yes, but'), () => type('')],
    ['a field in use', () => { page.activeElement = new Element(); }, () => { page.activeElement = null; }],
    ['an open window', () => { open = true; }, () => { open = false; }],
    ['cards that are selected', () => setBusy(true), () => setBusy(false)],
    ['a dictation', () => { release = registerUnsentWorkGuard(() => true); }, () => release()],
    ['a reply on its way', () => {
      const fetched = fetch;
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (init?.method === 'POST'
        ? new Promise((done) => { answer = () => done({ ok: true, status: 200, headers: new Headers() }); }) : fetched(url, init)));
      void reach('/api/cards/1/reply', { method: 'POST' });
    }, () => answer()],
  ])('waits for %s, with a button that does not', async (_, begin, end) => {
    const button = await show();
    given = 'new';
    await call(begin);
    await comesBack();
    await pass(10 * PAUSE_MS);
    expect(reload).not.toHaveBeenCalled();
    await call(button());
    expect(reload).toHaveBeenCalledOnce();
    await call(end);
  });

  it('does not wait for the chat with the maintenance agent, which the new page finds open', async () => {
    open = 'chat';
    await show();
    given = 'new';
    await comesBack();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not wait for a box that was ticked and still has the focus', async () => {
    await show();
    given = 'new';
    const box = Object.assign(new Element(false), { value: 'on' });
    page.activeElement = box;
    page.dispatchEvent(Object.defineProperty(new Event('input'), 'target', { value: box }));
    await comesBack();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('does not wait for a field that holds again what it held before', async () => {
    await show();
    given = 'new';
    const name = Object.assign(new Element(), { value: 'Studio' });
    const send = (event: string) => page.dispatchEvent(Object.defineProperty(new Event(event), 'target', { value: name }));
    send('beforeinput');
    name.value = 'Studio 2';
    send('input');
    await comesBack();
    await pass(PAUSE_MS);
    expect(reload).not.toHaveBeenCalled();
    name.value = 'Studio';
    await pass(1_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('comes once the reply is sent and nobody pressed anything for a while', async () => {
    await show();
    given = 'new';
    type('Yes, but');
    await comesBack();
    await pass(PAUSE_MS);
    type('');
    page.dispatchEvent(new Event('keydown'));
    await pass(PAUSE_MS - 2_000);
    expect(reload).not.toHaveBeenCalled();
    await pass(4_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('comes once for each version, also when that brings the older page again', async () => {
    await show();
    given = 'new';
    await comesBack();
    await unmountAll();
    const button = await show();
    await comesBack();
    await pass(10 * PAUSE_MS);
    expect(reload).toHaveBeenCalledOnce();
    expect(button()).not.toBeNull();
    given = 'newer';
    await comesBack();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('says once which version runs', async () => {
    await show();
    given = 'new';
    await comesBack();
    await unmountAll();
    own = 'new';
    const button = await show();
    expect(said.mock.calls).toEqual([[`${BRAND.name} runs version 2026-12-24 (d45abff) now`]]);
    expect(button()).toBeNull();
    await comesBack();
    expect(said).toHaveBeenCalledOnce();
  });

  it.each<[string, () => Promise<unknown>]>([
    ['no answer came', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the answer was an error', async () => ({ ok: false, status: 500, headers: new Headers({ 'content-type': 'application/json' }), text: async () => '' })],
  ])('asks again when %s', async (_, answer) => {
    await show();
    given = 'new';
    const fetched = fetch;
    let asked = 0;
    vi.stubGlobal('fetch', (url: string) => (url === '/' && (asked += 1) === 1 ? answer() : fetched(url)));
    await comesBack();
    expect(reload).not.toHaveBeenCalled();
    await pass(5_000);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('looks once it is let in again, when it heard of no update because Dusk refused it', async () => {
    await show();
    given = 'new';
    await call(() => setRefused(true));
    await pass(PAUSE_MS);
    expect(fetch).not.toHaveBeenCalled();
    await call(() => setRefused(false));
    await settle();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('says that another version runs when it cannot read which one', async () => {
    await show();
    given = 'new';
    await comesBack();
    await unmountAll();
    own = 'new';
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/about') throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, headers: new Headers(), text: async () => answers[url]!() };
    }));
    await show();
    expect(said.mock.calls).toEqual([[`${BRAND.name} runs another version now`]]);
  });

  it('has no button while Dusk is away, also when something else says so', async () => {
    const button = await show();
    given = 'new';
    type('Yes, but');
    await comesBack();
    expect(button()).not.toBeNull();
    const live = watchDusk(() => {});
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    await call(() => live.broken());
    await pass(6_000);
    expect(button()).toBeNull();
    await call(() => live.stop());
    expect(button()).not.toBeNull();
    type('');
  });

  it('leaves it to the person when the browser cannot keep that it was done', async () => {
    const button = await show();
    window.sessionStorage.setItem = () => { throw new DOMException('', 'QuotaExceededError'); };
    given = 'new';
    await comesBack();
    await pass(PAUSE_MS);
    expect(reload).not.toHaveBeenCalled();
    await call(button());
    expect(reload).toHaveBeenCalledOnce();
  });
});
