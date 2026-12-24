import { BRAND } from '@dusk/shared/brand';
import { api, ApiError } from './api';
import { ASK_EVERY_MS, awayNow, foundDusk, subscribeAway, untilDuskAnswers } from './away';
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

/** Dusk writes down one recording at a time. This long after it was busy the next one goes out again. */
export const BUSY_MS = 3_000;
/** How much longer a request may go on after Dusk was away, for each one that was given up before it. */
const PATIENCE_MS = 30_000;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Nothing was said about the recording: no answer, one that broke off, or the one Dusk gives while it closes. */
const unheard = (error: unknown): boolean =>
  error instanceof NoAnswerError ||
  (error instanceof ApiError && (error.status === 200 || (error.status === 503 && error.message === 'Service Unavailable')));

/**
 * Has a recording written down. While Dusk does not answer it stays here, `onWait` says so, and it
 * goes out again when Dusk is back. Twice the same recording gives the same words and does nothing
 * else, so that is safe also when only the answer got lost.
 */
export async function writeDown(recording: Blob, stopped: AbortSignal, onWait: (waits: boolean) => void): Promise<string> {
  // A page that loads itself anew would lose the recording.
  const letGo = registerUnsentWorkGuard(() => !stopped.aborted);
  try {
    return await sendUntilWritten(recording, stopped, onWait);
  } finally {
    letGo();
  }
}

async function sendUntilWritten(recording: Blob, stopped: AbortSignal, onWait: (waits: boolean) => void): Promise<string> {
  let givenUp = 0;
  for (;;) {
    stopped.throwIfAborted();
    const request = new AbortController();
    const end = () => request.abort();
    let gone = false;
    let patience: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      if (awayNow() !== null) {
        clearTimeout(patience);
        gone = true;
        onWait(true);
      } else if (gone) {
        // Dusk is back. What was on its way before is dead, even if the browser has not noticed. But a long
        // recording can fill a slow network so that Dusk only seems away, so the next one gets more time.
        gone = false;
        onWait(false);
        patience = setTimeout(end, givenUp * PATIENCE_MS);
      }
    };
    look();
    const leave = subscribeAway(look);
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
      leave();
      stopped.removeEventListener('abort', end);
    }
    if (busy) await pause(BUSY_MS);
    else {
      onWait(true);
      const since = Date.now();
      await untilDuskAnswers(stopped);
      // Dusk answers and the recording got lost all the same, so it does not go out again at once.
      if (lost && Date.now() - since < ASK_EVERY_MS) await pause(ASK_EVERY_MS);
      // The page must not find Dusk back only later, and take the next request for one from before.
      if (!stopped.aborted) foundDusk();
    }
    onWait(false);
  }
}
