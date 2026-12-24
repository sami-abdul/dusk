import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The rule in front of the API, asked again right before a request acts: before something is sent or
 * stored for the browser behind it, or a code is handed to it. The answer to a request carries the
 * question along, through everything it waits for.
 */
const asker = new AsyncLocalStorage<() => boolean>();

export const SIGNED_OUT = 'This browser was signed out. Nothing was sent.';
export const SIGNED_OUT_UNSAVED = 'This browser was signed out. Nothing was saved.';

/** Runs the answer to a request. `stillIn` says whether the browser that sent it would still be let in. */
export const answerFor = (stillIn: () => boolean, answer: () => void): void => asker.run(stillIn, answer);

/** Whether the browser this is done for would still be let in. What Dusk does by itself is done for none, and goes on. */
export const askerStillIn = (): boolean => asker.getStore()?.() ?? true;
