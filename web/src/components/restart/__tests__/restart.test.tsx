import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestartStatusResponse } from '@dusk/shared';
import { toast } from '@/components/liquid-glass/glass-toast';
import { FluidProvider } from '@/lib/fluid-provider';
import { RESTART_AWAY_MS, restartServer, type RestartStep } from '@/lib/restart-api';
import { restartWithToast } from '../restart-toast';

const COMMAND = 'cd /srv/dusk && sh scripts/start.sh';
const first: RestartStatusResponse = { bootId: 'first', canRestart: true, problem: null, runs: 'terminal', command: COMMAND };
const second = { ...first, bootId: 'second' };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const down = () => Promise.reject(new TypeError('Failed to fetch'));

const http = vi.fn<typeof fetch>();
/** What `GET /api/restart` answers, read again on every request. */
let answer: () => Response | Promise<Response>;
let press: () => Response | Promise<Response>;
const pressed = () => http.mock.calls.filter(([, init]) => init?.method === 'POST').length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', http);
  answer = () => json(first);
  press = () => json(first, 202);
  http.mockImplementation(async (_, init) => (init?.method === 'POST' ? press() : answer()));
});

afterEach(() => {
  toast.dismiss();
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('restarting from the page', () => {
  let steps: RestartStep[];
  const phases = () => steps.map((step) => step.phase);
  const start = (signal?: AbortSignal) => {
    steps = [];
    return restartServer((step) => steps.push(step), signal);
  };

  it('waits for a new start, not for any answer', async () => {
    const done = start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pressed()).toBe(1);
    expect(phases()).toEqual(['restarting']);
    answer = down;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(phases()).toEqual(['restarting']);
    answer = () => json(second);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(phases()).toEqual(['restarting', 'back']);
  });

  it('closes nothing and says what to run when it cannot start itself again', async () => {
    const blocked = { ...first, canRestart: false, problem: 'The files Dusk starts from are gone.' };
    answer = () => json(blocked);
    await start();
    expect(pressed()).toBe(0);
    expect(steps.at(-1)).toEqual({ phase: 'blocked', status: blocked });
  });

  it('says what to run when it stopped being able to between the look and the press', async () => {
    const blocked = { ...first, canRestart: false, problem: 'The files Dusk starts from are gone.' };
    press = () => {
      answer = () => json(blocked);
      return json({ error: blocked.problem, ...blocked }, 409);
    };
    await start();
    expect(steps.at(-1)).toEqual({ phase: 'blocked', status: blocked });
  });

  it('gives the command after 30 seconds, keeps looking, and carries on when it answers', async () => {
    const done = start();
    await vi.advanceTimersByTimeAsync(1);
    answer = down;
    await vi.advanceTimersByTimeAsync(RESTART_AWAY_MS - 1_000);
    expect(phases()).toEqual(['restarting']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(steps.slice(1)).toEqual([{ phase: 'away', status: first }]);
    answer = () => json(second);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(phases()).toEqual(['restarting', 'away', 'back']);
  });

  it.each([
    ['all the time', () => json(first)],
    ['again after a while without an answer', down],
  ])('does not call it away when the old start answers %s, because the press got lost', async (_, meanwhile) => {
    press = down;
    const done = start();
    await vi.advanceTimersByTimeAsync(1);
    answer = meanwhile;
    await vi.advanceTimersByTimeAsync(RESTART_AWAY_MS + 1_000);
    answer = () => json(first);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(steps.at(-1)).toEqual({ phase: 'failed', problem: 'It is still running, and nothing was closed.' });
  });

  it('looks for the new start when the answer to the press was lost', async () => {
    press = down;
    const done = start();
    await vi.advanceTimersByTimeAsync(1);
    answer = () => json(second);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(phases()).toEqual(['restarting', 'back']);
  });

  it.each([
    ['a server that is closing already', () => json({ error: 'Service Unavailable' }, 503)],
    ['a proxy that lost the server', () => new Response('Bad gateway', { status: 502 })],
    ['an answer that was cut off', () => new Response('{"boot', { status: 202 })],
  ])('looks for the new start after %s', async (_, answered) => {
    press = answered;
    const done = start();
    await vi.advanceTimersByTimeAsync(1);
    answer = () => json(second);
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    expect(phases()).toEqual(['restarting', 'back']);
  });

  it('does not wait for the answer to the press without a limit', async () => {
    const stop = new AbortController();
    const done = start(stop.signal);
    await vi.advanceTimersByTimeAsync(1);
    expect(http.mock.calls.find(([, init]) => init?.method === 'POST')![1]!.signal).toBeInstanceOf(AbortSignal);
    stop.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
  });

  it('says so when it is not reached, or refuses', async () => {
    answer = down;
    await start();
    expect(steps.at(-1)).toEqual({ phase: 'failed', problem: 'It did not answer.' });
    answer = () => json(first);
    press = () => json({ error: 'Origin not allowed' }, 403);
    await start();
    expect(steps.at(-1)).toEqual({ phase: 'failed', problem: 'Origin not allowed' });
  });

  it('stops looking when the page no longer needs it', async () => {
    const stop = new AbortController();
    const done = start(stop.signal);
    await vi.advanceTimersByTimeAsync(2_000);
    stop.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    await done;
    const asked = http.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(http.mock.calls).toHaveLength(asked);
    expect(phases()).toEqual(['restarting']);
  });
});

describe('the restart toast', () => {
  const shown = () => {
    expect(toast.toasts()).toHaveLength(1);
    const { type, title, description, action, duration } = toast.toasts()[0]!;
    return { type, title, action, duration, text: renderToStaticMarkup(<FluidProvider>{description}</FluidProvider>) };
  };

  it('tells the whole restart in one toast, and leaves nothing of an earlier step', async () => {
    restartWithToast();
    expect(shown()).toMatchObject({ type: 'loading', title: 'Restarting Dusk', duration: Infinity });
    await vi.advanceTimersByTimeAsync(1);
    answer = down;
    await vi.advanceTimersByTimeAsync(RESTART_AWAY_MS + 1_000);
    expect(shown()).toMatchObject({ type: 'warning', title: 'Dusk has not come back yet', duration: Infinity });
    expect(shown().text).toContain('cd /srv/dusk &amp;&amp; sh scripts/start.sh');
    expect(shown().text).toContain('press Ctrl+C');
    answer = () => json(second);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(shown()).toMatchObject({ type: 'success', title: 'Dusk is running again', action: undefined, text: '' });
  });

  it('names one command for a service, and tries again after a failure', async () => {
    answer = down;
    restartWithToast();
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toMatchObject({ type: 'error', title: 'Could not restart Dusk', text: 'It did not answer.' });
    answer = () => json({ ...first, canRestart: false, problem: 'The Node.js that Dusk runs on is gone.', runs: 'service', command: 'cd /srv/dusk && scripts/keep-running.sh install' });
    shown().action!.onAction!(undefined, {} as never);
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toMatchObject({ type: 'error', title: 'The Node.js that Dusk runs on is gone.', action: undefined });
    expect(shown().text).toContain('scripts/keep-running.sh install');
    expect(shown().text).not.toContain('Ctrl+C');
  });
});
