import { afterEach, describe, expect, it, vi } from 'vitest';
import { findCommsPerson } from '@dusk/shared/comms-people';
import { createApp } from '../index.js';
import type { LinkedHttpRequest, LinkedHttpResponse } from '../linked-accounts/index.js';

const missing = '/nonexistent/dusk-messaging-test';
const at = '2026-11-01T12:30:00Z';
const text = 'Could you confirm the date for the review?';
const address = 'sender@example.test';
const subject = 'Review date';
const ids = ['slack', 'missive', 'outlook-zoho'] as const;
const reply = '  Thursday <3 & Friday.\nPlease confirm.  ';
function fakeRead(url: string): LinkedHttpResponse {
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

let instance: Awaited<ReturnType<typeof createApp>>;
afterEach(async () => { await instance?.app.close(); vi.unstubAllGlobals(); });

async function fixture(refreshable = false) {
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
    linkedAccounts: { http: async req => {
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

describe('linked mail and chat', () => {
  it('collects one card and Comms row per inbound event, sends confirmed replies and only drafts in Outlook', async () => {
    const { store, sync, submit, connect, review, posts, read } = await fixture();
    await sync.syncNow(false);
    expect(read).not.toHaveBeenCalled();
    for (const id of ids) await connect(id);
    await sync.syncNow(false);
    const snapshot = await sync.syncNow(false);
    expect(snapshot.comms.map(c => c.channel).sort()).toEqual(['Missive', 'Outlook', 'Slack']);
    expect(snapshot.cards.filter(c => c.kind === 'linked_item').map(c => c.metadata.commsId).sort())
      .toEqual(snapshot.comms.map(c => c.id).sort());
    expect(JSON.stringify(snapshot)).not.toContain('fake-credential');
    for (const id of ids) {
      const payload = await review(id);
      const count = posts.length;
      for (const change of [{ automated: true }, { humanConfirmed: false }, { body: reply.trim() }]) {
        expect((await submit(id, 'send', { ...payload, ...change })).statusCode).toBe(403);
      }
      const swapped = { ...await review(id), commsId: 'another' };
      expect((await submit(id, 'send', swapped)).statusCode).toBe(403);
      expect(posts).toHaveLength(count);
      const exact = await review(id);
      const res = await submit(id, 'send', exact);
      expect(res.json()).toMatchObject({ sent: id !== 'outlook-zoho', draftSaved: id === 'outlook-zoho' });
      expect((await submit(id, 'send', exact)).statusCode).toBe(403);
      expect(posts).toHaveLength(count + 1);
    }
    expect(posts.map(p => p.url)).toEqual([
      'https://slack.com/api/chat.postMessage', 'https://public.missiveapp.com/v1/drafts',
      'https://graph.microsoft.com/v1.0/me/messages/msg%2F1%3D/createReply',
    ]);
    expect(JSON.parse(posts[0].body!)).toMatchObject({ channel: 'D1', thread_ts: '1793536200.000001',
      text: '  Thursday &lt;3 &amp; Friday.\nPlease confirm.  ', mrkdwn: false });
    expect(JSON.parse(posts[1].body!).drafts).toMatchObject({ conversation: 'thread', send: true, subject: 'Re: Review date',
      from_field: { address: 'team@example.test' }, to_fields: [{ address: 'reply@example.test' }],
      body: expect.stringContaining('  Thursday &lt;3 &amp; Friday.<br>Please confirm.  ') });
    expect(JSON.parse(posts[2].body!).message.body.content).toBe(reply);
    // A new sign-in invalidates old confirmation tokens, but does not recreate the same event.
    for (const id of ids) await connect(id);
    await sync.syncNow(false);
    expect(store.listComms()).toHaveLength(3);
    const open = store.listComms().filter(c => c.state === 'needs_reply');
    expect(open.map(c => c.channel)).toEqual(['Outlook']);
    expect(open[0].linkedReply?.draftSaved).toBe(true);
    // What was sent is the last word with them now. A saved draft is not.
    for (const { channel, linkedReply, id } of store.listComms()) {
      const { person, conversation } = findCommsPerson(sync.buildSnapshot().people!, id)!;
      expect([linkedReply?.answer?.text, conversation?.next, conversation?.archived], channel)
        .toEqual(channel === 'Outlook' ? [undefined, 'you', undefined] : [reply, 'them', undefined]);
      expect(person.lastLine).toEqual({ fromYou: true, text: 'Thursday <3 & Friday. Please confirm.', sender: null, unsent: false });
    }
    expect(store.listCards('open').filter(c => c.kind === 'linked_item').map(c => c.metadata.commsId)).toEqual([open[0].id]);
    expect((await submit('outlook-zoho', 'send', await review('outlook-zoho'))).statusCode).toBe(409);
    expect(posts).toHaveLength(3);
    // Whoever was answered can still be put away, and stays away
    const answered = store.listComms().find(c => c.channel === 'Slack')!;
    const away = await instance.app.inject({ method: 'POST', url: `/api/comms/${encodeURIComponent(answered.id)}/confirm`, payload: { action: 'archive' } });
    expect(away.statusCode).toBe(200);
    await sync.syncNow(false);
    expect(findCommsPerson(sync.buildSnapshot().people!, answered.id)?.conversation).toMatchObject({ next: 'them', archived: true });
  });

  it('keeps the start and the end of a very long message, and says that some of it is missing', async () => {
    const { store, sync, connect, read } = await fixture();
    const words = `Hello.\n${'The report goes on. '.repeat(200_000)}\n${text}`;
    read.mockImplementation((url) => (url.includes('conversations.history') && url.includes('D1')
      ? { status: 200, body: { ok: true, messages: [{ user: 'U2', text: words, ts: '1793536200.000001' }] } } : fakeRead(url)));
    for (const id of ['slack', 'missive']) await connect(id);
    await sync.syncNow(false);
    const [long, short] = ['Slack', 'Missive'].map((channel) => store.listComms().find((item) => item.channel === channel)!);
    expect(long.fullText!.length).toBeLessThan(24_000);
    expect(long.fullText).toMatch(/^Hello\.\n[^]*Could you confirm the date for the review\?$/);
    expect(long.messages).toEqual([expect.objectContaining({ text: long.fullText, truncated: true })]);
    expect(short.messages).toEqual([expect.objectContaining({ text })]);
    expect(short.messages![0]).not.toHaveProperty('truncated');
  });

  it('follows Slack cursors and looks up the sender of a DM on a later page', async () => {
    const { store, sync, connect, read } = await fixture();
    await connect('slack');
    read.mockImplementation(url => url.includes('conversations.list') && !url.includes('cursor=page%2B2')
      ? { status: 200, body: { ok: true, channels: [], response_metadata: { next_cursor: 'page+2' } } } : fakeRead(url));
    await sync.syncNow(false);
    expect(store.listComms()).toHaveLength(0);
    await sync.syncNow(false);
    expect(store.listComms()[0].contact).toBe('Teammate');
    expect(store.listCards('open').find(c => c.kind === 'linked_item')?.sender).toBe('Teammate');
    await sync.syncNow(false);
    expect(store.listComms()[0].state).toBe('needs_reply');
  });

  it('uses the operator name to classify an acknowledgment and keeps reading after a forbidden send', async () => {
    const { store, sync, connect, read, post, submit, review } = await fixture();
    await connect('missive');
    await sync.syncNow(false);
    post.mockResolvedValueOnce({ status: 403, body: null });
    expect((await submit('missive', 'send', await review('missive'))).statusCode).toBe(403);
    read.mockImplementation(url => {
      const response = fakeRead(url);
      if (url.includes('thread/messages')) (response.body as { messages: { preview: string }[] }).messages[0].preview = 'Thanks Avery!';
      return response;
    });
    await sync.syncNow(false);
    expect(store.listComms()[0].state).toBe('waiting');
    expect(store.listCards('open').some(c => c.metadata.checkId === 'linked:missive')).toBe(false);
  });

  it('keeps new Outlook mail despite malformed senders and failed older-item lookups, and accepts lowercase grants', async () => {
    const { store, sync, connect, read, postForm, submit, review } = await fixture();
    postForm.mockResolvedValueOnce({ status: 200, body: JSON.stringify({ access_token: 'fake', scope: 'mail.readwrite mail.read' }) });
    await connect('outlook-zoho');
    await sync.syncNow(false);
    const [item] = (fakeRead('mailFolders/inbox/messages').body as { value: Record<string, unknown>[] }).value;
    read.mockReturnValueOnce({ status: 200, body: { value: [
      { ...item, id: 'bad', from: { emailAddress: { address: '/O=EXCHANGE' } } },
      { ...item, id: 'next', conversationId: 'next-conversation' },
    ] } }).mockReturnValueOnce({ status: 500, body: null });
    await sync.syncNow(false);
    expect(store.listComms().map(c => c.sourceMessageId).sort()).toEqual(['msg/1=', 'next']);
    expect((await submit('outlook-zoho', 'send', await review('outlook-zoho'))).json()).toMatchObject({ draftSaved: true });
  });

  it('recovers automatically after an offline refresh and reports a broken feed without dropping its health', async () => {
    const { store, sync, connect, expire, postForm } = await fixture(true);
    await connect('outlook-zoho');
    expire();
    postForm.mockRejectedValueOnce(new Error('offline'));
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(postForm).toHaveBeenCalledTimes(3);
    expect(store.listComms()[0].channel).toBe('Outlook');
    const { collect } = sync.linkedAccounts!;
    const broken = vi.spyOn(sync.linkedAccounts!, 'collect').mockImplementation(async (config, opts) => {
      if (opts?.only === 'outlook-zoho') throw new Error('store unavailable');
      return collect(config, opts);
    });
    const outlook = () => store.listHealthChecks().find(h => h.id === 'linked:outlook-zoho')?.state;
    await sync.syncNow(false);
    expect(outlook()).toBe('degraded');
    broken.mockRestore();
    await sync.syncNow(false);
    expect(outlook()).toBe('ok');
  });

  it('keeps a failed read, raises one sign-in alert per rejected account and refuses stale replies', async () => {
    const { store, sync, submit, connect, review, posts, read } = await fixture();
    for (const id of ids) await connect(id);
    await sync.syncNow(false);
    const before = await review('slack');
    read.mockReturnValue({ status: 503, body: null });
    await sync.syncNow(false);
    expect(store.listComms().filter(c => c.state === 'needs_reply')).toHaveLength(3);
    read.mockImplementation(url => url.includes('slack.com')
      ? { status: 200, body: { ok: false, error: 'token_revoked' } } : { status: 401, body: null });
    await sync.syncNow(false);
    await sync.syncNow(false);
    for (const id of ids) expect(store.listCards('open').filter(c => c.metadata.checkId === 'linked:' + id)).toHaveLength(1);
    expect((await submit('slack', 'send', before)).statusCode).toBe(409);
    await connect('slack');
    const stale = await review('slack');
    expect((await submit('slack', 'send', stale)).statusCode).toBe(409);
    expect(posts).toHaveLength(0);
    read.mockImplementation(fakeRead);
    await sync.syncNow(false);
    expect(store.listCards('open').filter(c => c.metadata.checkId === 'linked:slack')).toHaveLength(0);
    expect(store.listComms().filter(c => c.channel === 'Slack' && c.state === 'needs_reply')).toHaveLength(1);
  });

  it.each([false, true])('allows only one confirmed Slack post to the original thread, broadcast %s', async broadcast => {
    const { sync, submit, connect, review, read, post, posts } = await fixture();
    await connect('slack');
    read.mockImplementation(url => url.includes('conversations.history')
      ? { status: 200, body: { ok: true, messages: url.includes('channel=C2')
        ? [{ user: 'U3', text: '<@U1> ' + text, ts: '1793536203.000001',
          ...(broadcast ? { subtype: 'thread_broadcast', thread_ts: '1793536200.000001' } : {}) }] : [] } } : fakeRead(url));
    await sync.syncNow(false);
    const first = await review('slack');
    const second = await review('slack');
    const pending = Promise.withResolvers<LinkedHttpResponse>();
    const started = Promise.withResolvers<void>();
    post.mockImplementationOnce(() => { started.resolve(); return pending.promise; });
    const sending = submit('slack', 'send', first).then(res => res.statusCode);
    await started.promise;
    expect((await submit('slack', 'send', second)).statusCode).toBe(409);
    pending.resolve({ status: 200, body: { ok: true } });
    expect(await sending).toBe(200);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body!)).toMatchObject({ channel: 'C2', thread_ts: broadcast ? '1793536200.000001' : '1793536203.000001' });
  });

  it('uses keys from setup for confirmed Slack and Missive replies only', async () => {
    const { submit, sync, review, posts } = await fixture();
    for (const id of ['slack', 'missive']) {
      const result = await submit(id, 'connect', { method: 'api_key', values: { apiKey: 'fake-credential' } });
      expect(result.statusCode).toBe(200);
      expect((await submit(id, 'send/confirm-token', { recipient: 'other', body: reply })).statusCode).toBe(409);
    }
    await sync.syncNow(false);
    for (const id of ['slack', 'missive']) {
      const exact = await review(id);
      expect((await submit(id, 'send', exact)).json()).toMatchObject({ sent: true });
    }
    expect(posts).toHaveLength(2);
  });

  it('refreshes an expired Outlook grant once, and alerts only when renewal fails', async () => {
    const { store, sync, connect, read, expire, postForm } = await fixture(true);
    await connect('outlook-zoho');
    expire();
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(postForm).toHaveBeenCalledTimes(2);
    expect(postForm).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ grant_type: 'refresh_token' }));
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.listCards('open').some(c => c.metadata.checkId === 'linked:outlook-zoho')).toBe(false);
    expire();
    postForm.mockResolvedValueOnce({ status: 400, body: '{"error":"invalid_grant"}' });
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(postForm).toHaveBeenCalledTimes(3);
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.listCards('open').some(c => c.metadata.checkId === 'linked:outlook-zoho')).toBe(true);
  });

  it('checks the linked Missive user before clearing an older conversation off the first page', async () => {
    const { store, sync, connect, read } = await fixture();
    await connect('missive');
    await sync.syncNow(false);
    const item = store.listComms()[0];
    let archived = false;
    read.mockImplementation(url => {
      if (url.includes('conversations?inbox')) return { status: 200, body: {
        conversations: Array.from({ length: 10 }, (_, i) => ({ id: 'other-' + i, messages_count: 0 })),
      } };
      if (url.endsWith('/users')) return { status: 200, body: { users: [{ id: 'owner', me: true }] } };
      if (url.endsWith('/conversations/thread')) return { status: 200, body: {
        conversations: [{ users: ['teammate', 'owner'].map(id => ({
          id, archived: id === 'teammate' || archived, closed: false, trashed: false, junked: false,
        })) }],
      } };
      throw new Error('Unexpected read');
    });
    await sync.syncNow(false);
    expect(store.getCommsById(item.id)?.state).toBe('needs_reply');
    archived = true;
    await sync.syncNow(false);
    expect(store.getCommsById(item.id)?.state).toBe('waiting');
    expect(store.getCardByFingerprint(item.id)?.status).toBe('done');
  });

  it('closes a reconciled card even when the reader sees only a partial page', async () => {
    const { store, sync, connect, read } = await fixture();
    await connect('outlook-zoho');
    await sync.syncNow(false);
    const item = store.listComms()[0];
    expect(store.resolveCommsEvent(item, 'resolved_by_reconciler')).toBe(true);
    expect(store.getCardByFingerprint(item.id)?.status).toBe('done');
    read.mockReturnValueOnce({ status: 200, body: { value: [], '@odata.nextLink': 'https://example.invalid/page' } });
    await sync.syncNow(false);
    expect(store.getCardByFingerprint(item.id)?.status).toBe('done');
  });

  it('raises one alert for expired access without calling the provider', async () => {
    const { store, sync, connect, read, expire } = await fixture();
    await connect('outlook-zoho');
    expire();
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(read).not.toHaveBeenCalled();
    expect(store.listCards('open').filter(c => c.metadata.checkId === 'linked:outlook-zoho')).toHaveLength(1);
  });

  it('preserves a row outside the current page, clears it when answered and rejects its old token', async () => {
    const { sync, store, submit, connect, read, review, posts } = await fixture();
    await connect('outlook-zoho');
    await sync.syncNow(false);
    const first = await review('outlook-zoho');
    const partial = { status: 200, body: { value: [], '@odata.nextLink': 'https://example.invalid/page' } };
    read.mockReturnValueOnce(partial).mockReturnValueOnce({ status: 200, body: { isRead: false } });
    await sync.syncNow(false);
    expect(read).toHaveBeenLastCalledWith('https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/msg%2F1%3D?$select=isRead');
    expect(store.getCommsById(first.commsId)?.state).toBe('needs_reply');
    expect(store.getCardByFingerprint(first.commsId)?.status).toBe('open');
    read.mockReturnValueOnce(partial).mockReturnValueOnce({ status: 404, body: null });
    await sync.syncNow(false);
    expect(store.getCommsById(first.commsId)?.state).toBe('waiting');
    expect(store.getCardByFingerprint(first.commsId)?.status).toBe('done');
    expect((await submit('outlook-zoho', 'send', first)).statusCode).toBe(409);
    expect(posts).toHaveLength(0);
  });

  it('keeps a message open if Slack refuses the write, including an HTTP 200 rejection', async () => {
    const { sync, store, submit, connect, review, post } = await fixture();
    await connect('slack');
    await sync.syncNow(false);
    const first = await review('slack');
    post.mockResolvedValueOnce({ status: 200, body: { ok: false, error: 'invalid_auth' } });
    expect((await submit('slack', 'send', first)).statusCode).toBe(409);
    await sync.syncNow(false);
    expect(store.getCommsById(first.commsId)?.state).toBe('needs_reply');
    expect(store.listCards('open').filter(c => c.metadata.checkId === 'linked:slack')).toHaveLength(1);
  });

  it('does not retry or expose provider failures, and a newer message invalidates an old confirmation', async () => {
    const { sync, submit, connect, review, read, post, posts } = await fixture();
    await connect('slack');
    await sync.syncNow(false);
    const first = await review('slack');
    read.mockImplementation(url => url.includes('channel=D1')
      ? { status: 200, body: { ok: true, messages: [{ user: 'U2', text, ts: '1793536201.000001' }] } } : fakeRead(url));
    await sync.syncNow(false);
    expect((await submit('slack', 'send', first)).statusCode).toBe(409);
    post.mockRejectedValueOnce(new Error('fake-credential'));
    const result = await submit('slack', 'send', await review('slack'));
    expect(result.statusCode).toBe(502);
    expect(result.body).not.toContain('fake-credential');
    expect(posts).toHaveLength(1);
  });

  it('keeps whoever I answered on the list when the clock of the account is ahead', async () => {
    const { store, sync, submit, connect, review, read } = await fixture();
    const ts = (Date.now() / 1000 + 90).toFixed(6);
    read.mockImplementation(url => url.includes('channel=D1')
      ? { status: 200, body: { ok: true, messages: [{ user: 'U2', text, ts }] } } : fakeRead(url));
    await connect('slack');
    await sync.syncNow(false);
    const sent = await review('slack');
    // The moment of an Archive stays too: an answer that comes after it must not look older
    store.updateCommsState(sent.commsId, 'archived');
    await sync.syncNow(false);
    expect(Date.parse(store.getCommsById(sent.commsId)!.updatedAt)).toBeLessThanOrEqual(Date.now());
    store.updateCommsState(sent.commsId, 'needs_reply');
    expect((await submit('slack', 'send', sent)).json()).toMatchObject({ sent: true });
    await sync.syncNow(false);
    const { conversation } = findCommsPerson(sync.buildSnapshot().people!, sent.commsId)!;
    expect([conversation?.next, conversation?.archived]).toEqual(['them', undefined]);
  });

  it.each([['with its words', reply], ['without its words', '']])('counts a reply that I found in the chat by hand as an answer, %s', async (_case, words) => {
    const { store, sync, submit, connect, review, post } = await fixture();
    await connect('slack');
    await sync.syncNow(false);
    const sent = await review('slack');
    post.mockRejectedValueOnce(new Error('The connection broke'));
    expect((await submit('slack', 'send', sent)).statusCode).toBe(502);
    const arrived = (arrivedReply: { text: string; at: string }) => instance.app.inject({
      method: 'POST', url: `/api/comms/${encodeURIComponent(sent.commsId)}/confirm`, payload: { action: 'archive', arrivedReply },
    });
    const { lastInboundAt } = store.getCommsById(sent.commsId)!;
    // A browser whose clock is behind cannot put the answer before the question
    expect((await arrived({ text: words, at: '2020-01-01T00:00:00.000Z' })).statusCode).toBe(200);
    // Another tab says the same once more
    expect((await arrived({ text: '', at: new Date().toISOString() })).statusCode).toBe(200);
    await sync.syncNow(false);
    const stored = store.getCommsById(sent.commsId)!;
    expect([Date.parse(stored.linkedReply!.answer!.at), stored.linkedReply!.answer!.text]).toEqual([Date.parse(lastInboundAt!), words]);
    const { person, conversation } = findCommsPerson(sync.buildSnapshot().people!, sent.commsId)!;
    expect([conversation?.next, conversation?.archived, person.lastLine?.fromYou]).toEqual(['them', undefined, words !== '']);
  });

  it('keeps independent mentions through unrelated posts and clears only the thread I answered', async () => {
    const { store, sync, connect, read } = await fixture();
    await connect('slack');
    const first = { user: 'U2', text: '<@U1> Could you check the plan?', ts: '1793536200.000001' };
    const second = { user: 'U3', text: '<@U1> Can we ship?', ts: '1793536201.000001' };
    const reply = { user: 'U1', text: 'Yes', ts: '1793536202.000001', thread_ts: second.ts };
    let messages: unknown[] = [first];
    let olderReply = { ...reply, thread_ts: first.ts, user: 'U3' };
    read.mockImplementation(url => {
      if (url.includes('conversations.replies')) return { status: 200, body: { ok: true,
        messages: url.includes(first.ts) ? [first, olderReply] : [second, reply] } };
      if (url.includes('conversations.history')) return { status: 200, body: { ok: true,
        messages: url.includes('channel=C2') ? messages : [], has_more: true } };
      return fakeRead(url);
    });
    const open = () => store.listComms().filter(c => c.state === 'needs_reply').map(c => c.sourceMessageId).sort();
    await sync.syncNow(false);
    expect(open()).toEqual([first.ts]);
    messages = [second, first];
    await sync.syncNow(false);
    expect(open()).toEqual([first.ts, second.ts]);
    messages = [{ ...reply, thread_ts: undefined }, second, first];
    await sync.syncNow(false);
    expect(open()).toEqual([first.ts, second.ts]);
    messages = [{ ...second, reply_count: 1 }];
    await sync.syncNow(false);
    expect(open()).toEqual([first.ts]);
    expect(store.listCards('open').filter(c => c.kind === 'linked_item').map(c => c.metadata.commsId))
      .toEqual(store.listComms().filter(c => c.state === 'needs_reply').map(c => c.id));
    messages = [];
    await sync.syncNow(false);
    expect(open()).toEqual([first.ts]);
    olderReply = { ...olderReply, user: 'U1' };
    await sync.syncNow(false);
    expect(open()).toEqual([]);
  });

  it('keeps more than 30 asks and only clears earlier DMs to the person who received my reply', async () => {
    const { store, sync, connect, read } = await fixture();
    await connect('slack');
    const channels = ['D1','D2','C3','C4','C5'].map(id => ({ id, is_im: id.startsWith('D'), is_member: true }));
    let answered = false;
    read.mockImplementation(url => {
      if (url.includes('conversations.list')) return {status: 200, body: {ok: true, channels}};
      if (!url.includes('conversations.history')) return fakeRead(url);
      const id = new URL(url).searchParams.get('channel')!;
      const messages = Array.from({ length: 8 }, (_, i) => ({
        user: 'U' + id, ts: '1793536200.00000' + (8-i), text: '<@U1> Can you review this?',
      }));
      if (answered && id === 'D1') messages.splice(2, 0, {user: 'U1', ts: '1793536200.0000065', text: 'Yes'});
      return {status: 200, body: {ok: true, messages}};
    });
    await sync.syncNow(false);
    expect(store.listComms().filter(c => c.state === 'needs_reply')).toHaveLength(40);
    answered = true;
    await sync.syncNow(false);
    const open = store.listComms().filter(c => c.state === 'needs_reply');
    expect(open.filter(c => c.conversationKey === 'D1')).toHaveLength(2);
    expect(open.filter(c => c.conversationKey === 'D2')).toHaveLength(8);
    expect(store.listCards('open').filter(c => c.kind === 'linked_item')).toHaveLength(34);
  });

  it('only settles a departed channel after reading the entire channel list', async () => {
    const { sync, store, connect, read } = await fixture();
    await connect('slack');
    await sync.syncNow(false);
    const id = store.listComms()[0].id;
    read.mockImplementation(url => url.includes('conversations.list') ? { status: 200, body: {
      ok: true, channels: [], response_metadata: { next_cursor: url.includes('cursor=') ? '' : 'next' },
    } } : fakeRead(url));
    await sync.syncNow(false);
    expect(store.getCardByFingerprint(id)?.status).toBe('open');
    await sync.syncNow(false);
    expect(store.getCardByFingerprint(id)?.status).toBe('done');
  });

  it.each(['long', 'broadcast', 'deleted'])('checks a %s Slack thread before clearing its mention', async kind => {
    const { sync, store, connect, read } = await fixture();
    await connect('slack');
    const root = '1793536200.000001';
    const ask = { user: 'U2', text: '<@U1> Can you review the plan?', ...(kind === 'broadcast'
      ? { ts: '1793536202.000001', thread_ts: root, subtype: 'thread_broadcast' }
      : { ts: root, reply_count: 17 }) };
    const reply = { user: 'U1', thread_ts: root, text: 'Yes', ts: '1793536203.000001' };
    let stage = 0;
    read.mockImplementation(url => {
      if (url.includes('conversations.history')) return { status: 200, body: { ok: true, has_more: true,
        messages: url.includes('channel=C2') && (!stage || kind === 'long') ? [ask] : [] } };
      if (!url.includes('conversations.replies')) return fakeRead(url);
      if (!url.includes('ts=' + root)) throw new Error('Wrong thread');
      if (kind === 'deleted') return { status: 200, body: {
        ok: false, error: stage < 2 ? 'missing_scope' : 'thread_not_found',
      } };
      if (kind === 'long' && !url.includes('cursor=more%2B')) return { status: 200, body: {
        ok: true, messages: [ask], has_more: true, response_metadata: { next_cursor: 'more+' },
      } };
      return { status: 200, body: { ok: true, messages: stage === 2 ? [reply] : [] } };
    });
    await sync.syncNow(false);
    const id = store.listComms()[0].id;
    if (kind === 'broadcast') expect(store.getCommsById(id)?.linkedReply).toMatchObject({ slackThreadTs: root });
    stage = 1;
    await sync.syncNow(false);
    expect(store.getCardByFingerprint(id)?.status).toBe('open');
    stage = 2;
    await sync.syncNow(false);
    expect(store.getCardByFingerprint(id)?.status).toBe('done');
  });

  it('counts a later file upload in the same DM but ignores system events', async () => {
    const { sync, store, connect, read } = await fixture();
    await connect('slack');
    let subtype = 'channel_join';
    read.mockImplementation(url => url.includes('channel=D1') ? { status: 200, body: { ok: true, messages: [
      { user: 'U1', ts: '1793536201.000001', text: '', subtype },
      { user: 'U2', ts: '1793536200.000001', text },
    ] } } : fakeRead(url));
    await sync.syncNow(false);
    const id = store.listComms()[0].id;
    subtype = 'file_share';
    await sync.syncNow(false);
    expect(store.getCardByFingerprint(id)?.status).toBe('done');
  });

  it('keeps a timed-out Slack card when the late history arrives and still imports Missive', async () => {
    const { sync, store, connect, read } = await fixture();
    await connect('slack');
    await sync.syncNow(false);
    const prior = store.listComms()[0];
    await connect('missive');
    const slow = Promise.withResolvers<LinkedHttpResponse>();
    const started = Promise.withResolvers<void>();
    read.mockImplementation(url => {
      if (url.includes('channel=D1')) { started.resolve(); return slow.promise; }
      return fakeRead(url);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pass = sync.syncNow(false);
    try {
      await started.promise;
      await vi.advanceTimersByTimeAsync(4100);
      vi.useRealTimers();
      const snapshot = await pass;
      expect(snapshot.comms.map(c => c.channel).sort()).toEqual(['Missive', 'Slack']);
      expect(store.getCardByFingerprint(prior.id)?.status).toBe('open');
    } finally {
      vi.useRealTimers();
      slow.resolve({ status: 200, body: { ok: true, messages: [] } });
      await pass;
    }
    await new Promise(resolve => setImmediate(resolve));
    expect(store.getCardByFingerprint(prior.id)?.status).toBe('open');
    expect(store.listComms().find(c => c.id === prior.id)?.state).toBe('needs_reply');
  });

  it('publishes a new T3 ask while a fake Slack history read is still pending', async () => {
    const { sync, store, connect, read } = await fixture();
    const t3 = await import('../collectors/t3.js');
    const { linkedItemCard } = await import('../linked-accounts/index.js');
    const collection = await t3.collectFromT3(instance.config);
    const card = linkedItemCard({ connectorId: 'slack', externalId: 'mock', reason: 'Review', title: 'Choose a date',
      where: null, from: null, url: null, updatedAt: at }, instance.config.workspaces[0].id, at);
    const spy = vi.spyOn(t3, 'collectFromT3').mockResolvedValue({ ...collection, t3Error: null, cards: [] });
    const slow = Promise.withResolvers<LinkedHttpResponse>();
    const started = Promise.withResolvers<void>();
    await connect('slack');
    read.mockImplementation(url => {
      if (url.includes('channel=D1')) { started.resolve(); return slow.promise; }
      return fakeRead(url);
    });
    // On a stopped clock only Slack's answer ends the sync.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pass = sync.syncNow(false);
    try {
      await started.promise;
      // A sync without the accounts ends once the first one has read T3. The ask comes after that.
      await sync.syncNow(false, { accounts: false });
      spy.mockResolvedValue({ ...collection, t3Error: null, cards: [
        { ...card, kind: 'decision', threadId: 'synthetic-thread', fingerprint: 't3:synthetic-thread:ask', metadata: {} },
      ] });
      expect((await sync.syncT3Fast({ force: true })).ran).toBe(true);
      expect(store.getCardByFingerprint('t3:synthetic-thread:ask')?.status).toBe('open');
    } finally {
      vi.useRealTimers();
      slow.resolve(fakeRead('conversations.history?channel=D1'));
      await pass;
      spy.mockRestore();
    }
  });

  it('bounds concurrent Slack reads, stops on 429 and observes Retry-After on the next pass', async () => {
    const { sync, connect, read, store } = await fixture();
    await connect('slack');
    await sync.syncNow(false);
    let active = 0, peak = 0, calls = 0;
    const channels = Array.from({length: 10}, (_, i) => ({id: 'D' + i, is_im: true}));
    read.mockImplementation(async url => {
      if (url.includes('conversations.list')) return { status: 200, body: { ok: true, channels } };
      if (!url.includes('conversations.history')) return fakeRead(url);
      calls++;
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
      return {status: 429, retryAfterMs: 60_000, body: {ok: false, error: 'ratelimited'}};
    });
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
    expect(calls).toBe(peak);
    expect(store.listComms()[0].state).toBe('needs_reply');
  });
});

describe('Slack catch-up', () => {
  const msg = (n: number, user = 'U2', body = '<@U1> Can you review this?') =>
    ({ user, text: body, ts: String(1793536200 + n) + '.000001' });
  const ok = (data: object) => ({ status: 200, body: { ok: true, ...data } });
  const open = () => instance.store.listComms().filter(c => c.state === 'needs_reply').map(c => c.sourceMessageId).sort();
  const slack = async (history: (q: URLSearchParams) => object, replies?: (q: URLSearchParams) => object,
      channels = ['C2']) => {
    const fx = await fixture();
    await fx.connect('slack');
    fx.read.mockImplementation(async url => {
      const q = new URL(url).searchParams;
      if (url.includes('conversations.list')) return ok({
        channels: channels.map(id => ({ id, is_im: id.startsWith('D'), is_member: true })),
      });
      if (url.includes('conversations.history')) return ok(await history(q));
      if (url.includes('conversations.replies') && replies) return ok(await replies(q));
      return fakeRead(url);
    });
    return fx;
  };

  it('makes room for overdue public discovery while four DMs keep every reply slot busy', async () => {
    const root = { ...msg(20, 'U3', 'Meeting notes'), reply_count: 1 };
    const ask = { ...msg(21), thread_ts: root.ts };
    const dms = ['D1', 'D2', 'D3', 'D4'];
    const visits = new Set<string>();
    const { sync, read } = await slack(q => {
      const id = q.get('channel')!;
      return { messages: id === 'C1' ? [root] : [{ ...msg(Number(id.slice(1))), reply_count: 1 }] };
    }, q => {
      const id = q.get('channel')!;
      visits.add(id);
      return { messages: id === 'C1' ? [root, ask] : [] };
    }, [...dms, 'C1']);
    for (let i = 0; i < 6; i++) {
      read.mockClear();
      await sync.syncNow(false);
      expect(read.mock.calls.filter(([url]) => url.includes('conversations.replies')).length).toBeLessThanOrEqual(4);
      if (i === 2) expect(open()).toContain(ask.ts);
    }
    expect(visits).toEqual(new Set([...dms, 'C1']));
    expect(open()).toHaveLength(5);
  });

  it.each(['limited', 'no replies'])('returns a reserved call to busy DMs when a public check cannot run, %s', async reason => {
    const root = msg(20, 'U3', 'Meeting notes');
    let last = false;
    const { sync, read } = await slack(q => {
      const id = q.get('channel')!;
      if (id === 'C1') return { messages: [{ ...root, reply_count: last ? 0 : 1 }] };
      const n = Number(id.slice(1)) * 2;
      return { messages: [n, n + 1].map(i => ({ ...msg(i), reply_count: 1 })) };
    }, () => ({ messages: [] }), ['D1', 'D2', 'D3', 'D4', 'C1']);
    const base = read.getMockImplementation()!;
    read.mockImplementation(url => {
      if (last && reason === 'limited' && url.includes('conversations.history?channel=D3')) {
        return { status: 429, retryAfterMs: 60_000, body: {} };
      }
      return base(url);
    });
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(read.mock.calls.some(([url]) => url.includes('conversations.replies?channel=C1'))).toBe(false);
    read.mockClear();
    last = true;
    await sync.syncNow(false);
    expect(read.mock.calls.filter(([url]) => url.includes('conversations.replies?channel=D'))).toHaveLength(4);
  });

  it('returns to a fresh mention before older asks when another channel releases a call', async () => {
    let last = false;
    const discovery = msg(20, 'U3', 'Notes');
    const release = Promise.withResolvers<void>();
    const channels = ['D1', 'D2', 'D3', 'C1'];
    const { sync, read } = await slack(async q => {
      const id = q.get('channel')!;
      if (id === 'C1') {
        await new Promise(resolve => setTimeout(resolve, 10));
        return { messages: [
          ...(last ? [{ ...msg(30), reply_count: 1 }] : []),
          { ...msg(15), reply_count: 1 }, { ...discovery, reply_count: 1 },
        ] };
      }
      if (['D2', 'D3'].includes(id) && last) {
        await release.promise;
        throw new Error('unavailable');
      }
      const n = Number(id.slice(1)) * 2;
      return { messages: [n, n + 1].map(i => ({ ...msg(i), reply_count: 1 })) };
    }, async q => {
      if (q.get('ts') === discovery.ts) {
        release.resolve();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return { messages: [] };
    }, channels);
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(read.mock.calls.some(([url]) => url.includes('ts=' + discovery.ts))).toBe(false);
    // D9 takes the fresh slot. C1 waits for a tracked DM to release a call.
    channels.unshift('D9');
    read.mockClear();
    last = true;
    await sync.syncNow(false);
    expect(read.mock.calls.filter(([url]) => url.includes('conversations.replies?channel=C1'))
      .map(([url]) => new URL(url).searchParams.get('ts'))).toEqual([discovery.ts, msg(30).ts]);
  });

  it('keeps a call for a fresh DM alongside tracked DMs and an overdue public thread', async () => {
    const channels = ['D1', 'D2', 'D3', 'D4', 'C1'];
    const root = { ...msg(20, 'U3', 'Notes'), reply_count: 1 };
    const { sync, read } = await slack(q => {
      const id = q.get('channel')!;
      return { messages: id === 'C1' ? [root] : [{ ...msg(Number(id.slice(1))), reply_count: 1 }] };
    }, q => ({ messages: q.get('channel') === 'C1' ? [{ ...msg(21), thread_ts: root.ts }] : [] }), channels);
    await sync.syncNow(false);
    await sync.syncNow(false);
    channels.push('D9');
    read.mockClear();
    await sync.syncNow(false);
    expect(read.mock.calls.filter(([url]) => url.includes('conversations.replies'))).toHaveLength(4);
    expect(open()).toContain(msg(9).ts);
    expect(open()).toContain(msg(21).ts);
  });

  it('gives a released call to a waiting fresh mention before a later background check', async () => {
    const channels = ['D2', 'D3', 'D4', 'D5', 'C9'];
    let last = false;
    const { sync, read } = await slack(async q => {
      const id = q.get('channel')!;
      if (last && id === 'D2') {
        await new Promise(resolve => setTimeout(resolve, 10));
        throw new Error('offline');
      }
      if (last && ['D3', 'D4'].includes(id)) await new Promise(resolve => setTimeout(resolve, 30));
      if (id.startsWith('C')) return { messages: [{ ...msg(20, 'U3', 'Notes'), reply_count: 1 }] };
      return { messages: [{ ...msg(Number(id.slice(1))), reply_count: 1 }] };
    }, () => ({ messages: [] }), channels);
    await sync.syncNow(false);
    await sync.syncNow(false);
    channels.splice(0, channels.length, 'D1', 'D2', 'D3', 'D4', 'C6', 'C9');
    read.mockClear();
    last = true;
    await sync.syncNow(false);
    const calls = read.mock.calls.filter(([url]) => url.includes('conversations.replies'));
    expect(calls.map(([url]) => new URL(url).searchParams.get('channel')).sort()).toEqual(['C9', 'D1', 'D3', 'D4']);
  });

  it('keeps pending checks if another walk throws before the first batch finishes', async () => {
    let pass = 0;
    const channels = ['D1', 'C2', 'C3', 'C4', 'C9'];
    const { sync } = await slack(async q => {
      if (q.get('channel') === 'C9') {
        if (pass !== 1) return { messages: [] };
        await new Promise(resolve => setTimeout(resolve, 20));
        // Parsing succeeds, but converting this timestamp to an ISO date throws.
        return { messages: [{ ...msg(50), ts: '9999999999999999.000001' }] };
      }
      if (q.get('channel') !== 'D1') {
        // Hold reservations so D1 pauses while waiting to check older asks.
        await new Promise(resolve => setTimeout(resolve, 10));
        return { messages: [{ ...msg(30), reply_count: 1 }] };
      }
      return { has_more: true, messages: pass === 0
        ? Array.from({ length: 9 }, (_, i) => ({ ...msg(i+1), reply_count: 1 })) : [] };
    }, () => ({ messages: [] }), channels);
    await sync.syncNow(false);
    expect(open()).toHaveLength(4);
    pass++;
    await sync.syncNow(false);
    expect(open()).toHaveLength(4);
    pass++;
    channels.splice(1);
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(open()).toHaveLength(9);
  });

  it.each([false, true])('spends both released calls on waiting fresh asks before tracked replies, stalled history %s', async stalled => {
    const channels = ['D1', 'D2', 'D3'];
    let last = false;
    const { sync, read } = await slack(async q => {
      const id = q.get('channel')!;
      if (last && (id === 'D1' || id === 'D2')) {
        await new Promise(resolve => setTimeout(resolve, id === 'D1' ? 50 : 100));
        throw new Error('offline');
      }
      if (id === 'D9') {
        if (stalled) await new Promise(resolve => setTimeout(resolve, 3500));
        return { messages: [] };
      }
      const n = Number(id.slice(1)) * 10;
      const ids = id === 'D8' ? [81, 82, 83] : [n, n+1];
      return { messages: ids.map(i => ({ ...msg(i), reply_count: 1 })) };
    }, async q => {
      if (q.get('ts') === msg(82).ts) await new Promise(resolve => setTimeout(resolve, 120));
      return { messages: [] };
    }, channels);
    await sync.syncNow(false);
    channels.unshift('D8');
    channels.push('D9');
    read.mockClear();
    last = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pass = sync.syncNow(false);
      await vi.advanceTimersByTimeAsync(4100);
      await pass;
    } finally {
      vi.useRealTimers();
    }
    expect(read.mock.calls.filter(([url]) => url.includes('conversations.replies')).length).toBeLessThanOrEqual(4);
    expect(open()).toEqual(expect.arrayContaining([msg(81).ts, msg(82).ts, msg(83).ts]));
  });

  it('does not treat the fresh public page as missing when reading a saved page', async () => {
    let limited = true;
    const { sync, read } = await slack(q => q.has('cursor') ? { messages: [msg(0, 'U3', 'Old')] } : {
      messages: [msg(1, 'U3', 'New')], response_metadata: { next_cursor: 'older' },
    });
    const base = read.getMockImplementation()!;
    read.mockImplementation(url => limited && url.includes('cursor=older')
      ? { status: 429, retryAfterMs: 60000, body: {} } : base(url));
    await sync.syncNow(false);
    limited = false;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
    try {
      await sync.syncNow(false);
      expect(read.mock.calls.some(([url]) => url.includes('conversations.replies'))).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it('checks every busy DM and public thread within ten polls with slow histories and repeated pauses', async () => {
    const channels = ['D1', 'D2', 'D3', 'D4', 'C5', 'C6', 'C7', 'C8'];
    let poll = 0;
    const { sync, read } = await slack(async q => {
      const id = q.get('channel')!;
      if (id === 'D2' || id === 'C7') await new Promise(resolve => setTimeout(resolve, 1200));
      const n = Number(id.slice(1)) * 10;
      return { messages: id.startsWith('D')
        ? [n, n+1].map(i => ({ ...msg(i), reply_count: 2 }))
        : [{ ...msg(n, 'U3', 'Notes'), reply_count: 1 }] };
    }, q => {
      const id = q.get('channel')!;
      return { messages: id.startsWith('C')
        ? [{ ...msg(Number(id.slice(1)) * 10 + 1), thread_ts: q.get('ts')! }] : [] };
    }, channels);
    const base = read.getMockImplementation()!;
    read.mockImplementation(url => poll % 7 === 2 && url.includes('conversations.history?channel=D3')
      ? { status: 429, retryAfterMs: 60_000, body: {} } : base(url));
    const lastCheck = new Map(channels.map(id => [id, 0]));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      for (poll = 1; poll <= 30; poll++) {
        read.mockClear();
        const pass = sync.syncNow(false);
        await vi.advanceTimersByTimeAsync(4100);
        await pass;
        const calls = read.mock.calls.filter(([url]) => url.includes('conversations.replies'));
        expect(calls.length).toBeLessThanOrEqual(4);
        for (const [url] of calls) lastCheck.set(new URL(url).searchParams.get('channel')!, poll);
        for (const [id, last] of lastCheck) expect(poll - last, id).toBeLessThan(10);
        if (poll % 7 === 2) {
          read.mockClear();
          await sync.syncNow(false);
          expect(read).not.toHaveBeenCalled();
        }
        await vi.advanceTimersByTimeAsync(61_000);
      }
      expect(open()).toEqual(expect.arrayContaining([51, 61, 71, 81].map(i => msg(i).ts)));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])('alternates fresh and backlog pages with one history per window, more after third page %s', async more => {
    const pages: string[] = [];
    const { sync, read } = await slack(q => {
      const cursor = q.get('cursor') ?? 'fresh';
      pages.push(cursor);
      if (cursor === 'third') return { messages: [msg(1)], response_metadata: { next_cursor: more ? 'fourth' : '' } };
      if (cursor === 'second') return { messages: [msg(2)], response_metadata: { next_cursor: 'third' } };
      return { messages: pages.length === 1 ? [msg(3)] : [msg(4), msg(3)], response_metadata: { next_cursor: 'second' } };
    }, undefined, ['D1']);
    const base = read.getMockImplementation()!;
    let used = false;
    read.mockImplementation(url => {
      if (url.includes('conversations.history')) {
        if (used) return { status: 429, retryAfterMs: 60_000, body: {} };
        used = true;
      }
      return base(url);
    });
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      for (let i = 0; i < 4; i++) {
        used = false;
        await sync.syncNow(false);
        now += 61_000;
      }
      expect(pages).toEqual(['fresh', 'second', 'fresh', 'third']);
      expect(open()).toEqual([msg(1).ts, msg(2).ts, msg(3).ts, msg(4).ts]);
      // Stop at the original boundary, even if Slack offers a fourth page.
      for (let i = 0; i < 2; i++) {
        used = false;
        await sync.syncNow(false);
        now += 61_000;
      }
      expect(pages.slice(4)).toEqual(['fresh', 'fresh']);
    } finally {
      clock.mockRestore();
    }
  });

  it('tries rate-limited histories first and reaches every DM with one success per window', async () => {
    const channels = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'];
    const { sync, read, store } = await slack(q => ({
      messages: q.get('channel') === 'D2' ? [msg(2)] : [],
    }), undefined, channels);
    const base = read.getMockImplementation()!;
    const completed: string[] = [];
    let used = false;
    read.mockImplementation(url => {
      if (url.includes('conversations.history')) {
        if (used) return { status: 429, retryAfterMs: 60000, body: { ok: false, error: 'ratelimited' } };
        used = true;
        completed.push(new URL(url).searchParams.get('channel')!);
      }
      return base(url);
    });
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      for (let i = 0; i < 12; i++) {
        used = false;
        await sync.syncNow(false);
        now += 61000;
      }
      expect(completed).toEqual([...channels, ...channels]);
      expect(open()).toEqual([msg(2).ts]);
      expect(store.listCards('open').filter(c => c.kind === 'linked_item')).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('retries a limited history ahead of untouched DMs without repeating other successes', async () => {
    const { sync, read } = await slack(() => ({ messages: [] }), undefined, ['D1','D2','D3','D4']);
    const base = read.getMockImplementation()!;
    const attempts: string[] = [];
    read.mockImplementation(url => {
      if (url.includes('conversations.history')) {
        const id = new URL(url).searchParams.get('channel')!;
        attempts.push(id);
        if (attempts.length === 2) return { status: 429, retryAfterMs: 60000, body: {} };
      }
      return base(url);
    });
    await sync.syncNow(false);
    expect(attempts).toEqual(['D1', 'D2', 'D3']);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000);
    try {
      await sync.syncNow(false);
      expect(attempts.slice(3)).toEqual(['D2', 'D4']);
    } finally {
      clock.mockRestore();
    }
  });

  it('finds a reply-only mention under an unrelated public post without search', async () => {
    const root = { ...msg(0, 'U3', 'Meeting notes'), reply_count: 1, latest_reply: msg(1).ts };
    const reply = { ...msg(1), thread_ts: root.ts };
    const { sync, store, read } = await slack(() => ({ messages: [root] }), () => ({ messages: [root, reply] }));
    for (let i = 0; i < 3; i++) await sync.syncNow(false);
    expect(open()).toEqual([reply.ts]);
    expect(store.listCards('open').filter(c => c.kind === 'linked_item')).toHaveLength(1);
    expect(store.listComms()[0].linkedReply?.slackThreadTs).toBe(root.ts);
    // Recheck open asks for edits even if the latest reply timestamp stays the same.
    expect(read.mock.calls.filter(([url]) => url.includes('conversations.replies'))).toHaveLength(3);
    expect(read.mock.calls.some(([url]) => url.includes('search.'))).toBe(false);
  });

  it('gives a public thread a turn among busy asks and checks it again after a new reply', async () => {
    const root = msg(0, 'U3', 'Notes');
    let mentioned = false;
    const { sync, read } = await slack(() => ({ messages: [
      ...Array.from({ length: 5 }, (_, i) => ({ ...msg(i+5), reply_count: 1 })),
      { ...root, reply_count: mentioned ? 2 : 1, latest_reply: msg(mentioned ? 2 : 1).ts },
    ] }), q => ({ messages: q.get('ts') === root.ts
      ? [{ ...msg(1, 'U3', 'Notes'), thread_ts: root.ts }, ...(mentioned ? [{ ...msg(2), thread_ts: root.ts }] : [])]
      : [{ ...msg(25, 'U1', 'Done'), thread_ts: q.get('ts')! }] }));
    for (let i = 0; i < 6; i++) {
      read.mockClear();
      mentioned = i >= 3;
      await sync.syncNow(false);
      const calls = read.mock.calls.filter(([url]) => url.includes('conversations.replies'));
      expect(calls.length).toBeLessThanOrEqual(4);
      if (i === 2 || i === 5) expect(calls.some(([url]) => url.includes('ts=' + root.ts))).toBe(true);
    }
    expect(open()).toEqual([msg(2).ts]);
  });

  it.each(['edited', 'deleted'])('clears a reply-only ask when the source reply is %s', async kind => {
    const root = { ...msg(0, 'U3', 'Notes'), reply_count: 2, latest_reply: msg(2).ts };
    const reply = { ...msg(1), thread_ts: root.ts };
    let changed = false;
    const { sync } = await slack(() => ({ messages: [root] }), () => ({ messages: [
      root, ...(!changed ? [reply] : kind === 'deleted' ? [] : [{ ...reply, text: 'Handled' }]),
      { ...msg(2, 'U3', 'Other reply'), thread_ts: root.ts },
    ] }));
    await sync.syncNow(false);
    expect(open()).toEqual([reply.ts]);
    changed = true;
    await sync.syncNow(false);
    expect(open()).toEqual([]);
  });

  it('reserves a turn for a tracked DM even when nine channels have unchecked posts', async () => {
    const channels = ['D1', ...Array.from({ length: 9 }, (_, i) => 'C' + i)];
    const { sync, read } = await slack(async q => {
      if (q.get('channel') === 'D1') {
        await new Promise(resolve => setTimeout(resolve, 20));
        return { messages: [{ ...msg(0), reply_count: 1 }] };
      }
      return { messages: Array.from({ length: 6 }, (_, i) => ({ ...msg(10-i, 'U3', 'Notes'), reply_count: 1 })) };
    }, () => ({ messages: [] }), channels);
    for (let i = 0; i < 4; i++) {
      read.mockClear();
      await sync.syncNow(false);
      const calls = read.mock.calls.filter(([url]) => url.includes('conversations.replies'));
      expect(calls.length).toBeLessThanOrEqual(4);
      if (i) expect(calls.some(([url]) => url.includes('channel=D1'))).toBe(true);
    }
  });

  it('checks a new public thread ahead of a backlog of 45 posts', async () => {
    let fresh = false;
    const { sync } = await slack(q => {
      if (fresh) return { messages: [{ ...msg(60, 'U3', 'New post'), reply_count: 1 }] };
      const page = Number(q.get('cursor'));
      return { messages: Array.from({ length: 15 }, (_, i) => ({
        ...msg(45 - 15 * page - i, 'U3', 'Notes'), reply_count: 1,
      })), response_metadata: { next_cursor: page < 2 ? String(page + 1) : '' } };
    }, q => ({ messages: q.get('ts') === msg(60).ts ? [{ ...msg(61), thread_ts: msg(60).ts }] : [] }));
    await sync.syncNow(false);
    fresh = true;
    await sync.syncNow(false);
    expect(open()).toEqual([msg(61).ts]);
  });

  it('checks a fresh direct mention before a waiting public thread', async () => {
    let fresh = false;
    const { sync, read } = await slack(() => ({ messages: [
      ...(fresh ? [{ ...msg(50), reply_count: 1 }] : []),
      ...Array.from({ length: 5 }, (_, i) => ({ ...msg(10-i), reply_count: 1 })),
      { ...msg(1, 'U3', 'Notes'), reply_count: 1 },
    ] }), () => ({ messages: [] }));
    await sync.syncNow(false);
    await sync.syncNow(false);
    fresh = true;
    read.mockClear();
    await sync.syncNow(false);
    expect(read.mock.calls.find(([url]) => url.includes('conversations.replies'))?.[0]).toContain('ts=' + msg(50).ts);
  });

  it('finds a first reply after a public post has fallen off the history page', async () => {
    let burst = false;
    const root = msg(0, 'U3', 'Notes');
    const { sync } = await slack(q => {
      if (!burst) return { messages: [root] };
      if (q.has('cursor')) return { messages: [root] };
      return { messages: Array.from({ length: 15 }, (_, i) => msg(20-i, 'U3', 'Other')),
        response_metadata: { next_cursor: 'older' } };
    }, q => ({ messages: q.get('ts') === root.ts ? [{ ...msg(21), thread_ts: root.ts }] : [] }));
    await sync.syncNow(false);
    burst = true;
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(open()).toEqual([msg(21).ts]);
  });

  it('publishes finished histories, visits channel eleven and retries a slow channel', async () => {
    const slow = Promise.withResolvers<object>();
    const started = Promise.withResolvers<void>();
    let stalled = true;
    const { sync, store } = await slack(q => {
      const n = Number(q.get('channel')!.slice(1));
      if (n === 1 && stalled) { started.resolve(); return slow.promise; }
      return { messages: [msg(n)] };
    }, undefined, Array.from({ length: 11 }, (_, i) => 'C' + (i + 1)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pass = sync.syncNow(false);
    try {
      await started.promise;
      await vi.advanceTimersByTimeAsync(4100);
    } finally {
      vi.useRealTimers();
      stalled = false;
      slow.resolve({ messages: [msg(99)] });
      await pass;
    }
    expect(open()).toHaveLength(9);
    await sync.syncNow(false);
    expect(open()).toContain(msg(11).ts);
    await sync.syncNow(false);
    expect(open()).toHaveLength(11);
    expect(open()).not.toContain(msg(99).ts);
    expect(store.listCards('open').filter(c => c.kind === 'linked_item')).toHaveLength(11);
  });

  it('finds a mention under fifteen posts and stops at the previous history boundary', async () => {
    let burst = false;
    const { sync, read } = await slack(q => {
      if (!burst) return { messages: [msg(0)] };
      if (q.has('cursor')) return { messages: [msg(1), msg(0)], response_metadata: { next_cursor: 'too-far' } };
      return { messages: Array.from({ length: 15 }, (_, i) => msg(16-i, 'U3', 'noise')),
        has_more: true, response_metadata: { next_cursor: 'older+' } };
    });
    await sync.syncNow(false);
    burst = true;
    await sync.syncNow(false);
    expect(open()).toEqual([msg(0).ts, msg(1).ts]);
    expect(read.mock.calls.some(([url]) => url.includes('cursor=too-far'))).toBe(false);
  });

  it('resumes a capped read after an expired Slack cursor without clearing an unseen ask', async () => {
    let burst = false;
    const { sync, read } = await slack(q => {
      if (!burst) return { messages: [msg(0)] };
      const cursor = q.get('cursor');
      if (q.get('latest') === msg(2).ts) return { messages: [msg(1), msg(0)] };
      if (cursor === 'expired') return { ok: false, error: 'invalid_cursor' };
      const n = cursor ? Number(cursor) : 4;
      return { messages: [msg(n, 'U3', 'noise')], response_metadata: { next_cursor: n === 2 ? 'expired' : String(n-1) } };
    });
    await sync.syncNow(false);
    burst = true;
    read.mockClear();
    await sync.syncNow(false);
    expect(read.mock.calls.filter(([url]) => url.includes('conversations.history'))).toHaveLength(3);
    expect(open()).toEqual([msg(0).ts]);
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(open()).toEqual([msg(0).ts, msg(1).ts]);
  });

  it('keeps the initial catch-up recent instead of importing older history on every poll', async () => {
    const { sync } = await slack(q => {
      const n = Number(q.get('cursor') ?? 10);
      return { messages: [msg(n)], response_metadata: { next_cursor: String(n-1) } };
    });
    await sync.syncNow(false);
    await sync.syncNow(false);
    expect(open()).toEqual([msg(8).ts, msg(9).ts, msg(10).ts]);
  });

  it('finds a new ask inside a thread after the operator answered its root', async () => {
    const root = { ...msg(0), reply_count: 2 };
    const { sync, store } = await slack(() => ({ messages: [root] }), () => ({
      messages: [root, { ...msg(1, 'U1', 'Yes'), thread_ts: root.ts }, { ...msg(2), thread_ts: root.ts }],
    }));
    await sync.syncNow(false);
    expect(open()).toEqual([msg(2).ts]);
    expect(store.listComms()[0].linkedReply?.slackThreadTs).toBe(root.ts);
  });

  it('remembers an answer on reply page three across further partial reads', async () => {
    const root = { ...msg(0), reply_count: 35 };
    const { sync, store } = await slack(() => ({ messages: [root] }), q => {
      const page = Number(q.get('cursor') ?? 1);
      return page === 3 ? { messages: [{ ...msg(3, 'U1', 'Done'), thread_ts: root.ts }] }
        : { messages: [root], response_metadata: { next_cursor: String(page + 1) } };
    });
    for (let i = 0; i < 4; i++) {
      await sync.syncNow(false);
      if (i >= 1) {
        expect(open()).toEqual([]);
        expect(store.listCards('open').filter(c => c.kind === 'linked_item')).toHaveLength(0);
      }
    }
  });

  it('settles an older root edited to remove the mention', async () => {
    let older = false;
    const { sync } = await slack(() => ({ messages: older ? [] : [msg(0)], has_more: true }),
      () => ({ messages: [msg(0, 'U2', 'Already handled')] }));
    await sync.syncNow(false);
    expect(open()).toEqual([msg(0).ts]);
    older = true;
    await sync.syncNow(false);
    expect(open()).toEqual([]);
  });

  it('finds a direct answer under a burst of newer DMs without clearing later asks', async () => {
    let burst = false;
    const { sync } = await slack(q => {
      if (!burst) return { messages: [msg(0)] };
      if (q.has('cursor') || q.has('latest')) return { messages: [msg(1, 'U1', 'Yes'), msg(0)] };
      return { messages: Array.from({ length: 15 }, (_, i) => msg(16-i)),
        has_more: true, response_metadata: { next_cursor: 'next' } };
    }, undefined, ['D1']);
    await sync.syncNow(false);
    burst = true;
    await sync.syncNow(false);
    expect(open()).not.toContain(msg(0).ts);
    expect(open()).toHaveLength(15);
  });

  it('skips unrelated threads and checks a new mention before old threads', async () => {
    let fresh = false;
    const { sync, read } = await slack(() => ({ messages: [
      ...(fresh ? [{ ...msg(50), reply_count: 1 }] : []),
      ...Array.from({ length: 6 }, (_, i) => ({ ...msg(20-i), reply_count: 1 })),
      { ...msg(1, 'U3', 'Unrelated'), reply_count: 12 },
    ] }), q => ({ messages: [{ ...msg(51, 'U1', 'Yes'), thread_ts: q.get('ts')! }] }));
    await sync.syncNow(false);
    fresh = true;
    await sync.syncNow(false);
    expect(open()).not.toContain(msg(50).ts);
    expect(read.mock.calls.some(([url]) => url.includes('ts=' + msg(1).ts))).toBe(false);
  });

  it('visits later channels even when the first three never answer', async () => {
    const hold = Promise.withResolvers<object>();
    const started = Promise.withResolvers<void>();
    const { sync, read } = await slack(q => {
      const n = Number(q.get('channel')!.slice(1));
      if (n <= 3) { started.resolve(); return hold.promise; }
      return { messages: [msg(n)] };
    }, undefined, ['C1','C2','C3','C4','C5']);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const first = sync.syncNow(false);
      await started.promise;
      await vi.advanceTimersByTimeAsync(4100);
      await first;
      const second = sync.syncNow(false);
      await vi.advanceTimersByTimeAsync(4100);
      await second;
      expect(read.mock.calls.some(([url]) => url.includes('channel=C5'))).toBe(true);
      expect(open()).toContain(msg(5).ts);
    } finally {
      vi.useRealTimers();
      hold.resolve({ messages: [] });
    }
  });

  it('replays a history gap when an abort discards a completed page', async () => {
    const { messageReaders } = await import('../linked-accounts/messages.js');
    const { slack: read } = messageReaders(() => 1).readers;
    let burst = false;
    const pass = (cancel = false) => {
      const controller = new AbortController();
      return read({ connectorId: 'slack', via: 'api_key', token: 'fake', account: null, settings: {} }, {
        signal: controller.signal, ghApi: async () => null, http: async ({ url }) => {
          if (url.includes('conversations.list')) return ok({ channels: [{ id: 'C1', is_member: true }] });
          if (url.includes('conversations.history')) {
            if (!burst) return ok({ messages: [msg(0, 'U2', 'noise')] });
            if (url.includes('cursor=')) return ok({ messages: [msg(1), msg(0, 'U2', 'noise')] });
            return ok({ messages: [msg(2, 'U2', 'noise')], response_metadata: { next_cursor: 'older' } });
          }
          if (cancel && url.includes('users.info')) controller.abort();
          return fakeRead(url);
        },
      });
    };
    (await pass()).afterStored?.();
    burst = true;
    expect((await pass(true)).error).toBeTruthy();
    expect((await pass()).items).toHaveLength(1);
  });

  it('retries a rate-limited profile before classifying an unknown sender', async () => {
    let limited = true;
    const { sync, read } = await slack(() => ({ messages: limited ? [msg(1), msg(2, 'U3')] : [], has_more: true }));
    const base = read.getMockImplementation()!;
    read.mockImplementation(url => {
      if (!url.includes('users.info')) return base(url);
      if (limited) return { status: 429, retryAfterMs: 1000, body: { ok: false, error: 'ratelimited' } };
      return ok({ user: { name: url.includes('U2') ? 'no-reply' : 'Taylor' } });
    });
    await sync.syncNow(false);
    expect(open()).toEqual([]);
    limited = false;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000);
    try {
      await sync.syncNow(false);
      expect(open()).toEqual([msg(2).ts]);
    } finally {
      clock.mockRestore();
    }
  });

  it('replays a backlog page when the full pass fails before storing cards', async () => {
    let burst = false;
    const { sync } = await slack(q => {
      if (!burst) return { messages: [msg(0, 'U2', 'noise')] };
      if (q.has('cursor')) return { messages: [msg(1), msg(0, 'U2', 'noise')] };
      return { messages: [msg(2, 'U2', 'noise')], response_metadata: { next_cursor: 'older' } };
    });
    await sync.syncNow(false);
    burst = true;
    const t3 = await import('../collectors/t3.js');
    const spy = vi.spyOn(t3, 'collectFromT3').mockRejectedValueOnce(new Error('failed snapshot'));
    try {
      await expect(sync.syncNow(false)).rejects.toThrow('failed snapshot');
    } finally {
      spy.mockRestore();
    }
    expect(open()).toEqual([]);
    await sync.syncNow(false);
    expect(open()).toEqual([msg(1).ts]);
  });

  it('gives a deferred name a full turn even with consistently slow histories', async () => {
    const { sync, read } = await slack(async () => {
      await new Promise(resolve => setTimeout(resolve, 2800));
      return { messages: [msg(0)] };
    });
    const base = read.getMockImplementation()!;
    read.mockImplementation(async url => {
      if (url.includes('users.info')) await new Promise(resolve => setTimeout(resolve, 1200));
      return base(url);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (let i = 0; i < 2; i++) {
        const pass = sync.syncNow(false);
        await vi.advanceTimersByTimeAsync(4100);
        await pass;
      }
      expect(open()).toEqual([msg(0).ts]);
      expect(instance.store.listComms()[0].contact).toBe('Teammate');
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds replies across the whole account and gives every busy channel a turn', async () => {
    const channels = Array.from({ length: 10 }, (_, i) => 'C' + i);
    const touched = new Set<string>();
    const { sync, read } = await slack(() => ({
      messages: Array.from({ length: 5 }, (_, i) => ({ ...msg(5-i), reply_count: 1 })),
    }), q => {
      touched.add(q.get('channel')!);
      return { messages: [] };
    }, channels);
    for (let i = 0; i < 5; i++) {
      read.mockClear();
      await sync.syncNow(false);
      expect(read.mock.calls.filter(([url]) => url.includes('conversations.replies')).length).toBeLessThanOrEqual(4);
    }
    expect(touched.size).toBe(10);
  });

  it('leaves an idle answered thread alone until Slack reports a later reply', async () => {
    let followUp = false;
    const root = msg(0);
    const { sync, read } = await slack(() => ({ messages: [{
      ...root, reply_count: followUp ? 2 : 1, latest_reply: msg(followUp ? 2 : 1).ts,
    }] }), () => ({ messages: [
      { ...msg(1, 'U1', 'Yes'), thread_ts: root.ts },
      ...(followUp ? [{ ...msg(2), thread_ts: root.ts }] : []),
    ] }));
    await sync.syncNow(false);
    expect(open()).toEqual([]);
    read.mockClear();
    await sync.syncNow(false);
    expect(read.mock.calls.some(([url]) => url.includes('conversations.replies'))).toBe(false);
    followUp = true;
    await sync.syncNow(false);
    expect(open()).toEqual([msg(2).ts]);
  });

  it('delivers deferred unanswered mentions after their roots move off the first page', async () => {
    let burst = true;
    const { sync } = await slack(() => ({ has_more: true,
      messages: burst ? Array.from({ length: 6 }, (_, i) => ({ ...msg(10-i), reply_count: 1 })) : [],
    }), q => ({ messages: [{ ...msg(20, 'U3', 'A teammate'), thread_ts: q.get('ts') }] }));
    await sync.syncNow(false);
    expect(open()).toHaveLength(4);
    burst = false;
    await sync.syncNow(false);
    expect(open()).toHaveLength(6);
  });

  it('does not publish unchecked mentions from a burst of already answered threads', async () => {
    const messages = Array.from({ length: 6 }, (_, i) => ({ ...msg(10-i), reply_count: 1 }));
    const { sync, store } = await slack(() => ({ messages }), q => ({
      messages: [{ ...msg(20, 'U1', 'Done'), thread_ts: q.get('ts') }],
    }));
    for (let i = 0; i < 3; i++) {
      await sync.syncNow(false);
      expect(open()).toEqual([]);
      expect(store.listCards('open').filter(c => c.kind === 'linked_item')).toHaveLength(0);
    }
  });

  it('keeps messages on a profile rate limit and respects Retry-After', async () => {
    let warm = true;
    const { sync, read } = await slack(() => ({ messages: warm ? [msg(3)] : [msg(0), msg(1, 'U3')] }));
    await sync.syncNow(false);
    warm = false;
    const base = read.getMockImplementation()!;
    read.mockImplementation(url => url.includes('users.info')
      ? { status: 429, retryAfterMs: 60000, body: { ok: false, error: 'ratelimited' } } : base(url));
    await sync.syncNow(false);
    expect(open()).toEqual([msg(0).ts, msg(3).ts]);
    read.mockClear();
    await sync.syncNow(false);
    expect(read).not.toHaveBeenCalled();
    expect(open()).toEqual([msg(0).ts, msg(3).ts]);
  });
});
