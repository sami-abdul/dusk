import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findCommsPerson } from '@dusk/shared/comms-people';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignInsClosedError } from '../connectors/closed.js';
import { Store } from '../db.js';
import { createOutgoingReplies } from '../linked-accounts/outgoing.js';
import { createReplyDelivery, unknown, type Answerable, type Refusal } from '../linked-accounts/reply.js';
import type { CommsItem } from '../types.js';
import { at, fakeRead, fixture, ids, instance, reply, text } from './linked-fixture.js';

const A_MOMENT = 40;
const LONG = 60_000;
/** When the message came that waits in Slack. */
const ASKED = '1793536200.000001';

describe('a reply that goes out with one press', () => {
  /** Dusk with one message that waits in Slack, and a press on Send for it. */
  async function asked(undoMs: number, id: (typeof ids)[number] = 'slack') {
    const dusk = await fixture({ undoMs });
    await dusk.connect(id);
    await dusk.sync.syncNow(false);
    const commsId = dusk.store.listComms()[0].id;
    const press = async (replyId: string, more: Record<string, unknown> = {}) =>
      dusk.submit(id, 'send', { ...await dusk.review(id), replyId, ...more });
    const undoing = async (replyId: string, more: Record<string, unknown> = {}) =>
      (await dusk.submit(id, 'send/undo', { commsId, replyId, ...more })).json();
    const undo = async (replyId: string, more: Record<string, unknown> = {}) => (await undoing(replyId, more)).fate;
    /** What Slack has in the direct message by now, newest first, and in the thread below its first one. */
    const slackHas = async (history: object[], thread: object[] = []) => {
      dusk.read.mockImplementation((url) => (url.includes('D1')
        ? { status: 200, body: { ok: true, messages: url.includes('conversations.history') ? history : thread } } : fakeRead(url)));
      await dusk.sync.syncNow(false);
    };
    const outgoing = () => dusk.store.getCommsById(commsId)?.linkedReply?.outgoing;
    const card = () => dusk.store.listCards().find((one) => one.metadata.commsId === commsId)!.status;
    /** Whose turn it is there, and what was said last. */
    const listed = () => {
      const { person, conversation } = findCommsPerson(dusk.sync.buildSnapshot().people!, commsId)!;
      return [conversation?.next, person.lastLine?.text];
    };
    return { ...dusk, commsId, press, undo, undoing, slackHas, outgoing, card, listed };
  }

  it('goes out once, a moment after the press, and closes the card only then', async () => {
    const { press, undo, outgoing, card, listed, posts, store, commsId } = await asked(A_MOMENT * 10);
    expect((await press('reply-0001')).json()).toMatchObject({ taken: true });
    expect(posts).toHaveLength(0);
    expect(outgoing()).toMatchObject({ id: 'reply-0001', text: reply, state: 'waiting' });
    expect(listed()).toEqual(['them', 'Thursday <3 & Friday. Please confirm.']);
    expect(card()).toBe('open');
    await vi.waitFor(() => expect(outgoing()?.state).toBe('sent'));
    expect(posts.map(({ url }) => url)).toEqual(['https://slack.com/api/chat.postMessage']);
    expect(store.getCommsById(commsId)).toMatchObject({ state: 'archived', linkedReply: { answer: { text: reply } } });
    expect(outgoing()?.text).toBe('');
    expect(card()).not.toBe('open');
    expect(await undo('reply-0001')).toBe('sent');
    expect(store.getCommsById(commsId)?.state).toBe('archived');
  });

  it('does not go out when it is taken back, gives its words to whoever asks, and can be sent again', async () => {
    const { press, undoing, outgoing, listed, posts, store, commsId } = await asked(LONG);
    await press('reply-0001', { byAgent: true });
    const undone = { fate: 'undone', text: reply, byAgent: true };
    expect(await undoing('reply-0001')).toEqual(undone);
    // The page did not hear that, and asks again
    expect(await undoing('reply-0001')).toEqual(undone);
    expect(outgoing()).toBeUndefined();
    expect(listed()[0]).toBe('you');
    expect(store.getCommsById(commsId)?.state).toBe('needs_reply');
    expect((await press('reply-0002')).json()).toMatchObject({ taken: true });
    expect(outgoing()?.id).toBe('reply-0002');
    expect(posts).toHaveLength(0);
  });

  it('is refused when it comes after the page gave up on it', async () => {
    const { press, undoing, outgoing, posts } = await asked(A_MOMENT);
    expect(await undoing('reply-0001')).toEqual({ fate: 'undone' });
    const late = await press('reply-0001');
    expect([late.statusCode, late.json().error]).toEqual([409, 'You took this reply back. Nothing went out.']);
    await new Promise((done) => setTimeout(done, A_MOMENT * 3));
    expect(outgoing()).toBeUndefined();
    expect(posts).toHaveLength(0);
  });

  it('takes no second reply while one waits', async () => {
    const { press, outgoing, posts } = await asked(A_MOMENT * 10);
    await press('reply-0001');
    expect((await press('reply-0002')).statusCode).toBe(409);
    await vi.waitFor(() => expect(outgoing()).toMatchObject({ id: 'reply-0001', state: 'sent' }));
    expect(posts).toHaveLength(1);
  });

  it('comes back with the reason when the service refuses it, and its card stays', async () => {
    const { press, outgoing, card, listed, post } = await asked(A_MOMENT);
    post.mockResolvedValueOnce({ status: 200, body: { ok: false, error: 'missing_scope' } });
    await press('reply-0001', { byAgent: true });
    await vi.waitFor(() => expect(outgoing()).toMatchObject({
      state: 'back', text: reply, why: 'Reconnect this account with permission to reply.', byAgent: true,
    }));
    expect(listed()[0]).toBe('you');
    expect(card()).toBe('open');
  });

  it('opens the conversation again when it was put away meanwhile and the reply did not go out', async () => {
    const { press, outgoing, listed, post, store, commsId } = await asked(A_MOMENT * 5);
    post.mockResolvedValueOnce({ status: 200, body: { ok: false, error: 'missing_scope' } });
    await press('reply-0001');
    store.updateCommsState(commsId, 'archived');
    await vi.waitFor(() => expect(outgoing()).toMatchObject({ state: 'back', text: reply }));
    expect(store.getCommsById(commsId)?.state).toBe('needs_reply');
    expect(listed()[0]).toBe('you');
  });

  it('comes back when the account takes nothing any more by then, with the reason', async () => {
    const { press, undo, outgoing, posts, store, expire } = await asked(A_MOMENT * 3);
    const isNow = (status: string) => store.db.prepare("UPDATE connectors SET status = ? WHERE id = 'slack'").run(status);
    for (const [index, [change, why]] of ([
      [() => isNow('error'), 'Slack failed its last health check, so nothing can be sent through it until it recovers.'],
      [() => isNow('disabled'), 'Slack is turned off, so nothing can be sent through it.'],
      [expire, "Slack's session expired. Sign in again first."],
    ] as const).entries()) {
      isNow('connected');
      const replyId = `reply-000${index}`;
      expect((await press(replyId)).json()).toMatchObject({ taken: true });
      change();
      await vi.waitFor(() => expect(outgoing()).toMatchObject({ id: replyId, state: 'back', text: reply, why }));
      expect(await undo(replyId)).toBe('undone');
    }
    expect(posts).toHaveLength(0);
  });

  it('comes back when the saved sign-ins cannot be opened by then', async () => {
    const http = vi.fn();
    const { heldBack, hand } = createReplyDelivery({} as Store, {
      connectorStore: { getGeneration: () => 1 }, linkedAccount: () => { throw new SignInsClosedError('key_missing'); },
    } as unknown as Parameters<typeof createReplyDelivery>[1], http);
    const item = { id: 'one', linkedReply: { connectorId: 'slack', generation: 1, recipient: 'D1', subject: '' } } as Answerable;
    const why = { status: 409, error: expect.stringContaining('cannot open your saved keys') };
    expect(heldBack(item)).toMatchObject(why);
    expect(await hand(item, 'Thursday.', () => {})).toMatchObject(why);
    expect(http).not.toHaveBeenCalled();
  });

  it('comes back when the person answered in the account itself meanwhile', async () => {
    const { press, outgoing, slackHas, card, posts, store, commsId } = await asked(A_MOMENT * 10);
    await press('reply-0001');
    await slackHas([{ user: 'U1', text: 'Thursday.', ts: '1793536300.000001' }, { user: 'U2', text, ts: ASKED }]);
    expect(store.getCommsById(commsId)?.state).toBe('waiting');
    expect(outgoing()?.state).toBe('waiting');
    await vi.waitFor(() => expect(outgoing()).toMatchObject({
      state: 'back', text: reply, why: 'It was answered or closed in Slack meanwhile.',
    }));
    expect(posts).toHaveLength(0);
    expect(store.getCommsById(commsId)?.state).toBe('waiting');
    expect(card()).not.toBe('open');
    // The words stay until the person has seen them
    await slackHas([{ user: 'U1', text: 'Thursday.', ts: '1793536300.000001' }, { user: 'U2', text, ts: ASKED }]);
    expect(outgoing()).toMatchObject({ state: 'back', text: reply });
  });

  it('goes out also when an earlier reply from here has answered that thread', async () => {
    const { outgoing, submit, slackHas, posts, store, commsId } = await asked(A_MOMENT * 10);
    const [first, second] = [
      { user: 'U2', text, ts: ASKED, thread_ts: ASKED, reply_count: 1 },
      { user: 'U2', text: 'And where do we meet?', ts: '1793536300.000001', thread_ts: ASKED },
    ];
    await slackHas([first], [first, second]);
    const other = store.listComms().find(({ fullText }) => fullText === second.text)!;
    const press = async (id: string, replyId: string, body: string) => {
      const { recipient, subject } = store.getCommsById(id)!.linkedReply!;
      const payload = { commsId: id, recipient, subject, body };
      const { confirmationToken } = (await submit('slack', 'send/confirm-token', payload)).json();
      return (await submit('slack', 'send', { ...payload, confirmationToken, humanConfirmed: true, initiator: 'human', replyId })).json();
    };
    expect(await press(commsId, 'reply-0001', 'Thursday.')).toMatchObject({ taken: true });
    await vi.waitFor(() => expect(outgoing()?.state).toBe('sent'));
    expect(await press(other.id, 'reply-0002', 'At the station.')).toMatchObject({ taken: true });
    // Slack counts the first reply as an answer to everything above it
    await slackHas([first], [first, second, { user: 'U1', text: 'Thursday.', ts: '1793536400.000001', thread_ts: ASKED }]);
    expect(store.getCommsById(other.id)?.state).toBe('waiting');
    await vi.waitFor(() => expect(store.getCommsById(other.id)?.linkedReply?.outgoing?.state).toBe('sent'));
    expect(posts.map(({ body }) => JSON.parse(body!).text)).toEqual(['Thursday.', 'At the station.']);
  });

  it('goes out also when an earlier reply in that thread has goesAt on a sent state without an answer record', async () => {
    const { submit, slackHas, posts, store, commsId } = await asked(A_MOMENT * 10);
    const [first, second] = [
      { user: 'U2', text, ts: ASKED, thread_ts: ASKED, reply_count: 1 },
      { user: 'U2', text: 'And where do we meet?', ts: '1793536300.000001', thread_ts: ASKED },
    ];
    await slackHas([first], [first, second]);
    const other = store.listComms().find(({ fullText }) => fullText === second.text)!;
    // Earlier row closed as waiting with outgoing.state === 'sent' and no answer record
    const leftAt = new Date().toISOString();
    store.replaceOutgoingReply(commsId, null, { id: 'reply-0001', text: '', at: leftAt, goesAt: leftAt, state: 'sent' });
    store.updateCommsState(commsId, 'waiting');
    const { recipient, subject } = store.getCommsById(other.id)!.linkedReply!;
    const payload = { commsId: other.id, recipient, subject, body: 'At the station.' };
    const { confirmationToken } = (await submit('slack', 'send/confirm-token', payload)).json();
    expect((await submit('slack', 'send', { ...payload, confirmationToken, humanConfirmed: true, initiator: 'human', replyId: 'reply-0002' })).json()).toMatchObject({ taken: true });
    await slackHas([first], [first, second, { user: 'U1', text: 'Thursday.', ts: '1793536400.000001', thread_ts: ASKED }]);
    expect(store.getCommsById(other.id)?.state).toBe('waiting');
    await vi.waitFor(() => expect(store.getCommsById(other.id)?.linkedReply?.outgoing?.state).toBe('sent'));
    expect(posts.map(({ body }) => JSON.parse(body!).text)).toEqual(['At the station.']);

    // Also when the earlier row keeps an older answer.at alongside a newer unsure outgoing.goesAt
    const third = { user: 'U2', text: 'What time?', ts: '1793536500.000001', thread_ts: ASKED };
    await slackHas([first], [first, second, third]);
    const latest = store.listComms().find(({ fullText }) => fullText === third.text)!;
    const oldAnswerAt = '2026-11-01T09:00:00.000Z';
    const newerGoesAt = new Date().toISOString();
    store.markReplySent(commsId, 'Earlier answer.', oldAnswerAt);
    store.replaceOutgoingReply(commsId, { id: 'reply-0001', state: 'sent' }, {
      id: 'reply-0003', text: 'Newer unsure.', at: newerGoesAt, goesAt: newerGoesAt, state: 'unsure',
    });
    store.updateCommsState(commsId, 'waiting');
    const latestTarget = store.getCommsById(latest.id)!.linkedReply!;
    const latestPayload = { commsId: latest.id, recipient: latestTarget.recipient, subject: latestTarget.subject, body: 'At noon.' };
    const { confirmationToken: token3 } = (await submit('slack', 'send/confirm-token', latestPayload)).json();
    expect((await submit('slack', 'send', { ...latestPayload, confirmationToken: token3, humanConfirmed: true, initiator: 'human', replyId: 'reply-0004' })).json()).toMatchObject({ taken: true });
    await slackHas([first], [first, second, third, { user: 'U1', text: 'Newer unsure.', ts: '1793536600.000001', thread_ts: ASKED }]);
    expect(store.getCommsById(latest.id)?.state).toBe('waiting');
    await vi.waitFor(() => expect(store.getCommsById(latest.id)?.linkedReply?.outgoing?.state).toBe('sent'));
    expect(posts.map(({ body }) => JSON.parse(body!).text)).toEqual(['At the station.', 'At noon.']);
  });

  it('keeps its conversation from being put away while it is on its way', async () => {
    const { press, undo, outgoing, store, sync, commsId } = await asked(LONG);
    await press('reply-0001');
    const putAway = (more = {}) => instance.app.inject({ method: 'POST', url: `/api/comms/${encodeURIComponent(commsId)}/confirm`, payload: { action: 'archive', ...more } });
    for (const more of [{}, { arrivedReply: { text: reply, at } }]) {
      const answer = await putAway(more);
      expect([answer.statusCode, answer.json().error]).toEqual([409, 'Your reply is on its way there. Take it back first, or wait until it is out.']);
    }
    // Nor does tidying settle it
    expect(store.resolveCommsEvent(store.getCommsById(commsId)!, 'resolved_by_reconciler')).toBe(false);
    await sync.syncNow(false);
    expect(store.getCommsById(commsId)?.state).toBe('needs_reply');
    expect(outgoing()?.state).toBe('waiting');
    await undo('reply-0001');
    expect((await putAway()).statusCode).toBe(200);
    expect(store.getCommsById(commsId)?.state).toBe('archived');
  });

  it('leaves only once people can reach the server, and with a new moment to take it back', async () => {
    const { store, outgoing, posts, commsId } = await asked(A_MOMENT * 5);
    const pressed = new Date().toISOString();
    store.replaceOutgoingReply(commsId, null, { id: 'reply-0001', text: reply, at: pressed, goesAt: pressed, state: 'waiting' });
    await new Promise((done) => setTimeout(done, A_MOMENT * 8));
    expect(posts).toHaveLength(0);
    await instance.app.listen({ port: 0, host: '127.0.0.1' });
    const since = Date.now();
    await vi.waitFor(() => expect(outgoing()?.state).toBe('sent'));
    expect(Date.now() - since).toBeGreaterThanOrEqual(A_MOMENT * 4);
    expect(posts).toHaveLength(1);
  });

  it('is sent once also when nobody knows whether it arrived, until the person has looked', async () => {
    const { press, undo, outgoing, posts, post, sync } = await asked(A_MOMENT);
    post.mockResolvedValueOnce({ status: 500, body: null });
    await press('reply-0001');
    await vi.waitFor(() => expect(outgoing()).toMatchObject({ state: 'unsure', text: reply }));
    await sync.syncNow(false);
    expect(outgoing()?.state).toBe('unsure');
    expect(await undo('reply-0001')).toBe('unsure');
    // Another window, or a phone, that does not show this yet
    const second = await press('reply-0002');
    expect([second.statusCode, second.json().error]).toEqual([409, 'Your last reply may have arrived. Look in Slack first, then say here whether it did.']);
    expect(outgoing()).toMatchObject({ id: 'reply-0001', state: 'unsure' });
    expect(posts).toHaveLength(1);
    expect(await undo('reply-0001', { didNotArrive: true })).toBe('undone');
    expect(outgoing()).toBeUndefined();
    await press('reply-0003');
    await vi.waitFor(() => expect(outgoing()?.state).toBe('sent'));
    expect(posts).toHaveLength(2);
  });

  it('is settled by the person who found it there', async () => {
    const { press, undo, outgoing, card, post, store, commsId } = await asked(A_MOMENT);
    post.mockResolvedValueOnce({ status: 500, body: null });
    await press('reply-0001');
    await vi.waitFor(() => expect(outgoing()?.state).toBe('unsure'));
    store.markReplySent(commsId, reply);
    expect(outgoing()).toMatchObject({ id: 'reply-0001', state: 'sent', text: '' });
    expect(card()).not.toBe('open');
    expect(store.getCommsById(commsId)?.linkedReply?.answer?.text).toBe(reply);
    expect(await undo('reply-0001', { didNotArrive: true })).toBe('sent');

    // Also when a sync moved the row to waiting right before the person clicked "It arrived"
    store.updateCommsState(commsId, 'needs_reply');
    store.replaceOutgoingReply(commsId, { id: 'reply-0001', state: 'sent' }, null);
    post.mockResolvedValueOnce({ status: 500, body: null });
    await press('reply-0002');
    await vi.waitFor(() => expect(outgoing()?.state).toBe('unsure'));
    store.updateCommsState(commsId, 'waiting');
    const confirm = await instance.app.inject({
      method: 'POST',
      url: `/api/comms/${encodeURIComponent(commsId)}/confirm`,
      payload: { action: 'archive', arrivedReply: { text: reply, at } },
    });
    expect(confirm.statusCode).toBe(200);
    expect(store.getCommsById(commsId)?.state).toBe('waiting');
    expect(outgoing()).toMatchObject({ id: 'reply-0002', state: 'sent', text: '' });
  });

  it('that came back is replaced only by somebody who has seen it', async () => {
    const { press, outgoing, post } = await asked(A_MOMENT);
    post.mockResolvedValueOnce({ status: 200, body: { ok: false, error: 'missing_scope' } });
    await press('reply-0001');
    await vi.waitFor(() => expect(outgoing()?.state).toBe('back'));
    const blind = await press('reply-0002');
    expect([blind.statusCode, blind.json().error]).toEqual([409, 'Your reply before this one did not go out. Look at it first, so that you do not lose its words.']);
    expect((await press('reply-0003', { replaces: 'reply-0001' })).json()).toMatchObject({ taken: true });
    await vi.waitFor(() => expect(outgoing()).toMatchObject({ id: 'reply-0003', state: 'sent' }));
  });

  it('goes to the conversation it was written in when they write again meanwhile', async () => {
    const { press, outgoing, posts, slackHas, store, commsId } = await asked(A_MOMENT * 10);
    await press('reply-0001');
    await slackHas([{ user: 'U2', text: 'And where do we meet?', ts: '1793536300.000001' }, { user: 'U2', text, ts: ASKED }]);
    await vi.waitFor(() => expect(outgoing()?.state).toBe('sent'));
    expect(JSON.parse(posts[0].body!)).toMatchObject({ channel: 'D1', thread_ts: ASKED });
    const newer = store.listComms().find(({ id }) => id !== commsId)!;
    expect([newer.state, newer.fullText]).toEqual(['needs_reply', 'And where do we meet?']);
  });

  it('needs the press of a person, and a token for exactly these words', async () => {
    const { press, outgoing, posts } = await asked(A_MOMENT);
    for (const more of [{ initiator: 'agent' }, { humanConfirmed: false }, { body: 'Other words' }, { confirmationToken: 'made-up' }]) {
      expect((await press('reply-0001', more)).statusCode, JSON.stringify(more)).toBe(403);
    }
    await new Promise((done) => setTimeout(done, A_MOMENT * 3));
    expect(outgoing()).toBeUndefined();
    expect(posts).toHaveLength(0);
  });

  it('does not wait in front of Outlook, which only saves a draft', async () => {
    const { press, outgoing, posts } = await asked(LONG, 'outlook-zoho');
    expect((await press('reply-0001')).json()).toMatchObject({ draftSaved: true, sent: false });
    expect(outgoing()).toBeUndefined();
    expect(posts).toHaveLength(1);
  });

  it('does not go out to an account that was connected again', async () => {
    const { press, outgoing, connect, posts } = await asked(A_MOMENT * 5);
    await press('reply-0001');
    await connect('slack');
    await vi.waitFor(() => expect(outgoing()?.state).toBe('back'));
    expect(posts).toHaveLength(0);
  });
});

describe('a stop while a reply waits', () => {
  const PRESSED = Date.parse('2026-11-01T13:00:00.000Z');
  let folder: string;
  let handed: string[];
  let answer: Refusal | null | Promise<Refusal | null>;
  const open: Store[] = [];

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-outgoing-'));
    vi.useFakeTimers({ now: PRESSED });
    handed = [];
    answer = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    for (const store of open.splice(0)) store.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const asks: CommsItem = {
    id: 'linked:slack:one', workspace: 'studio', channel: 'Slack', direction: 'inbound', state: 'needs_reply', contact: 'Dana Reyes',
    subject: 'Direct message', preview: 'Which day?', fullText: 'Which day?', messages: [], conversationKey: 'D1', sourceMessageId: '1793536200.000001',
    linkedReply: { connectorId: 'slack', generation: 1, recipient: 'D1', subject: 'Direct message' },
    sourceFile: null, threadId: null, threadLink: null, createdAt: at, updatedAt: at,
  };
  /** Dusk as it starts on the same file. */
  function start() {
    const store = new Store(path.join(folder, 'dusk.db'));
    open.push(store);
    // Of the two that wait in one conversation the later one has the first ID
    for (const item of [asks, { ...asks, id: 'linked:slack:again' }]) if (!store.getCommsById(item.id)) store.upsertCommsItem(item);
    const replies = createOutgoingReplies({
      store,
      delivery: {
        accept: ({ commsId }) => store.getCommsById(commsId) as never,
        heldBack: () => null,
        hand: async (_item, text, arrived) => {
          handed.push(text);
          const said = await answer;
          if (!said) arrived();
          return said;
        },
      },
      changed: () => {},
    });
    replies.resume();
    const state = () => store.getCommsById(asks.id)?.linkedReply?.outgoing;
    return { store, replies, state };
  }
  const press = (replies: ReturnType<typeof start>['replies'], more = {}) => replies.take({
    connectorId: 'slack', recipient: 'D1', subject: 'Direct message', body: 'Thursday.', commsId: asks.id, replyId: 'reply-0001', ...more,
  } as Parameters<typeof replies.take>[0]);
  const first = { commsId: asks.id, replyId: 'reply-0001' };
  const again = { body: 'At ten.', commsId: 'linked:slack:again', replyId: 'reply-0002' };
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  /** The clock is another one from now on, as after sleep. No timer has gone on. */
  const setClock = (by: number) => vi.setSystemTime(Date.now() + by);

  it('gives the person a moment again at the next start, and then sends it once', async () => {
    const before = start();
    expect(press(before.replies)).toEqual({ taken: true });
    await pass(4_000);
    before.replies.stop();
    await pass(20_000);
    expect(handed).toEqual([]);
    const after = start();
    await pass(4_900);
    expect(handed).toEqual([]);
    expect(after.state()).toMatchObject({ state: 'waiting', at: new Date(PRESSED).toISOString(), goesAt: new Date(PRESSED + 29_000).toISOString() });
    await pass(100);
    expect(handed).toEqual(['Thursday.']);
    expect(after.state()).toMatchObject({ id: 'reply-0001', state: 'sent' });
    await pass(60_000);
    start();
    await pass(60_000);
    expect(handed).toHaveLength(1);
  });

  it('is taken back after a start as before it', async () => {
    const before = start();
    press(before.replies);
    await pass(4_900);
    before.replies.stop();
    const after = start();
    await pass(3_000);
    expect(after.replies.undo(first)).toEqual({ fate: 'undone', text: 'Thursday.' });
    await pass(60_000);
    expect(handed).toEqual([]);
  });

  it('goes out once when two servers have the same inbox open, and an Undo at either holds', async () => {
    const [one, two] = [start(), start()];
    const waits = () => two.store.getCommsById(asks.id)!;
    for (const [server, other] of [[one, two], [two, one]]) {
      handed = [];
      press(server.replies);
      const [seen, reply] = [waits(), waits().linkedReply!.outgoing!];
      await pass(5_000);
      expect(handed).toEqual(['Thursday.']);
      // The other one had read it in the moment before
      expect(other.store.replaceOutgoingReply(asks.id, reply, { ...reply, state: 'going' })).toBe(false);
      vi.spyOn(other.store, 'getCommsById').mockReturnValueOnce(seen);
      expect(other.replies.undo(first)).toEqual({ fate: 'sent' });
      one.store.updateCommsState(asks.id, 'needs_reply');
      one.store.replaceOutgoingReply(asks.id, { id: reply.id, state: 'sent' }, null);
    }
    press(one.replies);
    two.replies.resume();
    await pass(4_000);
    expect(two.replies.undo(first)).toMatchObject({ fate: 'undone' });
    await pass(60_000);
    expect(handed).toHaveLength(1);
  });

  it('starts a second server without taking a reply from the first', async () => {
    const one = start();
    press(one.replies);
    await pass(4_000);
    // Both have it now, and both wait until the later moment
    const two = start();
    await pass(4_900);
    expect(handed).toEqual([]);
    let arrive = (_: null) => {};
    answer = new Promise((resolve) => (arrive = resolve));
    await pass(100);
    expect(handed).toEqual(['Thursday.']);
    // A third one finds it on its way, and nobody knows whether the first one is still there
    start();
    await pass(20_000);
    expect(two.state()?.state).toBe('going');
    await pass(10_000);
    expect(two.state()?.state).toBe('unsure');
    arrive(null);
    await pass(0);
    expect(one.state()).toMatchObject({ state: 'sent', text: '' });
    expect(one.store.getCommsById(asks.id)).toMatchObject({ state: 'archived', linkedReply: { answer: { text: 'Thursday.' } } });
  });

  it('sends two in one conversation in the order they were written, also when the first one takes long', async () => {
    let arrive = (_: null) => {};
    answer = new Promise((resolve) => (arrive = resolve));
    const before = start();
    press(before.replies);
    await pass(1_000);
    press(before.replies, again);
    await pass(4_000);
    await pass(20_000);
    expect(handed).toEqual(['Thursday.']);
    arrive(null);
    await pass(0);
    expect(handed).toEqual(['Thursday.', 'At ten.']);
    expect(before.store.getCommsById(again.commsId)?.linkedReply?.outgoing?.state).toBe('sent');
  });

  it('keeps that order over a restart, and stops before the second one', async () => {
    const before = start();
    press(before.replies);
    await pass(1_000);
    press(before.replies, again);
    before.replies.stop();
    await pass(10_000);
    let arrive = (_: null) => {};
    answer = new Promise((resolve) => (arrive = resolve));
    const after = start();
    await pass(5_000);
    expect(handed).toEqual(['Thursday.']);
    after.replies.stop();
    arrive(null);
    await pass(0);
    expect(handed).toEqual(['Thursday.']);
    start();
    await pass(5_000);
    expect(handed).toEqual(['Thursday.', 'At ten.']);
  });

  it('gives one back that waited too long for the one before it', async () => {
    let arrive = (_: null) => {};
    answer = new Promise((resolve) => (arrive = resolve));
    const { store, replies } = start();
    press(replies);
    press(replies, again);
    await pass(36_000);
    arrive(null);
    await pass(0);
    expect(handed).toEqual(['Thursday.']);
    expect(store.getCommsById(again.commsId)?.linkedReply?.outgoing).toMatchObject({
      state: 'back', text: 'At ten.', why: 'The reply before it took too long.',
    });
  });

  it('is looked at again when the inbox could not be written for a moment', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, replies, state } = start();
    press(replies);
    vi.spyOn(store, 'replaceOutgoingReply').mockImplementationOnce(() => { throw new Error('database is locked'); });
    await pass(5_000);
    expect([state()?.state, handed, warned.mock.calls.length]).toEqual(['waiting', [], 1]);
    await pass(6_000);
    expect(state()?.state).toBe('sent');
    expect(handed).toEqual(['Thursday.']);
    warned.mockRestore();
  });

  it('leaves one that comes while it stops to the next start, and waits no longer when the clock was set back', async () => {
    const before = start();
    before.replies.stop();
    expect(press(before.replies)).toEqual({ taken: true });
    await pass(10_000);
    expect(handed).toEqual([]);
    setClock(-3_600_000);
    start();
    await pass(5_000);
    expect(handed).toEqual(['Thursday.']);
  });

  it('gives it back when nobody expects it any more, after a longer stop and after sleep', async () => {
    const before = start();
    press(before.replies);
    before.replies.stop();
    await pass(40_000);
    const after = start();
    await pass(0);
    expect(after.state()).toMatchObject({ state: 'back', text: 'Thursday.', why: 'Dusk was off, or its computer asleep, when it was due.' });
    expect(after.replies.undo(first)).toMatchObject({ fate: 'undone', text: 'Thursday.' });
    press(after.replies, { replyId: 'reply-0003' });
    setClock(3_600_000);
    await pass(5_000);
    expect(after.state()?.state).toBe('back');
    expect(handed).toEqual([]);
  });

  it('gives a reply its five seconds again after a short sleep, and still sends it once unless undone', async () => {
    const { replies, state } = start();
    press(replies);
    setClock(20_000);
    await pass(5_000);
    expect(handed).toEqual([]);
    expect(state()).toMatchObject({ state: 'waiting', at: new Date(PRESSED).toISOString(), goesAt: new Date(PRESSED + 30_000).toISOString() });
    await pass(4_900);
    expect(handed).toEqual([]);
    await pass(100);
    expect(handed).toEqual(['Thursday.']);
    expect(state()?.state).toBe('sent');
  });

  it('never sends one again that was going out when it stopped', async () => {
    answer = new Promise(() => {});
    const before = start();
    press(before.replies);
    await pass(5_000);
    expect(before.state()?.state).toBe('going');
    expect(before.replies.undo(first)).toEqual({ fate: 'going' });
    before.replies.stop();
    await pass(2_000);
    const after = start();
    await pass(22_000);
    expect(after.state()?.state).toBe('going');
    await pass(1_000);
    expect(after.state()).toMatchObject({ state: 'unsure', text: 'Thursday.' });
    await pass(60_000);
    expect(handed).toEqual(['Thursday.']);
  });

  it('keeps an unsure reply and its text when the row closes, whether before or after it turns unsure', async () => {
    answer = unknown;
    const { store, replies, state } = start();
    press(replies);
    await pass(5_000);
    expect(state()).toMatchObject({ id: 'reply-0001', state: 'unsure', text: 'Thursday.' });
    // Closing the row via updateCommsState or upsertCommsItem never rewrites unsure to sent or erases its text
    store.updateCommsState(asks.id, 'waiting');
    expect(state()).toMatchObject({ id: 'reply-0001', state: 'unsure', text: 'Thursday.' });
    store.upsertCommsItem({ ...asks, state: 'waiting', waitReason: 'operator_replied' });
    expect(state()).toMatchObject({ id: 'reply-0001', state: 'unsure', text: 'Thursday.' });
    // The person can still drop it explicitly with didNotArrive
    expect(replies.undo({ ...first, didNotArrive: true })).toEqual({ fate: 'undone', text: 'Thursday.' });
    expect(state()).toBeUndefined();

    // Also when the row closes while the reply is going, and the service then gives no clear answer
    store.updateCommsState(asks.id, 'needs_reply');
    let finish = (_: Refusal | null) => {};
    answer = new Promise((resolve) => (finish = resolve));
    press(replies, { replyId: 'reply-0002' });
    await pass(5_000);
    expect(state()?.state).toBe('going');
    store.updateCommsState(asks.id, 'waiting');
    finish(unknown);
    await pass(0);
    expect(store.getCommsById(asks.id)?.state).toBe('waiting');
    expect(state()).toMatchObject({ id: 'reply-0002', state: 'unsure', text: 'Thursday.' });
    expect(replies.undo({ commsId: asks.id, replyId: 'reply-0002', didNotArrive: true })).toEqual({ fate: 'undone', text: 'Thursday.' });
    expect(state()).toBeUndefined();
  });
});
