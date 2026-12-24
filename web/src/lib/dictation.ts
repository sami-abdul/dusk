import { BRAND } from '@dusk/shared/brand';
import { api, ApiError } from './api';
import { awayNow, subscribeAway, untilDuskAnswers } from './away';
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

/**
 * Has a recording written down. While Dusk does not answer it stays here, `onWait` says so, and it
 * goes out again when Dusk is back. Twice the same recording gives the same words and does nothing
 * else, so that is safe also when only the answer got lost.
 */
export async function writeDown(recording: Blob, stopped: AbortSignal, onWait: (waits: boolean) => void): Promise<string> {
  for (;;) {
    stopped.throwIfAborted();
    const request = new AbortController();
    const end = () => request.abort();
    let gone = false;
    const look = () => {
      if (awayNow() !== null) {
        gone = true;
        onWait(true);
      } else if (gone) {
        // Dusk is back. What was on its way before is dead, even if the browser has not noticed.
        end();
      }
    };
    look();
    const leave = subscribeAway(look);
    stopped.addEventListener('abort', end);
    let busy = false;
    try {
      const { text } = await api.transcribeAudio(recording, request.signal);
      return text.trim();
    } catch (error) {
      busy = error instanceof ApiError && error.status === 429;
      if (stopped.aborted || !(busy || request.signal.aborted || error instanceof NoAnswerError)) throw error;
    } finally {
      leave();
      stopped.removeEventListener('abort', end);
    }
    if (busy) await new Promise((done) => setTimeout(done, BUSY_MS));
    else {
      onWait(true);
      await untilDuskAnswers(stopped);
    }
    onWait(false);
  }
}
