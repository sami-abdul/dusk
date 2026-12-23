import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, apiFetch } from '@/lib/api';

const http = vi.fn<typeof fetch>();
beforeEach(() => {
  http.mockImplementation(async () => Response.json({ ok: true, snapshot: {} }));
  vi.stubGlobal('fetch', http);
});
afterEach(() => {
  http.mockReset();
  vi.unstubAllGlobals();
});
const sent = () => {
  const [, init] = http.mock.calls[0];
  return { method: init?.method ?? 'GET', type: new Headers(init?.headers).get('content-type'), body: init?.body };
};

// The server refuses a request that says it carries JSON and brings no body, so no rule could be deleted.
it('a rule is deleted with a request that has no body and says nothing about one', async () => {
  await api.deleteRule('rule-1').catch(() => undefined);
  expect(http.mock.calls[0][0]).toBe('/api/rules/rule-1');
  expect(sent()).toEqual({ method: 'DELETE', type: null, body: undefined });
});

it('JSON is still named as JSON, and a file upload names its own type', async () => {
  await apiFetch('/api/rules/rule-1', { method: 'PATCH', body: '{"active":false}' });
  expect(sent().type).toBe('application/json');
  http.mockClear();
  await apiFetch('/api/uploads', { method: 'POST', body: new FormData() });
  expect(sent().type).toBeNull();
});
