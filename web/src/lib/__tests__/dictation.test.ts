import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { ASK_EVERY_MS, awayNow, watchDusk, type DuskWatch } from '@/lib/away';
import { canAutoReloadOnChunkError } from '@/lib/chunk-recovery';
import { awaitsWords, BUSY_MS, microphoneWords, noRecordingWords, useAwaitsWords, useWordsToCome, useWriting, whyNoRecording, writeDown } from '@/lib/dictation';

const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const written = () => Promise.resolve(json({ ok: true, text: ' Yes, correct them. ' }));
const nothing = () => Promise.reject(new TypeError('Failed to fetch'));
/** A connection that is dead without the browser knowing it. */
const silence = (signal?: AbortSignal | null) =>
  new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))));
const voice = new Blob(['x'.repeat(400)], { type: 'audio/webm' });

/** Dusk as the page sees it: whether it runs, and what it says to a recording. */
let up = true;
let answer: (signal?: AbortSignal | null) => Promise<Response>;
let recordings = 0;
let page: EventTarget & { hidden: boolean };

beforeEach(() => {
  vi.useFakeTimers();
  installBrowser();
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', page);
  Object.assign(window, { location: { hostname: 'studio.example.ts.net' } });
  vi.stubGlobal('navigator', { onLine: true });
  [up, answer, recordings] = [true, written, 0];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    if (!up) return nothing();
    if (url !== '/api/voice/transcribe') return json({});
    recordings += 1;
    return answer(init?.signal);
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('a recording that is written down', () => {
  const start = async () => {
    const { now } = await mount(() => useWriting('card'));
    const end = vi.fn();
    let words!: Promise<string | null>;
    await act(async () => {
      words = writeDown(voice, 'card');
      words.then(end, end);
    });
    return { words, end, now, waits: () => now()?.waits };
  };

  it('goes out once while Dusk answers', async () => {
    const { words, now } = await start();
    expect(await words).toBe('Yes, correct them.');
    expect([recordings, now()]).toEqual([1, null]);
  });

  it('waits while Dusk is away, and goes out again when it is back', async () => {
    up = false;
    const { words, waits, now, end } = await start();
    await pass(60_000);
    expect([waits(), end.mock.calls]).toEqual([true, []]);
    up = true;
    await pass(ASK_EVERY_MS);
    expect(await words).toBe('Yes, correct them.');
    expect(now()).toBeNull();
  });

  it('goes out again when Dusk went away in the middle, though the browser still waits for the old answer', async () => {
    const watch: DuskWatch = watchDusk(() => undefined);
    watch.alive();
    answer = silence;
    const { words, waits, end } = await start();
    up = false;
    watch.broken();
    await pass(5_000);
    expect([waits(), recordings, end.mock.calls]).toEqual([true, 1, []]);
    [up, answer] = [true, written];
    await pass(ASK_EVERY_MS * 2);
    expect(await words).toBe('Yes, correct them.');
    expect(recordings).toBe(2);
    watch.stop();
  });

  it('gets more time when the recording itself fills a slow network, so that Dusk only seems away', async () => {
    const watch: DuskWatch = watchDusk(() => undefined);
    answer = (signal) => new Promise((done, reject) => {
      signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
      setTimeout(() => done(json({ ok: true, text: 'Yes, correct them.' })), 20_000);
    });
    const { words } = await start();
    for (let times = 0; times < 2; times += 1) {
      up = false;
      watch.broken();
      await pass(5_000);
      up = true;
      await pass(ASK_EVERY_MS * 2);
    }
    await pass(20_000);
    expect(await words).toBe('Yes, correct them.');
    expect(recordings).toBe(2);
    watch.stop();
  });

  it('goes out again after a time in the pocket, though Dusk never seemed to be away', async () => {
    let back = () => {};
    const watch: DuskWatch = watchDusk(() => back());
    watch.alive();
    answer = silence;
    const { words } = await start();
    // The phone runs nothing for a minute, and the connections it had are dead by then.
    vi.setSystemTime(Date.now() + 60_000);
    answer = written;
    back = () => watch.alive();
    await act(async () => { page.dispatchEvent(new Event('visibilitychange')); });
    await pass(1);
    expect([recordings, awayNow()]).toEqual([2, null]);
    expect(await words).toBe('Yes, correct them.');
    watch.stop();
  });

  it('is left alone when the live connection breaks and comes back before it goes out', async () => {
    const watch: DuskWatch = watchDusk(() => undefined);
    watch.broken();
    await pass(10);
    answer = silence;
    const { end } = await start();
    await act(async () => watch.alive());
    await pass(60_000);
    expect([recordings, end.mock.calls]).toEqual([1, []]);
    watch.stop();
  });

  it.each([
    ['the answer Dusk gives while it closes', () => json({ error: 'Service Unavailable', message: 'Service Unavailable', statusCode: 503 }, 503)],
    ['a refusal because Dusk cannot tell now whose device this is', () => json({ error: 'Not signed in' }, 401, { 'retry-after': '5' })],
  ])('goes out again after %s', async (_name, refusal) => {
    answer = async () => refusal();
    const { words, end } = await start();
    await pass(ASK_EVERY_MS - 1);
    expect([recordings, end.mock.calls]).toEqual([1, []]);
    answer = written;
    await pass(1);
    expect(await words).toBe('Yes, correct them.');
  });

  it('keeps the page from loading itself anew until it is written down', async () => {
    up = false;
    const { words } = await start();
    await pass(10_000);
    expect(canAutoReloadOnChunkError()).toBe(false);
    up = true;
    await pass(ASK_EVERY_MS);
    await words;
    expect(canAutoReloadOnChunkError()).toBe(true);
  });

  it('comes after the one Dusk is busy with', async () => {
    answer = async () => json({ error: 'Voice transcription is already running' }, 429);
    const { words, waits, end } = await start();
    await pass(BUSY_MS - 1);
    expect([waits(), recordings, end.mock.calls]).toEqual([false, 1, []]);
    answer = written;
    await pass(1);
    expect(await words).toBe('Yes, correct them.');
  });

  it.each([['Voice transcription failed', 500], ['Not signed in', 401]])('is not sent again when Dusk said "%s"', async (error, status) => {
    answer = async () => json({ error }, status);
    const { words } = await start();
    await expect(words).rejects.toThrow(error);
    await pass(60_000);
    expect(recordings).toBe(1);
  });

  it('is thrown away while it waits', async () => {
    up = false;
    const { words, now, end } = await start();
    await pass(10_000);
    await act(async () => now()!.discard());
    expect(now()).toBeNull();
    await pass(ASK_EVERY_MS);
    expect(end).toHaveBeenCalledOnce();
    expect(await words).toBeNull();
    up = true;
    await pass(60_000);
    expect(recordings).toBe(0);
  });

  it('causes no unhandled rejection when thrown away while the request is in flight', async () => {
    answer = silence;
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { words, now } = await start();
      await act(async () => now()!.discard());
      expect(await words).toBeNull();
      await pass(10);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('the microphone', () => {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn<() => Promise<unknown>>();
  class Recorder {
    static isTypeSupported = () => true;
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: (event: { data: Blob }) => void = () => undefined;
    onstop: () => void = () => undefined;
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable({ data: voice });
      this.onstop();
    }
  }
  beforeEach(() => {
    getUserMedia.mockReset().mockResolvedValue({ getTracks: () => [track] });
    vi.stubGlobal('navigator', { onLine: true, mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', Recorder);
    Object.assign(window, { setInterval, clearInterval, isSecureContext: true });
  });
  const open = async (targetKey = 'ask-1') => {
    const calls = { onTranscript: vi.fn(), onBackgroundTranscript: vi.fn(), onBackgroundError: vi.fn() };
    return { ...calls, ...(await mount(() => useVoiceRecorder(calls.onTranscript, { place: 'card', targetKey, ...calls }))) };
  };
  /** Speaks and stops while Dusk is away. */
  const waiting = async () => {
    const hook = await open();
    await act(() => hook.now().start());
    expect(hook.now().recording).toBe(true);
    up = false;
    await act(async () => hook.now().stop());
    await pass(10_000);
    expect(hook.now()).toMatchObject({ recording: false, transcribing: true, waiting: true, error: null });
    return hook;
  };

  it('is there where the browser records, and nowhere else', () => {
    expect(whyNoRecording()).toBeNull();
    vi.stubGlobal('navigator', {});
    expect(whyNoRecording()).toBe('browser');
    Object.assign(window, { isSecureContext: false });
    expect(whyNoRecording()).toBe('address');
    expect(noRecordingWords()).toContain('starts with https');
  });

  it.each([['NotAllowedError', 'allow it'], ['NotFoundError', 'no microphone'], ['NotReadableError', 'in use'], ['TypeError', 'did not start']])(
    'says what helps after a %s', async (name, words) => {
      expect(microphoneWords(Object.assign(new Error('Permission denied'), { name }))).toContain(words);
      getUserMedia.mockRejectedValueOnce(Object.assign(new Error('Permission denied'), { name }));
      const { now } = await open();
      await act(() => now().start());
      expect(now()).toMatchObject({ recording: false, error: expect.stringContaining(words) });
    });

  it('says that words are still to come from the first one until they are in the field, or thrown away', async () => {
    const { now: toCome } = await mount(() => [useWordsToCome('card'), useWordsToCome('another card')]);
    const { now, onTranscript } = await open();
    expect(toCome()).toEqual([false, false]);
    await act(() => now().start());
    expect(toCome()).toEqual([true, false]);
    // The recorder takes a moment to stop.
    let end = () => {};
    vi.spyOn(Recorder.prototype, 'stop').mockImplementationOnce(function (this: Recorder) {
      end = () => {
        this.ondataavailable({ data: voice });
        this.onstop();
      };
    });
    await act(async () => now().stop());
    expect([now().recording, toCome()]).toEqual([false, [true, false]]);
    let say = () => {};
    answer = () => new Promise((done) => { say = () => done(json({ ok: true, text: 'Yes, correct them.' })); });
    await act(async () => end());
    expect([now().transcribing, toCome()]).toEqual([true, [true, false]]);
    await act(async () => say());
    await pass(1);
    expect([onTranscript.mock.calls, toCome()]).toEqual([[['Yes, correct them.']], [false, false]]);
    await act(() => now().start());
    await act(async () => now().cancel());
    expect(toCome()).toEqual([false, false]);
  });

  it('puts the words into the field when Dusk is back', async () => {
    const { now, onTranscript } = await waiting();
    up = true;
    await pass(ASK_EVERY_MS);
    expect(onTranscript).toHaveBeenCalledWith('Yes, correct them.');
    expect(now()).toMatchObject({ transcribing: false, waiting: false });
  });

  it('keeps the words of a card that was left meanwhile', async () => {
    const { unmount, onTranscript, onBackgroundTranscript } = await waiting();
    await unmount();
    up = true;
    await pass(ASK_EVERY_MS);
    expect(onBackgroundTranscript).toHaveBeenCalledWith('Yes, correct them.', 'ask-1');
    expect(onTranscript).not.toHaveBeenCalled();
  });

  it('is written down when the person leaves the card before the recorder has stopped', async () => {
    const { now, unmount, onBackgroundTranscript } = await open();
    await act(() => now().start());
    let end = () => {};
    vi.spyOn(Recorder.prototype, 'stop').mockImplementationOnce(function (this: Recorder) {
      this.state = 'inactive';
      end = () => {
        this.ondataavailable({ data: voice });
        this.onstop();
      };
    });
    await act(async () => now().stop());
    await unmount();
    end();
    await pass(1);
    expect(onBackgroundTranscript).toHaveBeenCalledWith('Yes, correct them.', 'ask-1');
  });

  it('says that nothing was heard when the recorder gave no sound', async () => {
    const { now } = await open();
    await act(() => now().start());
    vi.spyOn(Recorder.prototype, 'stop').mockImplementationOnce(function (this: Recorder) { this.onstop(); });
    await act(async () => now().stop());
    expect([now().error, recordings]).toEqual(['No speech detected.', 0]);
  });

  it('says to a card that was left that nothing was heard', async () => {
    const { unmount, onBackgroundError } = await waiting();
    await unmount();
    [up, answer] = [true, async () => json({ ok: true, text: ' ' })];
    await pass(ASK_EVERY_MS);
    expect(onBackgroundError).toHaveBeenCalledWith('No speech detected.');
  });

  it.each([['the same ask', 'ask-1', 1, 0], ['a newer ask', 'ask-2', 0, 1]])(
    'is there again when the person comes back to the card with %s, and puts its words there', async (_name, targetKey, shown, kept) => {
      const left = await waiting();
      await left.unmount();
      const { now, onTranscript, onBackgroundTranscript } = await open(targetKey);
      expect(now()).toMatchObject({ transcribing: true, waiting: true });
      up = true;
      await pass(ASK_EVERY_MS);
      expect(now()).toMatchObject({ transcribing: false, waiting: false });
      expect([onTranscript, onBackgroundTranscript, left.onBackgroundTranscript].map((called) => called.mock.calls.length)).toEqual([shown, kept, 0]);
    });

  it('can be thrown away by a person who comes back to the card', async () => {
    await (await waiting()).unmount();
    const { now } = await open();
    await act(async () => now().cancel());
    expect(now()).toMatchObject({ transcribing: false, waiting: false, error: null });
    up = true;
    await pass(60_000);
    expect(recordings).toBe(0);
  });

  it('tells its card until the words are there, or it is clear that none come', async () => {
    const card = await mount(() => useAwaitsWords('card'));
    const { now, onTranscript, unmount } = await open();
    const speak = async () => {
      await act(() => now().start());
      expect(card.now()).toBe(true);
    };
    // They are in the box before the card may go on.
    onTranscript.mockImplementation(() => expect(awaitsWords('card')).toBe(true));
    await speak();
    await act(async () => now().stop());
    await pass(1);
    expect([onTranscript.mock.calls.length, card.now()]).toEqual([1, false]);

    await speak();
    await act(async () => now().cancel());
    expect(card.now()).toBe(false);

    up = false;
    await speak();
    await act(async () => now().stop());
    await pass(10_000);
    expect(card.now()).toBe(true);
    await act(async () => now().cancel());
    expect(card.now()).toBe(false);

    await speak();
    await unmount();
    expect([card.now(), onTranscript.mock.calls.length]).toEqual([false, 1]);
  });

  it('releases the speaking guard even when stop throws or onTranscript fails', async () => {
    const card = await mount(() => useAwaitsWords('card'));
    const { now, onTranscript } = await open();
    await act(() => now().start());
    expect(card.now()).toBe(true);
    vi.spyOn(Recorder.prototype, 'stop').mockImplementationOnce(() => { throw new Error('stop failed'); });
    await act(async () => now().stop());
    expect(card.now()).toBe(false);

    onTranscript.mockImplementationOnce(() => { throw new Error('field failed'); });
    await act(() => now().start());
    expect(card.now()).toBe(true);
    await act(async () => {
      try { now().stop(); } catch { /* ignore */ }
    });
    await pass(1);
    expect(card.now()).toBe(false);
  });

  it('can be used again after the recording was thrown away', async () => {
    const { now } = await waiting();
    await act(async () => now().cancel());
    expect(now()).toMatchObject({ transcribing: false, waiting: false, error: null });
    up = true;
    await pass(60_000);
    expect(recordings).toBe(0);
    await act(() => now().start());
    expect(now().recording).toBe(true);
  });
});
