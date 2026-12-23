/** How long a read whose time is up has to hand over what it found before that. */
const HAND_OVER_MS = 500;

/** A read that is given up after a time, and the moment it has really stopped. */
export interface TimedRead<T> {
  /**
   * What the read found. Once its time is up it is stopped, and has a moment to give what it has so
   * far. Without that it fails. It also fails as soon as the caller stops it.
   */
  answer: Promise<T>;
  /** Settles when the read itself has ended, which can be well after `answer` did. */
  ended: Promise<void>;
}

/**
 * Runs `read` for at most `limitMs`. A read that ignores its signal, such as a program that does not
 * stop when asked, still gives the caller its answer in time. `ended` says when a next one can start
 * without the two running side by side.
 */
export function timedRead<T>(limitMs: number, read: (signal: AbortSignal) => Promise<T>, outer?: AbortSignal): TimedRead<T> {
  const controller = new AbortController();
  let giveUp!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => { giveUp = reject; });
  let timer = setTimeout(() => {
    const reason = new DOMException('The read took too long', 'TimeoutError');
    timer = setTimeout(() => giveUp(reason), HAND_OVER_MS);
    controller.abort(reason);
  }, limitMs);
  const onOuter = () => {
    giveUp(outer!.reason);
    controller.abort(outer!.reason);
  };
  if (outer?.aborted) onOuter();
  else outer?.addEventListener('abort', onOuter, { once: true });
  const running = (async () => {
    controller.signal.throwIfAborted();
    return read(controller.signal);
  })();
  return {
    ended: running.then(() => undefined, () => undefined),
    answer: Promise.race([stopped, running]).finally(() => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuter);
      controller.abort();
    }),
  };
}
