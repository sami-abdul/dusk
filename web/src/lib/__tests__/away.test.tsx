import { readdirSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Suspense, useState, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared/brand';
import { AwayStrip } from '@/components/away/AwayStrip';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { ConnectorsView, useConnectorNudges } from '@/components/connectors';
import { createThreadTimelineController, LIVE_TIMELINE_POLL_MS, useThreadTimeline } from '@/components/inbox/useThreadTimeline';
import { toast } from '@/components/liquid-glass/glass-toast';
import { byAttr, call, comeBack, findAll, hasAttr, mount, settle, unmountAll } from '@/components/onboarding/__tests__/harness';
import { useOnboardingController } from '@/components/onboarding/useOnboardingController';
import { restartWithToast } from '@/components/restart/restart-toast';
import CsvTable from '@/components/rich/CsvTable';
import HtmlPreview from '@/components/rich/HtmlPreview';
import { ImageGallery } from '@/components/rich/ImageCard';
import Lightbox from '@/components/rich/Lightbox';
import { AboutSection } from '@/components/settings/AboutSection';
import { TidyingPlanSection } from '@/components/settings/TidyingPlanSection';
import { useWhatsApp, type WhatsAppControl } from '@/components/whatsapp/useWhatsApp';
import { TrackerBoardView } from '@/components/workstreams/TrackerBoard';
import { WorkstreamsView } from '@/components/WorkstreamsView';
import { ASK_EVERY_MS, awayNow, doubtDusk, lastAlive, OLD_MS, QUIET_MS, REPEAT_MS, useAgainWhenBack, watchDusk, type DuskWatch } from '@/lib/away';
import { awayWords, OPENING, START_WITH, UPDATE_LIMIT_MS, type Away } from '@/lib/away-words';
import { createRetryableLazy, installChunkPreloadRecovery, lazyPart, loadAhead, registerUnsentWorkGuard, tryGuardedChunkReload } from '@/lib/chunk-recovery';
import { ABOUT_KEY, duskAbout } from '@/lib/dusk-about';
import { FluidProvider } from '@/lib/fluid-provider';
import { followDusk, startManagedSseStream, type EventSourceLike } from '@/lib/live-events';
import { canReach, NoAnswerError, reach, unreachable } from '@/lib/reach';
import { awayPage, shellFiles } from '../../../vite/brand-shell';

const HERE = '127.0.0.1';
const THERE = 'studio.example.ts.net';
const COMMAND = 'cd /srv/dusk && pnpm start';

const http = vi.fn<typeof fetch>();
const connect = vi.fn();
const nothing = () => Promise.reject(new TypeError('Failed to fetch'));
const status = (code: number) => async () => new Response('{}', { status: code });
const slow = () => new Promise<Response>((_, reject) => { setTimeout(() => reject(new DOMException('', 'TimeoutError')), 5_000); });

let page: EventTarget & { hidden: boolean };
let win: EventTarget & { location: { hostname: string } };
let store: Map<string, string>;
let watch: DuskWatch | undefined;

/** Opens a page at this address, with its live connection up. */
function open(hostname: string): DuskWatch {
  win.location.hostname = hostname;
  watch = watchDusk(connect);
  watch.alive();
  return watch;
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  page = Object.assign(new EventTarget(), { hidden: false });
  win = Object.assign(new EventTarget(), { location: { hostname: HERE } });
  store = new Map();
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) });
  vi.stubGlobal('fetch', http);
  http.mockImplementation(status(200));
});

afterEach(() => {
  watch?.stop();
  watch = undefined;
  http.mockReset();
  connect.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('whether Dusk answers', () => {
  it('says within five seconds that it is not running, and carries on by itself', async () => {
    http.mockImplementation(nothing);
    open(HERE).broken();
    await pass(4_900);
    expect(awayNow()).toBe('stopped');
    expect(connect).not.toHaveBeenCalled();

    http.mockImplementation(status(200));
    await pass(2_000);
    expect(awayNow()).toBeNull();
    expect(connect).toHaveBeenCalledOnce();
  });

  it('puts its question over another connection when the first one is dead', async () => {
    http.mockImplementationOnce(slow);
    const live = open(THERE);
    live.broken();
    await pass(REPEAT_MS - 1);
    expect(connect).not.toHaveBeenCalled();
    await pass(1);
    expect([awayNow(), connect.mock.calls.length]).toEqual([null, 1]);
    live.alive();
    await pass(10_000);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('says nothing of a gap of a few seconds', async () => {
    http.mockImplementation(nothing);
    open(HERE).broken();
    await pass(2_500);
    expect(awayNow()).toBeNull();
    http.mockImplementation(status(200));
    await pass(2_000);
    expect(awayNow()).toBeNull();
    expect(connect).toHaveBeenCalledOnce();
  });

  it.each<[string, () => Promise<Response>, boolean, Away | null]>([
    ['Tailscale answers for a stopped Dusk', status(502), true, 'stopped'],
    ['Dusk is closing', status(503), true, 'stopped'],
    ['a proxy waited in vain', status(504), true, 'silent'],
    ['nothing answers', nothing, true, 'silent'],
    ['the phone has no network', nothing, false, 'offline'],
    ['Dusk asks for the token', status(401), true, null],
  ])('tells another device why when %s', async (_, answer, onLine, expected) => {
    vi.stubGlobal('navigator', { onLine });
    http.mockImplementation(answer);
    open(THERE).broken();
    await pass(6_000);
    expect(awayNow()).toBe(expected);
  });

  it.each<[string, string, () => Promise<Response>, Away]>([
    ['on its own computer', HERE, nothing, 'stopped'],
    ['on another device, where Tailscale answers', THERE, status(502), 'stopped'],
    ['on another device, where nothing answers', THERE, nothing, 'silent'],
  ])('says %s that it is being updated when Dusk said so, for three minutes', async (_, hostname, answer, found) => {
    const live = open(hostname);
    live.updating();
    http.mockImplementation(answer);
    live.broken();
    expect(unreachable()).toBe(`${BRAND.name} is being updated.`);
    await pass(6_000);
    expect(awayNow()).toBe('updating');
    await pass(UPDATE_LIMIT_MS);
    expect(awayNow()).toBe(found);
  });

  it('calls the stop after an update a stop again, and a phone without a network offline', async () => {
    const live = open(THERE);
    live.updating();
    live.broken();
    live.alive();
    http.mockImplementation(status(502));
    live.broken();
    await pass(6_000);
    expect(awayNow()).toBe('stopped');
    live.alive();
    live.updating();
    vi.stubGlobal('navigator', { onLine: false });
    http.mockImplementation(nothing);
    live.broken();
    await pass(6_000);
    expect(awayNow()).toBe('offline');
  });

  it('does not mind that the wifi is off on the computer Dusk runs on', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    open(HERE);
    win.dispatchEvent(new Event('offline'));
    await pass(30_000);
    expect(awayNow()).toBeNull();
    expect(canReach()).toBe(true);
  });

  it('notices at once that the phone went offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    http.mockImplementation(nothing);
    open(THERE);
    await pass(1_000);
    win.dispatchEvent(new Event('offline'));
    await pass(5_000);
    expect(awayNow()).toBe('offline');
  });

  it('takes one late answer for a slow network, and two for silence', async () => {
    http.mockImplementation(slow);
    open(THERE).broken();
    await pass(6_500);
    expect(awayNow()).toBeNull();
    await pass(6_000);
    expect(awayNow()).toBe('silent');
  });

  it('asks nothing while nobody looks, and loads everything when somebody looks again', async () => {
    open(THERE);
    page.hidden = true;
    await pass(3_600_000);
    expect(http).not.toHaveBeenCalled();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(connect).toHaveBeenCalledOnce();
  });

  it('does not trust a connection that was silent for longer than one sign of life', async () => {
    open(THERE);
    page.hidden = true;
    await pass(QUIET_MS + 1_000);
    expect(QUIET_MS + 1_000).toBeLessThan(OLD_MS);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(connect).toHaveBeenCalledOnce();
  });

  it('connects anew when it was frozen, though it then reads signs of life from before', async () => {
    const live = open(THERE);
    page.hidden = true;
    // No timer runs in a frozen page.
    vi.setSystemTime(Date.now() + OLD_MS + ASK_EVERY_MS);
    live.alive();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(connect).toHaveBeenCalledOnce();
    live.alive();
    await pass(QUIET_MS);
    expect(connect).toHaveBeenCalledOnce();
  });

  it('keeps the connection of a hidden page that hears from Dusk and has its timer once a minute', async () => {
    const live = open(THERE);
    page.hidden = true;
    for (let minutes = 0; minutes < 5; minutes += 1) {
      for (let signs = 0; signs < 4; signs += 1) {
        vi.setSystemTime(Date.now() + 15_000);
        live.alive();
      }
      await pass(ASK_EVERY_MS);
    }
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it('keeps the connection that a hidden page has found again by itself', async () => {
    const live = open(THERE);
    page.hidden = true;
    vi.setSystemTime(Date.now() + OLD_MS + ASK_EVERY_MS);
    live.broken();
    live.alive();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it('says at once that nothing answers when what the page shows is old', async () => {
    open(THERE);
    page.hidden = true;
    await pass(OLD_MS + 60_000);
    http.mockImplementation(nothing);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(awayNow()).toBe('silent');
  });

  it('lets a sign of life over the live connection win over a failed question', async () => {
    http.mockImplementation(slow);
    const live = open(THERE);
    live.broken();
    await pass(6_000);
    live.alive();
    await pass(4_000);
    expect(awayNow()).toBeNull();
    expect(lastAlive()).toBe(Date.now() - 4_000);
  });

  it('starts a lost connection once, and leaves it alone while it loads or tries again by itself', async () => {
    const live = open(THERE);
    live.broken();
    await pass(OLD_MS);
    live.broken();
    await pass(60_000);
    expect(connect).toHaveBeenCalledOnce();
  });

  it('starts it anew each time Dusk was away', async () => {
    const live = open(THERE);
    for (const times of [1, 2]) {
      http.mockImplementation(status(502));
      live.broken();
      await pass(6_000);
      expect(awayNow()).toBe('stopped');
      http.mockImplementation(status(200));
      await pass(20_000);
      expect(connect).toHaveBeenCalledTimes(times);
    }
  });
});

describe('the live connection', () => {
  const sources: Source[] = [];
  class Source extends EventTarget implements EventSourceLike {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage = null;
    onerror: (() => void) | null = null;
    close = vi.fn();
    constructor() {
      super();
      sources.push(this);
    }
  }

  /** The state is loaded before each connection. Here it is there at once. */
  const load = vi.fn();
  const stream = {
    createEventSource: () => new Source(), onState: () => true, onFetchSnapshot: load, onDisconnectedChange: () => {},
  };
  const last = () => sources.at(-1)!;
  const breaks = () => {
    last().readyState = 2;
    last().onerror!();
  };
  const brings = () => last().dispatchEvent(Object.assign(new Event('snapshot'), { data: '{}' }));
  beforeEach(() => {
    sources.length = 0;
    load.mockReset();
  });

  it('starts anew at once, but not while its first event is on the way', async () => {
    const { again, stop } = startManagedSseStream(stream);
    await pass(0);
    breaks();
    again(0, Infinity);
    // The next try that was planned is this one.
    await pass(20_000);
    expect(sources).toHaveLength(2);
    last().onopen!();
    again(0, Infinity);
    expect([sources.length, last().close.mock.calls.length]).toEqual([2, 0]);
    brings();
    again(0, Infinity);
    await pass(0);
    expect([sources.length, load.mock.calls.length]).toEqual([3, 3]);
    stop();
  });

  it.each([
    ['one that opened before Dusk went', nothing, 1],
    ['but not one that still loads over a slow network', slow, 0],
  ])('starts anew %s, when its first event never came', async (_, answer, more) => {
    const stop = followDusk(stream);
    await pass(0);
    last().onopen!();
    await pass(1_000);
    http.mockImplementation(answer);
    doubtDusk();
    await pass(12_500);
    expect(awayNow()).not.toBeNull();
    http.mockImplementation(status(200));
    await pass(7_000);
    expect([awayNow(), sources.length]).toEqual([null, 1 + more]);
    stop();
  });

  it.each([
    ['one that began before Dusk went', nothing, 2],
    ['but not one that only takes long over a slow network', slow, 1],
  ])('loads the state anew, %s', async (_, answer, times) => {
    load.mockImplementation((comes: () => void) => {
      comes();
      return new Promise(() => {});
    });
    const stop = followDusk(stream);
    await pass(1_000);
    http.mockImplementation(answer);
    doubtDusk();
    await pass(12_500);
    expect(awayNow()).not.toBeNull();
    http.mockImplementation(status(200));
    await pass(7_000);
    expect([awayNow(), load.mock.calls.length, sources.length]).toEqual([null, times, 0]);
    stop();
  });

  it('brings the last word of a Dusk that stops for an update, and a page that is reloaded meanwhile knows it too', async () => {
    const stop = followDusk(stream);
    await pass(0);
    brings();
    last().dispatchEvent(new Event('updating'));
    http.mockImplementation(nothing);
    breaks();
    await pass(6_000);
    expect(awayNow()).toBe('updating');
    expect(duskAbout().updateEnds).toBe(Date.now() - 6_000 + UPDATE_LIMIT_MS);
    stop();
  });

  it('is started once when it went silent, though Dusk answers before the new one opens', async () => {
    const stop = followDusk(stream);
    await pass(0);
    brings();
    await pass(OLD_MS + 10_000);
    expect([sources.length, load.mock.calls.length]).toEqual([2, 2]);
    stop();
  });

  it('is back as soon as Dusk is', async () => {
    const stop = followDusk(stream);
    await pass(0);
    brings();
    http.mockImplementation(nothing);
    breaks();
    await pass(5_000);
    expect(awayNow()).toBe('stopped');
    const tried = sources.length;
    http.mockImplementation(status(200));
    await pass(ASK_EVERY_MS);
    expect(sources).toHaveLength(tried + 1);
    const heard = lastAlive();
    brings();
    expect(lastAlive()).toBeGreaterThan(heard);
    stop();
    http.mockClear();
    await pass(60_000);
    expect([sources.length, http.mock.calls.length, last().close.mock.calls.length]).toEqual([tried + 1, 0, 1]);
  });
});

describe('a request without an answer', () => {
  it.each([[HERE, true, 'is not running'], [THERE, true, 'does not answer'], [THERE, false, 'is offline']])(
    'has plain words at %s, online %s', async (hostname, onLine, words) => {
      win.location.hostname = hostname;
      vi.stubGlobal('navigator', { onLine });
      http.mockImplementation(nothing);
      const failure = await reach('/api/sync').catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(NoAnswerError);
      // Whoever looks for the browser's own kind of error still finds it.
      expect(failure).toBeInstanceOf(TypeError);
      expect((failure as Error).message).toContain(words);
      expect((failure as Error).message).not.toContain('fetch');
    });

  it.each([[HERE, slow, 'does not answer'], [THERE, status(502), 'is not running']])(
    'has the reason of the line on top at %s', async (hostname, answer, words) => {
      http.mockImplementation(answer);
      open(hostname).broken();
      await pass(15_000);
      expect(unreachable()).toContain(words);
    });

  it('is also one that a proxy answered, unlike an error of Dusk itself', async () => {
    http.mockResolvedValueOnce(new Response('', { status: 502 }));
    await expect(reach('/api/sync')).rejects.toBeInstanceOf(NoAnswerError);
    http.mockResolvedValueOnce(Response.json({ error: 'T3 is closed.' }, { status: 503 }));
    await expect(reach('/api/sync')).resolves.toHaveProperty('status', 503);
  });

  it('keeps the error of a request that was called off', async () => {
    http.mockRejectedValue(new DOMException('', 'AbortError'));
    await expect(reach('/api/sync')).rejects.toHaveProperty('name', 'AbortError');
  });

  it('makes the page ask for a sign of life when the answer takes long', async () => {
    open(THERE);
    http.mockImplementation((url) => (url === '/api/health' ? nothing() : new Promise(() => {})));
    void reach('/api/cards/1/reply');
    await pass(4_900);
    expect(http).toHaveBeenCalledOnce();
    await pass(200);
    expect(http).toHaveBeenLastCalledWith('/api/health', expect.anything());
    await pass(5_000);
    expect(awayNow()).toBe('silent');
  });
});

describe('a screen that opens while Dusk is stopped', () => {
  const part = { default: () => null };
  const storage = { length: 0, key: () => null, getItem: () => null, setItem: () => {} };
  beforeEach(() => {
    Object.assign(win, { sessionStorage: storage, HTMLIFrameElement: class {} });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  it('is loaded before, with the parts inside it, also when another one gets lost', async () => {
    const [inside, shown] = [vi.fn(async () => part), vi.fn(async () => part)];
    const lost = vi.fn(async () => part).mockRejectedValueOnce(new Error('gone'));
    lazyPart(lost);
    createRetryableLazy(shown);
    lazyPart(async () => {
      lazyPart(inside);
      return part;
    });
    const loads = () => [inside, shown, lost].map((load) => load.mock.calls.length);
    await loadAhead();
    expect(loads()).toEqual([1, 1, 1]);
    // Dusk is back: what got lost comes now, and nothing comes twice.
    await loadAhead();
    await loadAhead();
    expect(loads()).toEqual([1, 1, 2]);
  });

  it('is loaded once more when Dusk came back while it was on its way', async () => {
    let fail!: (why: Error) => void;
    const load = vi.fn(async () => part).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    lazyPart(load);
    const first = loadAhead();
    void loadAhead();
    expect(load).toHaveBeenCalledOnce();
    fail(new Error('gone'));
    await first;
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('is every part there is', () => {
    const src = new URL('../../', import.meta.url);
    const alone = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.tsx?$/.test(file) && !/__tests__|chunk-recovery/.test(file) && /\blazy\(/.test(readFileSync(new URL(file, src), 'utf8'))
    );
    expect(alone, 'use lazyPart, which loads a part ahead').toEqual([]);
  });

  it('reloads the page only when somebody opened it', async () => {
    const target = new EventTarget();
    const reload = vi.fn();
    const remove = installChunkPreloadRecovery(target, { reload });
    const fail = () => target.dispatchEvent(new Event('vite:preloadError'));
    lazyPart(async () => {
      fail();
      return part;
    });
    await loadAhead();
    expect(reload).not.toHaveBeenCalled();
    // One part hangs on its way ahead, and another one that somebody opens does not come.
    let arrive!: () => void;
    lazyPart(() => new Promise<typeof part>((done) => { arrive = () => done(part); }));
    const ahead = loadAhead();
    const broken = async () => {
      fail();
      return part;
    };
    for (const Opened of [lazyPart(broken), createRetryableLazy(broken).getComponent()]) {
      reload.mockClear();
      renderToStaticMarkup(<Suspense><Opened /></Suspense>);
      await pass(0);
      expect(reload).toHaveBeenCalledOnce();
    }
    arrive();
    await ahead;
    expect(reload).toHaveBeenCalledOnce();
    remove();
  });

  it('gives the reload to the person when they typed something while it waited', async () => {
    http.mockImplementation(nothing);
    const view = new ChunkErrorBoundary({ label: 'Comms', children: null });
    view.setState = ((next: object) => { view.state = { ...view.state, ...next }; }) as typeof view.setState;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    view.componentDidMount();
    view.componentDidCatch(new TypeError('Failed to fetch dynamically imported module'), { componentStack: '' });
    expect(view.state.reloading).toBe(true);
    const typed = registerUnsentWorkGuard(() => true);
    http.mockImplementation(status(200));
    await pass(ASK_EVERY_MS);
    expect(view.state).toMatchObject({ hasError: true, reloading: false });
    view.componentWillUnmount();
    view.setState({ reloading: true });
    expect(tryGuardedChunkReload()).toBe(false);
    expect(view.state.reloading).toBe(true);
    typed();
    vi.mocked(console.error).mockRestore();
  });

  it('waits for Dusk before it reloads the page', async () => {
    const reload = vi.fn();
    Object.assign(win.location, { reload });
    const target = new EventTarget();
    const remove = installChunkPreloadRecovery(target);
    const failed = () => {
      const event = new Event('vite:preloadError', { cancelable: true });
      target.dispatchEvent(event);
      return event;
    };
    http.mockImplementation(nothing);
    // The screen that failed says so meanwhile, so its error goes on to it.
    expect(failed().defaultPrevented).toBe(false);
    expect(tryGuardedChunkReload()).toBe(true);
    await pass(10_000);
    expect(reload).not.toHaveBeenCalled();
    http.mockImplementation(status(200));
    await pass(ASK_EVERY_MS);
    expect(reload).toHaveBeenCalledOnce();
    remove();
  });

  it.each([
    ['the connection broke', (live: DuskWatch) => live.broken()],
    ['the connection only went silent', () => {}],
  ])('loads what it shows as soon as Dusk is back after %s', async (_, lose) => {
    const [failed, fine] = [vi.fn(), vi.fn()];
    await mount(() => {
      useAgainWhenBack(true, failed);
      useAgainWhenBack(false, fine);
      return null;
    });
    const live = open(THERE);
    http.mockImplementation(nothing);
    lose(live);
    await pass(QUIET_MS + 6_000);
    expect(awayNow()).toBe('silent');
    expect(failed).not.toHaveBeenCalled();
    live.alive();
    live.alive();
    expect(failed).toHaveBeenCalledOnce();
    expect(fine).not.toHaveBeenCalled();
    await unmountAll();
  });

  it('loads it too when its request hung while Dusk came back, and failed only then', async () => {
    const again = vi.fn();
    let setFailed!: (failed: boolean) => void;
    await mount(() => {
      const [failed, set] = useState(false);
      setFailed = set;
      useAgainWhenBack(failed, again);
      return null;
    });
    await comeBack();
    expect(again).not.toHaveBeenCalled();
    await call(setFailed, true);
    expect(again).toHaveBeenCalledOnce();
    // The next failure has another reason.
    await call(setFailed, false);
    await call(setFailed, true);
    expect(again).toHaveBeenCalledOnce();
    await unmountAll();
  });

  it.each([
    ['Workstreams', '/api/workstreams', () => WorkstreamsView({} as never)],
    ['the board of the trackers', '/api/workstreams/tracker', () => TrackerBoardView({} as never)],
    ['the plans in Settings', '/api/automation/plans', () => TidyingPlanSection({ settings: { profile: 'a' }, saving: false, onSave() {}, onReload() {} } as never)],
    ['the connectors in Settings', '/api/connectors', () => ConnectorsView({ groups: { contexts: [] } })],
    ['the version that runs', '/api/about', () => AboutSection({})],
    ['whether setup opens', '/api/onboarding/state', () => void useOnboardingController({ enabled: true })],
    ['which tools a card can suggest', '/api/connectors', () => void useConnectorNudges(true, [])],
    ['the messages of a thread', '/api/threads/away-hook/messages', () => void useThreadTimeline('away-hook', null)],
    ['a table in a message', '/api/media/text', () => CsvTable({ path: '/srv/plan.csv' })],
    ['a page in a message', '/api/media/text', () => HtmlPreview({ path: '/srv/plan.html' })],
  ])('reads %s again without a press', async (_, path, screen) => {
    http.mockImplementation(nothing);
    await mount(screen);
    await settle();
    const reads = () => http.mock.calls.filter(([url]) => String(url).split('?')[0] === path).length;
    const before = reads();
    expect(before).toBeGreaterThan(0);
    await comeBack();
    expect(reads()).toBe(before + 1);
    await unmountAll();
  });

  it('reads the rows of the trackers again, though none had failed to load', async () => {
    http.mockImplementation(async () => Response.json({ workstreams: [], configured: [], unavailable: [], syncedAt: null }));
    await mount(() => TrackerBoardView({} as never));
    await settle();
    const reads = () => http.mock.calls.filter(([url]) => url === '/api/workstreams/tracker').length;
    expect(reads()).toBe(1);
    await comeBack();
    expect(reads()).toBe(2);
    // This one hangs while Dusk comes back once more, and then fails.
    let drop!: () => void;
    http.mockImplementation((url) => (url === '/api/health' ? status(200)() : new Promise((_, lose) => { drop = () => lose(new TypeError('Failed to fetch')); })));
    await comeBack();
    await comeBack();
    expect(reads()).toBe(3);
    await call(drop);
    await settle();
    expect(reads()).toBe(4);
    await unmountAll();
  });

  const twoPictures = async () => {
    const pictures = await mount(() => ImageGallery({ images: [{ source: '/srv/a.png' }, { source: '/srv/b.png' }] }));
    const tiles = () => ['/srv/a.png-0', '/srv/b.png-1'].map((name) => findAll(pictures.view(), (el) => el.key === name)[0].props);
    return { fail: (tile: number) => call(tiles()[tile].onError), tiles: () => tiles().map(({ failed, retryCount }) => [failed, retryCount]) };
  };

  it('loads the pictures of a message again', async () => {
    const { fail, tiles } = await twoPictures();
    await fail(0);
    expect(tiles()).toEqual([[true, 0], [false, 0]]);
    await comeBack();
    expect(tiles()).toEqual([[false, 1], [false, 0]]);
    await unmountAll();
  });

  it('loads each picture again that hung while Dusk came back, once', async () => {
    const { fail, tiles } = await twoPictures();
    await comeBack();
    await fail(0);
    await fail(1);
    expect(tiles()).toEqual([[false, 1], [false, 1]]);
    // A picture that is gone is not asked for over and over.
    await fail(0);
    expect(tiles()).toEqual([[true, 1], [false, 1]]);
    await unmountAll();
  });

  it('loads a picture again in the viewer', async () => {
    vi.stubGlobal('document', { body: { nodeType: 1 }, activeElement: null });
    const viewer = await mount(() => Lightbox({
      images: [{ src: '/api/media?path=a.png', name: 'a.png', alt: '' }], index: 0, onIndexChange() {}, onClose() {},
    }));
    // What the page draws goes to the body, beside the message.
    const drawn = () => (viewer.view() as unknown as { children: ReactNode }).children;
    await call(byAttr(drawn(), 'onError').onError);
    expect(hasAttr(drawn(), 'data-lightbox-error')).toBe(true);
    await comeBack();
    expect(byAttr(drawn(), 'onError').src).toBe('/api/media?path=a.png&retry=1');
    await unmountAll();
  });

  it('keeps the messages of a thread, and reads the new ones by itself', async () => {
    const messages = (...ids: string[]) => ({
      messages: ids.map((id) => ({ id, role: 'assistant' as const, createdBy: null, text: id, createdAt: `2026-12-24T10:0${id}:00Z` })),
    });
    const fetchPage = vi.fn(async () => messages('1'));
    const thread = createThreadTimelineController({ threadId: 'away-thread', fetchPage });
    thread.start();
    await pass(0);
    fetchPage.mockRejectedValueOnce(new NoAnswerError(null));
    await thread.refresh();
    expect(thread.getState()).toMatchObject({ state: 'ready', error: null, messages: [{ id: '1' }] });
    fetchPage.mockResolvedValue(messages('1', '2'));
    await pass(LIVE_TIMELINE_POLL_MS);
    expect(thread.getState().messages).toHaveLength(2);
    expect(thread.isPolling()).toBe(false);
    thread.dispose();
  });
});

describe('the line on top', () => {
  const line = (hasState = true, takeNewest?: () => void) =>
    renderToStaticMarkup(<FluidProvider><AwayStrip hasState={hasState} takeNewest={takeNewest} /></FluidProvider>)
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const goAway = async (hostname: string, answer: () => Promise<Response>) => {
    http.mockImplementation(answer);
    open(hostname).broken();
    await pass(6_000);
  };

  it('is empty while Dusk answers', () => {
    open(HERE);
    expect(line()).toBe('');
  });

  it('has the command and the time on the computer Dusk runs on', async () => {
    vi.setSystemTime(new Date(2026, 11, 24, 14, 32));
    store.set(ABOUT_KEY, JSON.stringify({ name: 'Studio', command: COMMAND }));
    await goAway(HERE, nothing);
    expect(line()).toBe(
      `${BRAND.name} is not running. ${START_WITH} ${COMMAND.replaceAll('&', '&amp;')} Copy What you see is from 14:32. This page carries on by itself.`
    );
    expect(line(false)).not.toContain('What you see');
  });

  it('gives no command while Dusk is updated', async () => {
    vi.setSystemTime(new Date(2026, 11, 24, 14, 32));
    store.set(ABOUT_KEY, JSON.stringify({ name: 'Studio', command: COMMAND }));
    open(HERE).updating();
    http.mockImplementation(nothing);
    watch!.broken();
    await pass(6_000);
    expect(line()).toBe(`${BRAND.name} is being updated. It is back in a moment. What you see is from 14:32. This page carries on by itself.`);
  });

  it('has a button while the page is from another version, but not while Dusk is away', async () => {
    open(HERE);
    expect(line(true, () => {})).toBe(
      `${BRAND.name} runs another version now. This page reloads by itself once nothing is typed or open. Reload now Text in a reply is kept.`
    );
    await goAway(HERE, nothing);
    expect(line(true, () => {})).toContain('is not running');
    expect(line(true, () => {})).not.toContain('Reload now');
  });

  const running = { bootId: 'first', canRestart: true, problem: null, runs: 'terminal', command: COMMAND };

  it('leaves a restart in the WhatsApp panel to the panel, while that is on the page', async () => {
    Object.assign(win, { HTMLIFrameElement: class {} });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    http.mockImplementation(async () => Response.json(running));
    let panel!: WhatsAppControl;
    const api = { chats: () => new Promise(() => {}) } as never;
    await mount(() => void (panel = useWhatsApp({ api })));
    await call(panel.restart);
    await call(goAway, HERE, nothing);
    expect([panel.restarting?.phase, awayNow(), line()]).toEqual(['restarting', 'stopped', '']);
    await unmountAll();
    expect(line()).toContain('is not running');
  });

  it('leaves a restart to its own message until somebody closes that, and nothing can be sent meanwhile', async () => {
    http.mockImplementation(async () => Response.json(running));
    restartWithToast();
    await pass(500);
    await goAway(HERE, nothing);
    expect([awayNow(), canReach(), line()]).toEqual(['stopped', false, '']);
    toast.dismiss();
    expect(line()).toContain('is not running');
  });

  it('stays empty when that restart is over', async () => {
    http.mockImplementation(async () => Response.json(running));
    restartWithToast();
    await pass(500);
    await goAway(HERE, nothing);
    http.mockImplementation(async () => Response.json({ ...running, bootId: 'second' }));
    // The restart asks every second, and here before the page asks for itself.
    await pass(1_000);
    expect([awayNow(), line(), connect.mock.calls.length]).toEqual([null, '', 1]);
  });

  it('names the computer on another device, and never a command of that computer', async () => {
    store.set(ABOUT_KEY, JSON.stringify({ name: 'Studio', command: COMMAND }));
    await goAway(THERE, status(502));
    expect(line()).toContain(`${BRAND.name} is not running on Studio. Start it there.`);
    expect(line()).not.toContain(COMMAND.slice(0, 5));
  });

  it('gives the day too when what the page shows is from another day', async () => {
    vi.setSystemTime(new Date(2026, 11, 23, 14, 32));
    open(THERE);
    page.hidden = true;
    vi.setSystemTime(new Date(2026, 11, 24, 14, 32));
    http.mockImplementation(nothing);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await pass(0);
    expect(line()).toContain('What you see is from 23 Dec, 14:32.');
  });
});

describe('opening Dusk while it is stopped', () => {
  type Handler = (event: { request: object; respondWith: (answer: Promise<Response>) => void }) => void;
  /** What the service worker answers a request with, or null when it leaves it to the browser. */
  async function answer(request: { url?: string; mode?: string; destination?: string; method?: string }): Promise<Response | null> {
    const handlers: Record<string, Handler> = {};
    new Function('self', shellFiles()['sw.js'].body)({ addEventListener: (type: string, run: Handler) => { handlers[type] = run; } });
    let given: Promise<Response> | null = null;
    handlers.fetch({
      request: { url: `https://${THERE}/`, mode: 'navigate', destination: 'document', method: 'GET', ...request },
      respondWith: (reply) => { given = reply; },
    });
    return given;
  }

  it('shows its own page when nothing answers, or a proxy answers for it', async () => {
    http.mockImplementation(nothing);
    const page = await answer({});
    expect(page?.headers.get('Content-Type')).toContain('text/html');
    expect(await page?.text()).toBe(awayPage());
    http.mockImplementation(status(502));
    expect(await (await answer({}))?.text()).toContain('data-away="stopped"');
  });

  it('waits ten seconds for an answer, not as long as a browser does', async () => {
    const late = (ms: number) => () => new Promise<Response>((done) => { setTimeout(() => done(new Response('Dusk')), ms); });
    const opened = async (ms: number) => {
      http.mockImplementation(late(ms));
      const shown = answer({}).then((page) => page!.text());
      await pass(10_000);
      return shown;
    };
    expect(await opened(9_000)).toBe('Dusk');
    expect(await opened(60_000)).toContain('data-away="silent"');
  });

  it('hands on every answer of Dusk itself, also a refusal', async () => {
    for (const code of [200, 401, 404, 500]) {
      http.mockImplementation(status(code));
      expect((await answer({}))?.status).toBe(code);
    }
  });

  it.each([
    ['a request of the page', { mode: 'cors', destination: '' }],
    ['a picture', { mode: 'no-cors', destination: 'image' }],
    ['a frame', { destination: 'iframe' }],
    ['a sign-in that comes back', { url: `https://${THERE}/api/connectors/callback?code=1` }],
    ['a form', { method: 'POST' }],
  ])('leaves %s to the browser', async (_, request) => {
    http.mockImplementation(nothing);
    expect(await answer(request)).toBeNull();
    expect(http).not.toHaveBeenCalled();
  });

  /** Runs the page's own script and gives what a person reads on it. */
  function visit(hostname: string, { online = true, proxy = '' }: { online?: boolean; proxy?: string } = {}) {
    const html = awayPage();
    const parts = new Map<string, { textContent: string; hidden: boolean }>();
    const reload = vi.fn();
    runInNewContext(html.match(/<script>([^]*)<\/script>/)![1], {
      document: {
        hidden: false, documentElement: { dataset: { away: proxy }, classList: { add() {} } },
        getElementById: (id: string) => parts.get(id) ?? parts.set(id, { textContent: '', hidden: true }).get(id),
      },
      window: win, localStorage, location: { hostname, reload }, navigator: { onLine: online }, fetch: http,
      setInterval, setTimeout, AbortSignal, TypeError, Date,
    });
    const text = (id: string) => (parts.get(id)?.hidden === false || id !== 'start' ? parts.get(id)?.textContent ?? '' : '');
    return { title: () => text('title'), hint: () => text('hint'), command: () => text('command'), reload };
  }

  it('has the words of the open page in every case', () => {
    store.set(ABOUT_KEY, JSON.stringify({ name: 'Studio' }));
    for (const [hostname, name] of [[HERE, null], [THERE, 'Studio']] as const) {
      for (const proxy of ['stopped', 'silent', 'offline'] as const) {
        const seen = visit(hostname, { proxy });
        expect({ title: seen.title(), hint: seen.hint() }).toEqual(awayWords(proxy, name));
      }
    }
    store.clear();
    expect(visit(THERE).title()).toBe(awayWords('silent', '').title);
    expect(visit(THERE, { online: false }).title()).toBe(awayWords('offline', '').title);
  });

  it('says that Dusk is being updated, without a command, when the open page heard that', async () => {
    http.mockImplementation(nothing);
    for (const [hostname, name] of [[HERE, null], [THERE, 'Studio']] as const) {
      store.set(ABOUT_KEY, JSON.stringify({ name: 'Studio', command: COMMAND, updateEnds: Date.now() + UPDATE_LIMIT_MS }));
      const seen = visit(hostname);
      expect([seen.title(), seen.hint(), seen.command()]).toEqual([...Object.values(awayWords('updating', name)), '']);
      await pass(UPDATE_LIMIT_MS + 2_000);
      expect(seen.title()).toBe(awayWords(name ? 'silent' : 'stopped', name).title);
    }
  });

  it('gives Dusk its time to open before it tries once more', async () => {
    const seen = visit(THERE);
    await pass(20_000);
    expect(seen.reload).toHaveBeenCalledOnce();
    expect([seen.title(), seen.hint()]).toEqual([OPENING.title, '']);
    await pass(20_000);
    expect(seen.reload).toHaveBeenCalledTimes(2);
  });

  it('shows the command on its own computer, and opens Dusk as soon as it answers', async () => {
    store.set(ABOUT_KEY, JSON.stringify({ name: 'Studio', command: COMMAND }));
    http.mockImplementation(nothing);
    const seen = visit(HERE);
    expect([seen.title(), seen.hint(), seen.command()]).toEqual([awayWords('stopped', null).title, START_WITH, COMMAND]);
    await pass(10_000);
    expect(seen.reload).not.toHaveBeenCalled();
    http.mockImplementation(status(200));
    await pass(2_000);
    expect(seen.reload).toHaveBeenCalledOnce();
  });
});
