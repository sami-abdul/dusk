import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowser, mount } from '@/components/comms/__tests__/harness';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';
import { ASK_EVERY_MS, watchDusk, type DuskWatch } from '@/lib/away';
import { canAutoReloadOnChunkError } from '@/lib/chunk-recovery';
import { BUSY_MS, microphoneWords, noRecordingWords, whyNoRecording, writeDown } from '@/lib/dictation';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const written = () => Promise.resolve(json({ ok: true, text: ' Yes, correct them. ' }));
const nothing = () => Promise.reject(new TypeError('Failed to fetch'));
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
  const start = () => {
    const [stop, waits] = [new AbortController(), vi.fn()];
    const words = writeDown(voice, stop.signal, waits);
    const end = vi.fn();
    words.then(end, end);
    return { words, stop, waits, end };
  };

  it('goes out once while Dusk answers', async () => {
    const { words, waits } = start();
    expect(await words).toBe('Yes, correct them.');
    expect([recordings, waits.mock.calls.flat()]).toEqual([1, []]);
  });

  it('waits while Dusk is away, and goes out again when it is back', async () => {
    up = false;
    const { words, waits, end } = start();
    await pass(60_000);
    expect(waits).toHaveBeenLastCalledWith(true);
    expect(end).not.toHaveBeenCalled();
    up = true;
    await pass(ASK_EVERY_MS);
    expect(await words).toBe('Yes, correct them.');
    expect(waits).toHaveBeenLastCalledWith(false);
  });

  it('goes out again when Dusk went away in the middle, though the browser still waits for the old answer', async () => {
    const watch: DuskWatch = watchDusk(() => undefined);
    watch.alive();
    answer = (signal) => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))));
    const { words, waits, end } = start();
    up = false;
    watch.broken();
    await pass(5_000);
    expect(waits).toHaveBeenLastCalledWith(true);
    expect([recordings, end.mock.calls]).toEqual([1, []]);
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
    const { words } = start();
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

  it('goes out again after the answer Dusk gives while it closes', async () => {
    answer = async () => json({ error: 'Service Unavailable', message: 'Service Unavailable', statusCode: 503 }, 503);
    const { words, end } = start();
    await pass(ASK_EVERY_MS - 1);
    expect([recordings, end.mock.calls]).toEqual([1, []]);
    answer = written;
    await pass(1);
    expect(await words).toBe('Yes, correct them.');
  });

  it('keeps the page from loading itself anew until it is written down', async () => {
    up = false;
    const { words } = start();
    await pass(10_000);
    expect(canAutoReloadOnChunkError()).toBe(false);
    up = true;
    await pass(ASK_EVERY_MS);
    await words;
    expect(canAutoReloadOnChunkError()).toBe(true);
  });

  it('comes after the one Dusk is busy with', async () => {
    answer = async () => json({ error: 'Voice transcription is already running' }, 429);
    const { words, waits, end } = start();
    await pass(BUSY_MS - 1);
    expect([recordings, end.mock.calls]).toEqual([1, []]);
    answer = written;
    await pass(1);
    expect(await words).toBe('Yes, correct them.');
    expect(waits).not.toHaveBeenCalledWith(true);
  });

  it('is not sent again when Dusk could not write it down', async () => {
    answer = async () => json({ error: 'Voice transcription failed' }, 500);
    await expect(start().words).rejects.toThrow('Voice transcription failed');
    await pass(60_000);
    expect(recordings).toBe(1);
  });

  it('is thrown away while it waits', async () => {
    up = false;
    const { words, stop, end } = start();
    await pass(10_000);
    stop.abort();
    await pass(ASK_EVERY_MS);
    expect(end).toHaveBeenCalledOnce();
    await expect(words).rejects.toBe(stop.signal.reason);
    up = true;
    await pass(60_000);
    expect(recordings).toBe(0);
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
  const open = async () => {
    const [onTranscript, onBackgroundTranscript] = [vi.fn(), vi.fn()];
    return { onTranscript, onBackgroundTranscript, ...(await mount(() => useVoiceRecorder(onTranscript, { targetKey: 'card', onBackgroundTranscript }))) };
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
    expect(onBackgroundTranscript).toHaveBeenCalledWith('Yes, correct them.', 'card');
    expect(onTranscript).not.toHaveBeenCalled();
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
