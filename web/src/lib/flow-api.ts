import type { FlowAnswerFate, FlowAnswerRequest, FlowReading } from '@dusk/shared';
import { apiFetch } from './api';

/** A press goes out also when its page closes in the same moment. The browser refuses that for more than 64 KB. */
const KEPT_ALIVE = 60_000;
function post<T>(url: string, request: object, withinMs: number): Promise<T> {
  const body = JSON.stringify(request);
  return apiFetch<T>(url, { method: 'POST', body, keepalive: new Blob([body]).size < KEPT_ALIVE, signal: AbortSignal.timeout(withinMs) });
}

export const flowApi = {
  read: (signal?: AbortSignal) => apiFetch<FlowReading>('/api/flow', signal ? { signal } : undefined),
  answer: (request: FlowAnswerRequest, withinMs: number) => post<{ taken: true }>('/api/flow/answers', request, withinMs),
  undo: (id: string, withinMs: number) => post<{ fate: FlowAnswerFate }>('/api/flow/answers/undo', { id }, withinMs),
};
