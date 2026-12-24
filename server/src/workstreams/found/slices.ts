import { setImmediate } from 'node:timers/promises';

/*
 * A person can have thousands of threads, and reading all their titles takes long enough to hold up every
 * other answer of the server. So that work stops now and then with a bare `yield`, and goes on when the
 * server had its turn.
 */

/** Work that can be stopped after each step. */
export type Slices<T> = Generator<void, T, void>;

/** How long one turn of it may take. */
const TURN_MS = 12;

/** Does the work in short turns. */
export async function inTurns<T>(work: Slices<T>, turnMs = TURN_MS): Promise<T> {
  for (;;) {
    const until = performance.now() + turnMs;
    let step = work.next();
    while (!step.done && performance.now() < until) step = work.next();
    if (step.done) return step.value;
    await setImmediate();
  }
}

/** Does all of it at once, for a short list. */
export function atOnce<T>(work: Slices<T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** Goes over a list and stops after every few of it. */
export function* each<T>(all: Iterable<T>, take: (one: T) => void, atATime = 50): Slices<void> {
  let count = 0;
  for (const one of all) {
    take(one);
    if (++count % atATime === 0) yield;
  }
}
