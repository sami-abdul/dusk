/** A read that is given up after a time, and the moment it has really stopped. */
export interface TimedRead<T> {
  /** What the read found. It fails once the time is up, or as soon as the caller stops it. */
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
  let stop!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => {
    stop = (reason) => {
      reject(reason);
      controller.abort(reason);
    };
  });
  const timer = setTimeout(() => stop(new DOMException('The read took too long', 'TimeoutError')), limitMs);
  const onOuter = () => stop(outer!.reason);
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
