import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, comeBack, mount, reply, settle, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { foundWork } from '@/components/workstreams/__tests__/found-work';
import { changeWorkstream, findWorkstreams } from '@/lib/found-workstreams-api';
import { notifyWorkstreamsFound } from '@/lib/live-events';
import type { WorkstreamsAnswer } from '@/lib/types';
import { LOOKING_READ_MS, useFoundWorkstreams, type FoundWorkstreamsList } from '../useFoundWorkstreams';

const http = vi.fn<typeof fetch>();
let list: FoundWorkstreamsList;
/** Each request waits here until the test answers it, in whatever order. */
let open: { name: string; answer: (body: unknown, status?: number) => Promise<void> }[];

/** A list that says which one it is by the name of its first group. */
const named = (name: string, finding: Partial<WorkstreamsAnswer['finding']> = {}) => {
  const work = foundWork({ finding });
  return { ...work, groups: [{ ...work.groups[0], name }, ...work.groups.slice(1)] };
};
const shown = () => list.answer?.groups[0].name ?? null;
const show = () => mount(() => { list = useFoundWorkstreams(); return null; });
const news = () => act(async () => notifyWorkstreamsFound());
const down = { ok: false, error: 'It did not answer.' };

beforeEach(() => {
  open = [];
  vi.stubGlobal('fetch', http);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
  http.mockImplementation((url, init) => new Promise((resolve) => {
    open.push({
      name: `${init?.method ?? 'GET'} ${String(url).replace('/api/workstreams', '') || '/'}`,
      answer: async (body, status = 200) => { resolve(reply(body, status)); await settle(); },
    });
  }));
});
afterEach(async () => {
  await unmountAll();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the found list on an open page', () => {
  it('is read as the page opens and at each news, and an older answer never replaces a newer one', async () => {
    const screen = await show();
    expect(list).toMatchObject({ answer: null, failed: false, reading: true });
    await news();
    expect(open.map((one) => one.name)).toEqual(['GET /', 'GET /']);
    await open[1].answer(named('Second'));
    expect(list).toMatchObject({ failed: false, reading: false });
    await open[0].answer(named('First'));
    expect(shown()).toBe('Second');
    await screen.unmount();
    await news();
    expect(open).toHaveLength(2);
  });

  it('stays when a read fails, says so, and is read again as soon as the program is back', async () => {
    await show();
    await open[0].answer(named('First'));
    await news();
    await open[1].answer(down, 500);
    expect(list).toMatchObject({ failed: true, reading: false });
    expect(shown()).toBe('First');
    await comeBack();
    const again = open.findIndex((one, i) => i > 1 && one.name === 'GET /');
    await open[again].answer(named('Back'));
    expect(list.failed).toBe(false);
    expect(shown()).toBe('Back');
  });

  it('is read every few seconds while the work is looked for, also when nothing is heard, and then no more', async () => {
    vi.useFakeTimers();
    await show();
    const wait = () => act(async () => vi.advanceTimersByTime(LOOKING_READ_MS));
    await open[0].answer(named('First', { state: 'reading' }));
    await wait();
    // The next one is timed from the answer, so a slow server is not asked again and again.
    await wait();
    expect(open).toHaveLength(2);
    await open[1].answer(down, 500);
    await wait();
    expect(open).toHaveLength(3);
    await open[2].answer(named('Third', { state: 'asking' }));
    await wait();
    await open[3].answer(named('Done'));
    await wait();
    expect(open).toHaveLength(4);
    expect(shown()).toBe('Done');
  });

  it('waits while something is open on it, and shows once that is closed', async () => {
    let hold: (held: boolean) => void = () => undefined;
    await mount(() => {
      const [held, setHeld] = useState(false);
      hold = setHeld;
      list = useFoundWorkstreams(held);
      return null;
    });
    await open[0].answer(named('First'));
    await call(() => hold(true));
    await news();
    await open[1].answer(named('Newer'));
    expect(shown()).toBe('First');
    // The answer to the person's own change is newer than what waited, and shows at once.
    await call(() => { void list.change(findWorkstreams); });
    await open[2].answer(named('Own'));
    expect(shown()).toBe('Own');
    await call(() => hold(false));
    expect(shown()).toBe('Own');
    await call(() => hold(true));
    await news();
    await open[3].answer(named('Newest'));
    expect(shown()).toBe('Own');
    await call(() => hold(false));
    expect(shown()).toBe('Newest');
  });
});

describe('a change of the person\'s own', () => {
  const rename = (name: string) => () => changeWorkstream('w1', { name });

  it('shows what it answers, and a read from before it does not undo that', async () => {
    await show();
    await open[0].answer(named('First'));
    await news();
    let done: unknown;
    await call(() => { void list.change(rename('Shipping')).then((next) => { done = next; }); });
    await settle();
    expect(open[2].name).toBe('PATCH /w1');
    // News during the change is read once it is through.
    await news();
    expect(open).toHaveLength(3);
    await open[1].answer(named('From before'));
    expect(shown()).toBe('First');
    await open[2].answer({ ...named('Changed'), undo: 'back' });
    expect(shown()).toBe('Changed');
    expect(done).toMatchObject({ undo: 'back' });
    expect(open.map((one) => one.name).slice(3)).toEqual(['GET /']);
    await open[3].answer(named('After'));
    expect(shown()).toBe('After');
  });

  it('waits for the one before it, and one that is refused throws and has the list read again', async () => {
    await show();
    await open[0].answer(named('First'));
    const said: string[] = [];
    await call(() => {
      void list.change(rename('One')).catch((err: Error) => said.push(err.message));
      void list.change(findWorkstreams).then(() => said.push('looked'));
    });
    await settle();
    expect(open.map((one) => one.name)).toEqual(['GET /', 'PATCH /w1']);
    await open[1].answer({ ok: false, error: 'There is one with this name.' }, 409);
    expect(said).toEqual(['There is one with this name.']);
    expect(open.map((one) => one.name)).toEqual(['GET /', 'PATCH /w1', 'POST /find']);
    await open[2].answer(named('Looked'));
    expect(said).toEqual(['There is one with this name.', 'looked']);
    // Read once, after both.
    expect(open.map((one) => one.name).slice(3)).toEqual(['GET /']);
  });

  it('still leaves when the page is left right after the press', async () => {
    const screen = await show();
    await open[0].answer(named('First'));
    await call(() => { void list.change(rename('Shipping')); });
    await screen.unmount();
    await settle();
    expect(open[1].name).toBe('PATCH /w1');
    await open[1].answer(named('Changed'));
    expect(open).toHaveLength(2);
  });
});
