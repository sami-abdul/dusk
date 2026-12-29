import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shellFiles } from '../../../vite/brand-shell';

/** Whether the browser lets the page play sounds by now. Until then it leaves the page without an answer. */
let lets: boolean;
/** How long the device takes to start. */
let wakesIn: number;
let made: FakeAudio[];
/** A step of a volume: at once, or in a line or a curve from the step before. */
interface Step { how: 'at once' | 'line' | 'curve'; value: number; at: number }
/** Every tone that was written, with the volume it follows. */
let tones: { hertz: number; from: number; to: number; volume: Step[]; end: () => void }[];

class FakeAudio extends EventTarget {
  state = 'suspended';
  currentTime = 7;
  destination = {};
  constructor() { super(); made.push(this); }
  /** Who waits for it to run. All of them hear of it when it does. */
  waiting: (() => void)[] = [];
  resume = vi.fn(() => {
    const runs = () => {
      this.state = 'running';
      for (const hears of this.waiting.splice(0)) hears();
    };
    if (lets && wakesIn > 0) setTimeout(runs, wakesIn);
    else if (lets) runs();
    return this.state === 'running' ? Promise.resolve() : new Promise<void>((done) => { this.waiting.push(done); });
  });
  suspend = vi.fn(async () => { this.state = 'suspended'; });
  createOscillator() {
    const wave = Object.assign(new EventTarget(), {
      frequency: { value: 0 }, tone: { hertz: 0, from: 0, to: 0, volume: [] as Step[], end: () => { wave.dispatchEvent(new Event('ended')); } },
      connect: (volume: { steps: Step[] }) => { wave.tone.volume = volume.steps; return volume; },
      start: (at: number) => { Object.assign(wave.tone, { hertz: wave.frequency.value, from: at }); tones.push(wave.tone); },
      stop: (at: number) => { wave.tone.to = at; },
    });
    return wave;
  }
  createGain() {
    const steps: Step[] = [];
    const step = (how: Step['how']) => (value: number, at: number) => void steps.push({ how, value, at });
    return { steps, gain: { setValueAtTime: step('at once'), linearRampToValueAtTime: step('line'), exponentialRampToValueAtTime: step('curve') }, connect: () => undefined };
  }
}

/** The page loads, and runs this file for the first time. */
async function start() {
  vi.resetModules();
  return import('@/lib/alert-sound');
}
/** How loud a tone is at a time, by the steps of its volume. */
function loudAt(volume: Step[], at: number): number {
  const next = volume.findIndex((step) => step.at > at);
  if (next === -1) return volume.at(-1)!.value;
  if (next === 0) return 1;
  const [before, after] = [volume[next - 1], volume[next]];
  const way = (at - before.at) / (after.at - before.at);
  if (after.how === 'at once') return before.value;
  return after.how === 'line' ? before.value + (after.value - before.value) * way : before.value * (after.value / before.value) ** way;
}
/** The highest point of all tones together, where 1 is the loudest that a device plays. */
function loudest(): number {
  let peak = 0;
  for (let at = made[0].currentTime; at < made[0].currentTime + 1; at += 1 / 48_000) {
    const now = tones.reduce((sum, { hertz, from, to, volume }) =>
      (at < from || at > to ? sum : sum + loudAt(volume, at) * Math.sin(2 * Math.PI * hertz * (at - from))), 0);
    peak = Math.max(peak, Math.abs(now));
  }
  return peak;
}
const press = (type: string) => window.dispatchEvent(new Event(type));
const settled = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  lets = true;
  wakesIn = 0;
  made = [];
  tones = [];
  vi.useFakeTimers();
  vi.stubGlobal('AudioContext', FakeAudio);
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the sound for a new card', () => {
  it('is two short tones that are heard beside music, without a click', async () => {
    const { playSound, SOUND_MS } = await start();
    expect(await playSound()).toBe(true);
    const [first, second] = tones.filter(({ volume }) => Math.max(...volume.map(({ value }) => value)) > 0.1);
    expect(second.hertz / first.hertz).toBeCloseTo(1.5, 1);
    expect(second.from).toBeGreaterThan(first.from);
    // It starts half a second after the audio, because a device can stay silent that long, and is over within a second.
    expect(first.from - made[0].currentTime).toBeCloseTo(0.5, 2);
    const ends = Math.max(...tones.map(({ to }) => to));
    expect(ends - first.from).toBeLessThan(1);
    expect(ends - made[0].currentTime).toBeCloseTo(SOUND_MS / 1000, 2);
    // Loud enough to be heard beside music, with room left to the loudest. Each tone comes from silence and goes back to it.
    expect(loudest()).toBeCloseTo(0.35, 2);
    for (const { volume, from, to } of tones) {
      expect(loudAt(volume, from)).toBe(0);
      expect(loudAt(volume, to)).toBeLessThan(0.001);
    }
  });

  it('plays once when it is asked for twice, and lets the device rest after it', async () => {
    const { playSound } = await start();
    expect(await Promise.all([playSound(), playSound()])).toEqual([true, true]);
    const written = tones.length;
    expect(await playSound()).toBe(true);
    expect([tones.length, made.length, made[0].state]).toEqual([written, 1, 'running']);
    tones.reduce((last, tone) => (tone.to > last.to ? tone : last)).end();
    expect(made[0].state).toBe('suspended');
    await vi.advanceTimersByTimeAsync(5_000);
    await playSound();
    expect([tones.length, made.length]).toEqual([2 * written, 1]);
  });

  it('says no after half a second where the browser does not allow it yet, and leaves nothing that a later press would start', async () => {
    lets = false;
    const { soundAllowed, soundReady } = await start();
    const answer = soundReady();
    await vi.advanceTimersByTimeAsync(500);
    expect([await answer, soundAllowed()]).toEqual([false, false]);
    expect(made[0].suspend).toHaveBeenCalled();
  });

  it('waits some seconds for a device that has to wake up first, with the press that allows it and with a card', async () => {
    const { allowSoundWithAPress, playSound, soundAllowed } = await start();
    wakesIn = 4_000;
    allowSoundWithAPress();
    press('click');
    await vi.advanceTimersByTimeAsync(4_000);
    expect([soundAllowed(), made[0].state]).toEqual([true, 'suspended']);
    const played = playSound();
    await vi.advanceTimersByTimeAsync(3_900);
    expect(tones).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    expect([await played, tones.length > 0]).toEqual([true, true]);
  });

  it('asks the browser again once a sound did not start, and the next press can bring it back', async () => {
    const { allowSoundWithAPress, playSound, soundAllowed, soundReady } = await start();
    allowSoundWithAPress();
    await soundReady();
    lets = false;
    const played = playSound();
    await vi.advanceTimersByTimeAsync(5_000);
    expect([await played, soundAllowed(), tones]).toEqual([false, false, []]);
    const ready = soundReady();
    await vi.advanceTimersByTimeAsync(500);
    expect(await ready).toBe(false);
    lets = true;
    press('click');
    await settled();
    // It rests again after that, so nothing keeps the computer awake.
    expect([soundAllowed(), made[0].state]).toEqual([true, 'suspended']);
  });

  it('is allowed by the first press anywhere in the page, within that press', async () => {
    lets = false;
    const { allowSoundWithAPress, onSoundAllowed, soundAllowed } = await start();
    const heard = vi.fn();
    onSoundAllowed(heard);
    allowSoundWithAPress();
    // Not every kind of press counts in every browser.
    press('pointerdown');
    await vi.advanceTimersByTimeAsync(500);
    expect([soundAllowed(), heard.mock.calls.length]).toEqual([false, 0]);
    lets = true;
    const { resume } = made[0];
    resume.mockClear();
    press('click');
    // Safari forgets the press as soon as the page waits for something.
    expect(resume).toHaveBeenCalledTimes(1);
    await settled();
    expect([soundAllowed(), heard.mock.calls.length, tones]).toEqual([true, 1, []]);
    press('click');
    await settled();
    expect([resume.mock.calls.length, heard.mock.calls.length, made[0].state]).toEqual([1, 1, 'suspended']);
  });

  it('listens for no press any more once it is told to stop', async () => {
    const { allowSoundWithAPress } = await start();
    allowSoundWithAPress()();
    press('click');
    expect(made).toEqual([]);
  });

  it('starts again only once the audio has come to rest, which Safari calls running until then', async () => {
    const { playSound, soundReady } = await start();
    await soundReady();
    let rested!: () => void;
    made[0].suspend.mockImplementationOnce(() => new Promise<void>((resolve) => { rested = () => { made[0].state = 'suspended'; resolve(); }; }));
    await playSound();
    for (const { end } of tones) end();
    await vi.advanceTimersByTimeAsync(2_000);
    made[0].resume.mockClear();
    const played = playSound();
    await settled();
    expect(made[0].resume).not.toHaveBeenCalled();
    rested();
    expect(await played).toBe(true);
    expect(made[0].resume).toHaveBeenCalledTimes(1);
  });

  it('asks within the press also when the rest from before it never came, as in Safari', async () => {
    const { allowSoundWithAPress, soundReady } = await start();
    lets = false;
    const asked = soundReady();
    made[0].suspend.mockImplementationOnce(() => new Promise<void>(() => undefined));
    await vi.advanceTimersByTimeAsync(500);
    expect([await asked, made[0].state]).toEqual([false, 'suspended']);
    lets = true;
    made[0].resume.mockClear();
    allowSoundWithAPress();
    press('pointerdown');
    expect(made[0].resume).toHaveBeenCalledTimes(1);
  });

  it('is none in a browser without audio, and nothing fails', async () => {
    vi.stubGlobal('AudioContext', undefined);
    const { playSound, soundReady } = await start();
    expect([await playSound(), await soundReady()]).toEqual([false, false]);
  });
});

describe('the notification while the page is closed', () => {
  /** What the server says about a card that somebody may have dealt with. */
  let mayRing: (url: string) => Promise<Response>;
  let asked: string[];
  let shown: { title: string; options: Record<string, unknown> }[];
  let comes: (alert: object) => Promise<unknown>;
  const silent = () => shown.map(({ options }) => options.silent);

  beforeEach(() => {
    asked = [];
    shown = [];
    mayRing = async () => Response.json({ ring: true });
    vi.stubGlobal('fetch', (url: string, { signal }: { signal: AbortSignal }) => {
      asked.push(url);
      return Promise.race([mayRing(url), new Promise((_, late) => signal.addEventListener('abort', () => late(signal.reason)))]);
    });
    vi.stubGlobal('AbortSignal', { timeout: (ms: number) => { const own = new AbortController(); setTimeout(() => own.abort(), ms); return own.signal; } });
    const handlers: Record<string, (event: object) => void> = {};
    new Function('self', shellFiles()['sw.js'].body)({
      addEventListener: (type: string, run: (event: object) => void) => { handlers[type] = run; },
      registration: { showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }) },
      clients: { matchAll: async () => [] },
    });
    comes = (alert) => {
      let done!: Promise<unknown>;
      handlers.push({ data: { json: () => ({ title: 'Choose the paper size', tag: 'card-1', ...alert }) }, waitUntil: (work: Promise<unknown>) => { done = work; } });
      return done;
    };
  });

  it('says so to the server by the word that came with it, and only once it is shown', async () => {
    const said: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      said.push([url, init.method, JSON.parse(String(init.body)), shown.length]);
      throw new TypeError('Failed to fetch');
    });
    await comes({ silent: true, cardId: 'card-1' });
    expect(said).toEqual([]);
    await comes({ silent: true, cardId: 'card-1', shown: 'a-word' });
    expect(said).toEqual([['/api/push/shown', 'POST', { word: 'a-word' }, 2]]);
  });

  it.each([
    ['says so', { silent: true, cardId: 'card-1' }],
    // The computer rings for none that came from an older version.
    ['says nothing about it', {}],
  ])('has no sound when the server %s, and nobody is asked', async (_what, alert) => {
    await comes(alert);
    expect([silent(), asked]).toEqual([[true], []]);
  });

  it('has a sound when the server says so and the card still waits', async () => {
    await comes({ silent: false, cardId: 'card 1&2' });
    expect([silent(), asked]).toEqual([[false], ['/api/push/may-ring?card=card%201%262']]);
  });

  it('comes without a sound for a card that somebody dealt with on another device', async () => {
    mayRing = async () => Response.json({ ring: false });
    await comes({ silent: false, cardId: 'card-1' });
    expect(silent()).toEqual([true]);
    // That was no ring, so the next card has one.
    mayRing = async () => Response.json({ ring: true });
    await comes({ silent: false, cardId: 'card-2' });
    expect(silent()).toEqual([true, false]);
  });

  it.each<[string, typeof mayRing]>([
    ['cannot be reached', async () => { throw new TypeError('Failed to fetch'); }],
    ['asks for a sign-in first', async () => new Response('<html>', { status: 401 })],
    ['takes too long', () => new Promise(() => {})],
  ])('has a sound when the server %s', async (_why, how) => {
    mayRing = how;
    const done = comes({ silent: false, cardId: 'card-1' });
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(silent()).toEqual([false]);
  });

  it('comes also in a browser that is too old to ask with a time limit, and so does the next one', async () => {
    vi.stubGlobal('AbortSignal', {});
    await comes({ silent: false, cardId: 'card-1' });
    await comes({ silent: true, cardId: 'card-2' });
    expect(silent()).toEqual([false, true]);
  });

  it('rings once for several that come together, and again ten seconds later', async () => {
    await Promise.all(['card-1', 'card-2', 'card-3'].map((cardId) => comes({ silent: false, cardId, tag: cardId })));
    expect(silent()).toEqual([false, true, true]);
    await vi.advanceTimersByTimeAsync(10_000);
    await comes({ silent: false, cardId: 'card-4' });
    expect(silent()).toEqual([false, true, true, false]);
  });
});
