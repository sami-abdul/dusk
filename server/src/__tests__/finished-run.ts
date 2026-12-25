import { ending, type Ending } from '../t3-host/types.js';

/*
 * A thread in which the person ordered something and the agent did it, as T3 says it when it is asked how the thread came
 * to its newest message. The run began at minute 0 and ended at minute 10. For the tests of what is finished.
 */

const START = Date.parse('2026-12-24T09:00:00.000Z');
export const minute = (minutes: number): string => new Date(START + minutes * 60_000).toISOString();

export const closing = (state: string, needs = 'none', next = 'none'): string => `${state}\nNeeds operator: ${needs}\nDefault: ${next}`;
export const REPORT = `The start page loads twice as fast now.\n\n${closing('DONE')}`;

/** A message that the person wrote in this minute, or an agent finished in it. */
export const wrote = (id: string, role: 'user' | 'assistant', text: string, at: number, more: object = {}) =>
  ({ id, role, text, createdBy: role === 'user' ? 'user' : 'agent', createdAt: minute(at), updatedAt: minute(at), runId: 'run-1', ...more });
export const ORDER = wrote('order', 'user', 'Make the start page faster.', 0);
export const RUN = { id: 'run-1', status: 'completed', startedAt: minute(0), completedAt: minute(10), userMessageId: 'order' };
export const FILES = { runId: 'run-1', status: 'ready', files: [{ path: 'start.tsx' }] };

export const finishedRun = (more: { messages?: object[]; runs?: object[]; checkpoints?: object[]; pullRequests?: object[] } = {}): Ending => ending.parse({
  thread: { pullRequests: more.pullRequests ?? [] },
  messages: more.messages ?? [ORDER, wrote('report', 'assistant', REPORT, 10)],
  runs: more.runs ?? [RUN],
  checkpoints: more.checkpoints ?? [FILES],
});
