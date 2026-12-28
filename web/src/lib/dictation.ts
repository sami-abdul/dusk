import { useSyncExternalStore } from 'react';
import { BRAND } from '@dusk/shared/brand';
import { api, ApiError } from './api';
import { ASK_EVERY_MS, awayNow, foundDusk, subscribeAway, subscribeBack, timesLost, untilDuskAnswers } from './away';
import { registerUnsentWorkGuard } from './chunk-recovery';
import { NoAnswerError } from './reach';

/** Why nobody can record in this browser here, or null when it can. A page at a plain `http` address gets no microphone. */
export function whyNoRecording(): 'address' | 'browser' | null {
  const microphone = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices?.getUserMedia;
  if (typeof microphone === 'function' && typeof MediaRecorder === 'function') return null;
  return typeof window !== 'undefined' && window.isSecureContext === false ? 'address' : 'browser';
}

/** The same in words, for whoever looks for the microphone. */
export const noRecordingWords = (): string =>
  whyNoRecording() === 'address'
    ? `There is no microphone at this address. Browsers record only where the address starts with https, or on the computer ${BRAND.name} runs on.`
    : 'This browser cannot record. Use another one.';

/** What went wrong with the microphone, and what helps. */
export function microphoneWords(error: unknown): string {
  switch ((error as Error | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return `The browser did not let ${BRAND.name} use the microphone. Press it again and allow it. If the browser does not ask, allow it in the browser's settings for this page.`;
    case 'NotFoundError':
      return 'The browser finds no microphone. Connect one and press again.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone is in use. Close what uses it, such as a call, and press again.';
    default:
      return 'The recording did not start. Press the microphone again.';
  }
}

/** A recording whose words are not there yet. It goes on when the person leaves the place they spoke in. */
export interface Writing {
  /** Dusk does not answer, so the recording waits here. */
  waits: boolean;
  /** Throws it away. */
  discard: () => void;
}

const writings = new Map<string, Writing>();
/** One for each recording whose words have not arrived where they were spoken. */
const spoken = new Set<{ place: string }>();
/** The recordings that run right now, each with the place that somebody speaks at. */
const running = new Set<{ place: string }>();
const readers = new Set<() => void>();
const tell = () => { for (const reader of readers) reader(); };
// They are nowhere else, and a page that loads itself anew would lose them.
registerUnsentWorkGuard(() => writings.size > 0);

function put(place: string, writing: Writing | null): void {
  if (writing) writings.set(place, writing);
  else writings.delete(place);
  tell();
}

/** Says that somebody speaks at a place. What it returns says that the recording has stopped. */
export function speaksAt(place: string): () => void {
  const one = { place };
  running.add(one);
  tell();
  return () => {
    if (running.delete(one)) tell();
  };
}

export const subscribeDictation = (reader: () => void): (() => void) => {
  readers.add(reader);
  return () => { readers.delete(reader); };
};

/** What is being written down for a place, such as a card. */
export function useWriting(place: string): Writing | null {
  const read = () => writings.get(place) ?? null;
  return useSyncExternalStore(subscribeDictation, read, read);
}

/** Says that somebody speaks in a place. The function it returns says that the words are there, or that there are none. */
export function noteSpeaking(place: string): () => void {
  const one = { place };
  spoken.add(one);
  tell();
  return () => { if (spoken.delete(one)) tell(); };
}

/** Whether words for a place are still to come. For a card that is any row of it, see `placeKey`. */
export const awaitsWords = (place: string): boolean => [...spoken].some((one) => one.place === place || one.place.startsWith(`${place}~`));
export function useAwaitsWords(place: string): boolean {
  const read = () => awaitsWords(place);
  return useSyncExternalStore(subscribeDictation, read, read);
}

/** Whether words that somebody speaks at a place are still to come: they are being recorded or written down. */
export function useWordsToCome(place: string): boolean {
  const read = () => writings.has(place) || [...running].some((one) => one.place === place);
  return useSyncExternalStore(subscribeDictation, read, read);
}

/**
 * Has a recording written down for the place it was spoken in, and gives null when it was thrown away. While Dusk
 * does not answer it waits here, and it goes out again when Dusk is back. Twice the same recording gives the same
 * words and does nothing else, so that is safe also when only the answer got lost.
 */
export async function writeDown(recording: Blob, place: string): Promise<string | null> {
  const stopped = new AbortController();
  const isHere = () => writings.get(place)?.discard === discard;
  const discard = () => {
    stopped.abort();
    if (isHere()) put(place, null);
  };
  const say = (waits: boolean) => { if (isHere() && writings.get(place)?.waits !== waits) put(place, { waits, discard }); };
  // Whoever waits for the words hears of it at once, and not after the pause between two tries.
  const thrownAway = new Promise<null>((done) => stopped.signal.addEventListener('abort', () => done(null)));
  put(place, { waits: false, discard });
  try {
    // Discard resolves the race at once; swallow the abort rejection that follows from the in-flight request.
    const written = sendUntilWritten(recording, stopped.signal, say).catch((error) => {
      if (stopped.signal.aborted) return null;
      throw error;
    });
    return await Promise.race([thrownAway, written]);
  } finally {
    if (isHere()) put(place, null);
  }
}

/** Dusk writes down one recording at a time. This long after it was busy the next one goes out again. */
export const BUSY_MS = 3_000;
/** How much longer a request may go on after Dusk was away, for each one that was given up before it. */
const PATIENCE_MS = 30_000;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Nothing was said about the recording: no answer, one that broke off, the one Dusk gives while it closes, or a
 * refusal only because Dusk cannot tell now whose device this is.
 */
const unheard = (error: unknown): boolean =>
  error instanceof NoAnswerError ||
  (error instanceof ApiError &&
    (error.status === 200 || (error.status === 503 && error.message === 'Service Unavailable') || Boolean(error.refusal?.askAgainMs)));

async function sendUntilWritten(recording: Blob, stopped: AbortSignal, onWait: (waits: boolean) => void): Promise<string> {
  let givenUp = 0;
  for (;;) {
    stopped.throwIfAborted();
    const request = new AbortController();
    const end = () => request.abort();
    const before = timesLost();
    let patience: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const isAway = awayNow() !== null;
      onWait(isAway);
      clearTimeout(patience);
      // What was on its way when the connection was lost can be dead, even if the browser has not noticed. But a long
      // recording can fill a slow network so that Dusk only seems away, so the next one gets more time.
      if (!isAway && timesLost() > before) patience = setTimeout(end, givenUp * PATIENCE_MS);
    };
    look();
    const leave = [subscribeAway(look), subscribeBack(look)];
    stopped.addEventListener('abort', end);
    let busy = false;
    let lost = false;
    try {
      const { text } = await api.transcribeAudio(recording, request.signal);
      return text.trim();
    } catch (error) {
      busy = error instanceof ApiError && error.status === 429;
      lost = unheard(error);
      if (stopped.aborted || !(busy || lost || request.signal.aborted)) throw error;
      if (request.signal.aborted) givenUp += 1;
    } finally {
      clearTimeout(patience);
      for (const off of leave) off();
      stopped.removeEventListener('abort', end);
    }
    if (busy) await pause(BUSY_MS);
    else {
      onWait(true);
      const asked = Date.now();
      await untilDuskAnswers(stopped);
      // Dusk answers and the recording got lost all the same, so it does not go out again at once.
      if (lost && Date.now() - asked < ASK_EVERY_MS) await pause(ASK_EVERY_MS);
      // The page must not find Dusk back only later, and take the next request for one from before.
      if (!stopped.aborted) foundDusk();
    }
  }
}
