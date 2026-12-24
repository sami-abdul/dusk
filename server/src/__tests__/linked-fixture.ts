import { afterEach, expect, vi } from 'vitest';
import { createApp } from '../index.js';
import type { LinkedHttpRequest, LinkedHttpResponse } from '../linked-accounts/index.js';

/** Dusk with a Slack, a Missive and an Outlook account that a test connects. Nothing of it reaches a network. */

export const missing = '/nonexistent/dusk-messaging-test';
export const at = '2026-11-01T12:30:00Z';
export const text = 'Could you confirm the date for the review?';
export const address = 'sender@example.test';
export const subject = 'Review date';
export const ids = ['slack', 'missive', 'outlook-zoho'] as const;
export const reply = '  Thursday <3 & Friday.\nPlease confirm.  ';
/** What the three services answer to a read: one message each that waits for a reply. */
export function fakeRead(url: string): LinkedHttpResponse {
  if (url.includes('conversations.replies')) return { status: 200, body: { ok: true, messages: [] } };
  if (url.includes('users.info')) return { status: 200, body: { ok: true, user: { profile: { display_name: 'Teammate' } } } };
  if (url.endsWith('auth.test')) return { status: 200, body: { ok: true, user_id: 'U1' } };
  if (url.includes('conversations.list')) return { status: 200, body: { ok: true, channels: [
    { id: 'D1', is_im: true }, { id: 'C2', name: 'team', is_member: true }, { id: 'C3', is_member: false },
  ] } };
  if (url.includes('conversations.history')) return { status: 200, body: { ok: true, messages: [
    { user: 'U2', text: url.includes('D1') ? text : 'Nothing for you here', ts: '1793536200.000001' },
  ] } };
  if (url.includes('conversations?inbox')) return { status: 200, body: { conversations: [{ id: 'thread' }] } };
  if (url.includes('thread/messages')) return { status: 200, body: { messages: [
    { id: 'email', type: 'email', from_field: { address }, subject, to_fields: [{ address: 'team@example.test' }],
      reply_to_fields: [{ address: 'reply@example.test' }], preview: text, delivered_at: Date.parse(at) / 1000 },
  ] } };
  if (url.includes('mailFolders/inbox/messages')) return { status: 200, body: { value: [
    { id: 'msg/1=', conversationId: 'mail', from: { emailAddress: { address } }, isDraft: false, isRead: false,
      subject, receivedDateTime: at, bodyPreview: text },
  ] } };
  throw new Error('Unexpected read');
}

/** The app of the test that runs. */
export let instance: Awaited<ReturnType<typeof createApp>>;
afterEach(async () => { await instance?.app.close(); vi.unstubAllGlobals(); });

export async function fixture({ refreshable = false, undoMs }: { refreshable?: boolean; undoMs?: number } = {}) {
  const postForm = vi.fn(async () => ({ status: 200, body: JSON.stringify({
    access_token: 'fake-credential', expires_in: 3600, refresh_token: refreshable ? 'fake-refresh' : undefined,
  }) }));
  let clock = Date.now();
  const posts: LinkedHttpRequest[] = [];
  const read = vi.fn<(url: string) => LinkedHttpResponse | Promise<LinkedHttpResponse>>(fakeRead);
  const post = vi.fn(async (url: string): Promise<LinkedHttpResponse> => url.endsWith('createReply')
    ? { status: 201, body: { isDraft: true } }
    : url.endsWith('drafts') ? { status: 201, body: null } : { status: 200, body: { ok: true } });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network request'); }));
  instance = await createApp({
    dbPath: ':memory:', disableTimer: true, onboardingAutoStart: false,
    configOverride: {
      operatorNames: ['Avery'], port: 18939, t3DataDir: missing, t3CliBin: missing, t3HistoryBin: missing, t3WatchEntry: missing,
      vaultDir: missing, wattsonDir: missing, linearEnvFile: missing, planeEnvFile: missing,
    },
    connectors: {
      now: () => clock,
      probeTransport: { probe: async () => ({ status: 200, ok: true, body: JSON.stringify({ ok: true, users: [] }) }) },
      setup: { ghSignIn: async () => ({ installed: false, login: null }), readAgentFiles: () => [] },
      env: Object.fromEntries(ids.map(id => ['DUSK_OAUTH_' + id.toUpperCase().replace('-', '_') + '_CLIENT_ID', 'fake'])),
      oauthTransport: { postForm },
    },
    linkedAccounts: { undoMs, http: async req => {
      if (req.method === 'GET' || req.url.endsWith('auth.test')) return read(req.url);
      posts.push(req);
      return post(req.url);
    } },
  });
  const { app, store, sync } = instance;
  const submit = (id: string, path: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/connectors/${id}/${path}`, payload });
  const connect = async (id: string) => {
    const started = await submit(id, 'oauth/start', {});
    expect(started.statusCode).toBe(200);
    const result = await app.inject({ method: 'GET',
      url: `/api/connectors/${id}/oauth/callback?code=test&state=${started.json().state}&format=json` });
    expect(result.statusCode).toBe(200);
  };
  const review = async (id: string) => {
    const item = store.listComms().find(c => c.linkedReply?.connectorId === id && c.state === 'needs_reply')!;
    const { recipient, subject } = item.linkedReply!;
    const payload = { commsId: item.id, recipient, subject, body: reply };
    const issued = await submit(id, 'send/confirm-token', payload);
    expect(issued.statusCode).toBe(200);
    return { ...payload, confirmationToken: issued.json().confirmationToken, humanConfirmed: true, initiator: 'human' };
  };
  return { store, sync, submit, connect, review, posts, read, post, postForm, expire: () => { clock += 3_601_000; } };
}
