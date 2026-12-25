import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashReplyText, matchDispatchedReplies, parseClosingBlock } from '../collectors/t3.js';
import { T3HostAdapter } from '../t3-host/adapter.js';
import { askOfReply, forAsk, isSameReply, replyIds } from '../t3-host/reply-ids.js';
import type { InboxCard } from '../types.js';
import { at, cleanUp, command, fakeT3, folder, later, NEEDS, pair, start, startInbox, type FakeT3, type Inbox } from './fixtures/one-thread.js';

/** Whether answers go out as in the version before this one, which did not put their ask into their ID. */
const older = vi.hoisted(() => ({ is: false }));
vi.mock('../t3-host/reply-ids.js', async (original) => {
  const now = await original<typeof import('../t3-host/reply-ids.js')>();
  return { ...now, forAsk: (...args: Parameters<typeof now.forAsk>) => (older.is ? args[0] : now.forAsk(...args)) };
});

afterEach(async () => { older.is = false; await cleanUp(); });

/** The card this device's reader files for the thread's ask. */
const filed = (t3: FakeT3, over: Partial<InboxCard> = {}): never => ({
  fingerprint: 'ask-' + (over.askMessageId ?? t3.askId), kind: 'decision', workspace: 'general', priority: 'normal', basePriority: 'normal', score: 50,
  status: 'open', title: 'Header colour', summary: 'Pick a colour', body: NEEDS('Pick a colour'), recommendedDefault: null, defaultDeadlinePkt: null,
  reversibleDefault: false, items: [], threadId: 'thread-1', threadTitle: 'Header colour', threadLink: null, sourceRef: 't3:thread-1', sender: null,
  channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(2), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
  askMessageId: t3.askId, metadata: {}, ...over,
}) as never;
const item = (ask: string, defaultAction: string) => ({ ask, defaultAction, hasDefault: true, reversible: true, deadlinePkt: null });

describe('An answer to a card of this device is one message in T3', () => {
  /** `text`: what the agent wrote, when the card has the questions that stand in it. */
  async function laptop(over: Partial<InboxCard> = {}, { text, ...options }: { history?: boolean; cli?: string; scopes?: string[]; kit?: string; text?: string } = {}) {
    const t3 = await fakeT3('laptop', 'Pick a colour', text);
    const inbox = await startInbox(t3, { own: true, ...options });
    const { card } = inbox.store.upsertCard(filed(t3, { ...(text && { body: text, items: parseClosingBlock(text)!.items }), ...over }));
    const reply = (message: string, clientRequestId?: string, more: object = {}) =>
      inbox.post(`/api/cards/${card.id}/reply`, { message, clientRequestId, expectedAskMessageId: card.askMessageId, ...more });
    const decide = (index: number, clientRequestId: string) => inbox.post(`/api/cards/${card.id}/decide`, {
      decisions: [{ index, choice: 'default', expectedAsk: card.items[index].ask }], clientRequestId, expectedAskMessageId: card.askMessageId });
    const status = () => inbox.store.getCardById(card.id)?.status;
    return { t3, inbox, card, reply, decide, status };
  }

  it('sends the same answer again when the connection broke, has it once in T3, and closes the card', async () => {
    const { t3, inbox, reply, status } = await laptop();
    inbox.store.replaceWorkstreams([{
      id: 'thread-1', workspace: 'general', threadId: 'thread-1', threadLink: '', title: 'Header colour', status: 'needs_you',
      activeProvider: 'claudeAgent', activeModel: 'model-1', lane: 'unknown', blockedOnMeCount: 1, blockedOnMeSummary: ['Pick a colour'],
      waitingOnOthersCount: 0, waitingOnOthersSummary: [], runningWorkersCount: 0, runningSummary: [], openPrs: [], compactionRisk: false,
      lastActivityAt: at(2), itemCount: 1,
    }]);
    t3.state.next = 'answer lost';
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(status()).toBe('open');
    await inbox.online();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true, askSuperseded: false });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(status()).toBe('done');
    expect(inbox.store.listWorkstreams()).toMatchObject([{ status: 'idle', blockedOnMeCount: 0 }]);
    // The answer to that got lost too.
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(inbox.store.listRecentAudit().filter((entry) => entry.action === 't3_reply').map((entry) => entry.detail)).toEqual(['Use blue']);
  });

  it('leaves a card open for one reply in words while two of its questions wait, also after one was deferred', async () => {
    const { inbox, card, reply, decide, status } = await laptop({ items: [item('Red or blue?', 'Blue'), item('Which day?', 'Monday')] });
    expect(await inbox.post(`/api/cards/${card.id}/decide`, { decisions: [{ index: 0, choice: 'hold', expectedAsk: 'Red or blue?' }],
      clientRequestId: 'd-1', expectedAskMessageId: card.askMessageId })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use Friday', 'r-1')).toMatchObject({ status: 200, keptOpen: true });
    expect(await decide(1, 'd-2')).toMatchObject({ status: 200, ok: true });
    expect(status()).toBe('open');
    expect(await reply('Use red', 'r-2')).toMatchObject({ status: 200, keptOpen: false });
    expect(status()).toBe('done');
  });

  it('closes the card for an answer that T3 took while Dusk was killed', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'no answer';
    const lost = reply('Use blue', 'r-1');
    await vi.waitFor(() => expect(t3.answers()).toEqual(['Use blue']), { timeout: 5000 });
    // The disk as it is at that moment: the answer is on its way, and nothing says that it arrived.
    const dir = folder();
    cpSync(path.dirname(inbox.dbPath), dir, { recursive: true });
    const later = await startInbox(t3, { own: true, dbPath: path.join(dir, path.basename(inbox.dbPath)) });
    const same = { message: 'Use blue', clientRequestId: 'r-1', expectedAskMessageId: card.askMessageId };
    expect(await later.post(`/api/cards/${card.id}/reply`, same)).toMatchObject({ status: 200, ok: true, keptOpen: false });
    expect(later.store.getCardById(card.id)?.status).toBe('done');
    expect(t3.answers()).toEqual(['Use blue']);
    await inbox.close();
    await lost;
  });

  it('waits for the connection to come back, and never sends the same answer another way', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, reply } = await laptop({}, { history: true, cli });
    t3.state.next = 'answer lost';
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await t3.stop();
    await vi.waitFor(async () => expect(await inbox.status()).toBe('compatibility'), { timeout: 5000 });
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    // One that never went out waits too, while the connection may be back in a moment.
    const other = await reply('Use green', 'r-2', { markDone: false });
    expect(other).toMatchObject({ status: 503, repeat: true });
    expect(other.mayHaveArrived).toBeUndefined();
    expect(sent()).toEqual([]);
    // After a minute the command takes what never went out. What did is still looked for in T3.
    vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + 61_000);
    expect(await reply('Use green', 'r-2', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(sent()).toEqual(['Use green']);
    await t3.start();
    await inbox.online();
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use green', 'r-2', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect([t3.answers(), sent()]).toEqual([['Use blue'], ['Use green']]);
  });

  it('is left to the person once this device is turned off in Connections, who can send it again through the command', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, reply } = await laptop({}, { cli });
    t3.state.next = 'command lost';
    await reply('Use blue', 'r-1');
    const turn = (enabled: boolean) => inbox.app.inject({ method: 'PATCH', url: '/api/environments/laptop', payload: { enabled } });
    expect((await turn(false)).statusCode).toBe(200);
    const left = await reply('Use blue', 'r-1');
    expect(left).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(left.repeat).toBeUndefined();
    expect(await reply('Use blue', 'r-1', { confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect(sent()).toEqual(['Use blue']);
    // Back on the connection, it is known which way the answer went.
    await turn(true);
    await inbox.online();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect([t3.answers(), sent()]).toEqual([[], ['Use blue']]);
  });

  it('goes through the t3 command when this device was paired with a code that only reads', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, reply, decide, status } = await laptop({ items: [item('Pick a colour', 'use blue')] }, { cli, scopes: ['orchestration:read'] });
    expect(await reply('Why blue?', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await decide(0, 'd-1')).toMatchObject({ status: 200, ok: true });
    expect(sent()).toHaveLength(2);
    expect([t3.answers(), status()]).toEqual([[], 'done']);
  });

  it('never goes out another way by itself after a try over the connection, only when the person has looked in the thread', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, card, reply, decide } = await laptop({ items: [item('Pick a colour', 'use blue'), item('Pick a size', 'use large')] }, { cli });
    for (const send of [() => reply('Use blue', 'r-1'), () => decide(0, 'd-1')]) {
      t3.state.next = 'command lost';
      await send();
      await inbox.online();
    }
    // The device is paired again with a code that only reads, so new replies go through the command.
    await inbox.close();
    pair(t3, inbox.dbPath, { scopes: ['orchestration:read'] });
    const later = await startInbox(t3, { own: true, dbPath: inbox.dbPath, cli });
    const seen = { expectedAskMessageId: card.askMessageId };
    const same = { ...seen, message: 'Use blue', clientRequestId: 'r-1', markDone: false };
    const decision = { ...seen, decisions: [{ index: 0, choice: 'default', expectedAsk: 'Pick a colour' }], clientRequestId: 'd-1' };
    for (const [route, body] of [['reply', same], ['decide', decision]] as const) {
      const refused = await later.post(`/api/cards/${card.id}/${route}`, body);
      expect(refused).toMatchObject({ status: 502, mayHaveArrived: true });
      expect(refused.repeat).toBeUndefined();
    }
    expect(sent()).toEqual([]);
    expect(await later.post(`/api/cards/${card.id}/reply`, { ...same, confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual([]);
    expect(sent().filter((line) => line === 'Use blue')).toHaveLength(1);
  });

  it('goes through the t3 command when the person has looked in the thread and the connection stays away', async () => {
    const { cli, sent } = command('echo \'{"messageId":"named-by-t3"}\'');
    const { t3, inbox, reply } = await laptop({}, { cli });
    t3.state.next = 'command lost';
    await reply('Use blue', 'r-1');
    await t3.stop();
    await vi.waitFor(async () => expect(await inbox.status()).not.toBe('online'), { timeout: 5000 });
    vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + 61_000);
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(sent()).toEqual([]);
    expect(await reply('Use blue', 'r-1', { confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect(sent()).toEqual(['Use blue']);
  });

  it('closes the card that the disk refused to close, when the same answer comes again, and T3 has it once', async () => {
    const { t3, inbox, card, reply, status } = await laptop();
    vi.spyOn(inbox.store, 'updateCardStatus').mockImplementationOnce(() => { throw new Error('database or disk is full'); });
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 500, repeat: true, mayHaveArrived: true,
      error: 'The agent has it, but this card could not be saved. Send it again to close the card. The agent gets it only once.' });
    expect(status()).toBe('open');
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true, keptOpen: false });
    expect(inbox.store.getCardById(card.id)).toMatchObject({ status: 'done', resolutionNote: 'Use blue' });
    expect(t3.answers()).toHaveLength(1);
  });

  it('closes a draft\'s card for words about the draft that T3 has from the first try, as it does when nothing breaks', async () => {
    const { t3, inbox, reply, status } = await laptop({ kind: 'outbound_draft' });
    t3.state.next = 'answer lost';
    await reply('Make it shorter', 'r-1');
    expect(status()).toBe('open');
    await inbox.online();
    expect(await reply('Make it shorter', 'r-1')).toMatchObject({ status: 200, ok: true, keptOpen: false });
    expect([t3.answers(), status()]).toEqual([['Make it shorter'], 'done']);
  });

  it('leaves the card open when the same ask shows other items than the ones that were answered', async () => {
    const seen = item('Pick a colour', 'use blue');
    const changed = [seen, item('Pick a size', 'use large')];
    const first = await laptop({ items: [seen] });
    const answered = { expectedItems: [{ ask: seen.ask, defaultAction: seen.defaultAction }] };
    first.t3.state.next = 'answer lost';
    await first.reply('Use blue', 'r-1', answered);
    await first.inbox.online();
    first.inbox.store.upsertCard(filed(first.t3, { items: changed }));
    expect(await first.reply('Use blue', 'r-1', answered)).toMatchObject({ status: 200, ok: true, keptOpen: true, askSuperseded: true });
    // The reader finds the answer in T3 a little later. That does not close the card either.
    const [receipt] = first.inbox.store.getRecentDispatchedReplies(null, 'thread-1').get('thread-1')!;
    first.inbox.store.resolveDispatchedReply(receipt.id);
    expect(first.status()).toBe('open');

    // A decision is for the item it was made on.
    const second = await laptop({ items: [seen] });
    second.t3.state.next = 'answer lost';
    await second.decide(0, 'd-1');
    await second.inbox.online();
    second.inbox.store.upsertCard(filed(second.t3, { items: [item('Pick a font', 'use sans')] }));
    expect(await second.decide(0, 'd-1')).toMatchObject({ status: 200, ok: true, keptOpen: true });
    expect(second.status()).toBe('open');
    expect([first.t3.answers(), second.t3.answers()].map((said) => said.length)).toEqual([1, 1]);
  });

  it('looks for the first try of a decision when T3 has asked something of its own since', async () => {
    const { t3, inbox, card, decide } = await laptop({ items: [item('Pick a colour', 'use blue')] });
    t3.state.next = 'answer lost';
    await decide(0, 'd-1');
    await inbox.online();
    const now = inbox.store.getCardById(card.id)!;
    inbox.store.updateCardMetadata(card.id, { ...now.metadata, t3RuntimeRequest: { turnItemId: 'item-1', type: 'approval_request', label: 'Run it', status: 'waiting' } });
    expect(await decide(0, 'd-1')).toMatchObject({ status: 200, ok: true });
    const fresh = await decide(0, 'd-2');
    expect(fresh).toMatchObject({ status: 409, dispatchFailedBeforeDelivery: true });
    expect(fresh.mayHaveArrived).toBeUndefined();
    expect(t3.answers()).toHaveLength(1);
  });

  it('finds an answer again that went out with a lane before the kit went, and sends it no second time without one', async () => {
    const kit = folder();
    const { t3, inbox, card } = await laptop({ items: [item('Pick a colour', 'use blue')] }, { kit });
    const same = { expectedAskMessageId: card.askMessageId, lane: 'max' };
    const tries = [
      ['reply', { ...same, message: 'Why blue?', clientRequestId: 'r-1', markDone: false }],
      ['decide', { ...same, decisions: [{ index: 0, choice: 'default', expectedAsk: 'Pick a colour' }], clientRequestId: 'd-1' }],
    ] as const;
    for (const [route, body] of tries) {
      t3.state.next = 'answer lost';
      expect(await inbox.post(`/api/cards/${card.id}/${route}`, body)).toMatchObject({ status: 503, mayHaveArrived: true });
      await inbox.online();
    }
    rmSync(kit, { recursive: true });
    for (const [route, body] of tries) {
      expect(await inbox.post(`/api/cards/${card.id}/${route}`, body)).toMatchObject({ status: 200, ok: true });
    }
    expect(t3.answers()).toEqual([expect.stringMatching(/^max lane\n\nWhy blue\?$/), expect.stringMatching(/^max lane\n\n.*use blue/s)]);
  });

  it('leaves the lane out of a second try once the kit went, and knows that one by its new words', async () => {
    const kit = folder();
    const { t3, inbox, card } = await laptop({ items: [item('Pick a colour', 'use blue')] }, { kit });
    const same = { expectedAskMessageId: card.askMessageId, lane: 'max' };
    for (const [route, body] of [
      ['reply', { ...same, message: 'Why blue?', clientRequestId: 'r-1', markDone: false }],
      ['decide', { ...same, decisions: [{ index: 0, choice: 'default', expectedAsk: 'Pick a colour' }], clientRequestId: 'd-1' }],
    ] as const) {
      mkdirSync(kit, { recursive: true });
      t3.state.next = 'command lost';
      expect(await inbox.post(`/api/cards/${card.id}/${route}`, body)).toMatchObject({ status: 503, mayHaveArrived: true });
      await inbox.online();
      rmSync(kit, { recursive: true });
      expect(await inbox.post(`/api/cards/${card.id}/${route}`, body)).toMatchObject({ status: 200, ok: true });
    }
    expect(t3.answers()).toEqual(['Why blue?', expect.stringMatching(/^(?!max lane).*use blue/s)]);
    const known = inbox.store.getRecentDispatchedReplies(null, 'thread-1').get('thread-1')!.map((one) => one.messageHash);
    expect(known.sort()).toEqual(t3.answers().map(hashReplyText).sort());
  });

  it('knows such a second try by its new words on a card of a linked computer too', async () => {
    const kit = folder();
    const t3 = await fakeT3('studio', 'Pick a colour');
    const inbox = await startInbox(t3, { kit });
    await inbox.shows('Pick a colour');
    const card = inbox.store.getCardByAsk('@studio/thread-1', t3.askId)!;
    const reply = () => inbox.post(`/api/cards/${encodeURIComponent(card.id)}/reply`, {
      message: 'Use blue', lane: 'max', clientRequestId: 'r-1', expectedAskMessageId: card.askMessageId });
    t3.state.next = 'command lost';
    expect(await reply()).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    rmSync(kit, { recursive: true });
    expect(await reply()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    const known = inbox.store.getRecentDispatchedReplies(null, card.threadId!).get(card.threadId!);
    expect(known).toMatchObject([{ messageHash: hashReplyText('Use blue') }]);
  });

  it('writes down what a confirmed draft is called in T3 before it goes out, and leaves it to the person when no answer comes', async () => {
    const { t3, inbox, reply } = await laptop();
    t3.state.next = 'answer lost';
    const unclear = await reply('Confirmed sent.', 'c-1', { confirmSent: true });
    expect(unclear).toMatchObject({ status: 504, mayHaveArrived: true });
    expect(unclear.repeat).toBeUndefined();
    const [receipt] = inbox.store.getRecentDispatchedReplies(null, 'thread-1').get('thread-1')!;
    expect([receipt.messageId]).toEqual(t3.answerIds());
  });

  it('says that the answer arrived when the card has closed or shows another ask since', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'answer lost';
    await reply('Use blue', 'r-1');
    await inbox.online();
    // The agent asks the same again in a new message, so the card stays the same one.
    const again = t3.agent(NEEDS('Pick a colour'));
    inbox.store.upsertCard(filed(t3, { askMessageId: again, fingerprint: card.fingerprint, askCreatedAt: at(9) }));
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true, askSuperseded: true });
    expect(inbox.store.getCardById(card.id)).toMatchObject({ status: 'open', askMessageId: again });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('sends it when T3 never got it, also after Dusk was restarted', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'command lost';
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.close();
    const later = await startInbox(t3, { own: true, dbPath: inbox.dbPath });
    const same = { message: 'Use blue', clientRequestId: 'r-1', expectedAskMessageId: card.askMessageId };
    expect(await later.post(`/api/cards/${card.id}/reply`, same)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(later.store.getCardById(card.id)?.status).toBe('done');
  });

  const ANSWERS = [
    ['in words', 'reply', { message: 'Use blue', clientRequestId: 'r-1' }],
    ['by a button', 'decide', { decisions: [{ index: 0, choice: 'default', expectedAsk: 'Pick a colour' }], clientRequestId: 'd-1' }],
    ['with the default', 'take-default', {}],
  ] as const;
  const COLOUR = { items: [item('Pick a colour', 'blue')], recommendedDefault: '1. blue', reversibleDefault: true };

  it.each(ANSWERS)('is found again after an update, when the version before it had sent the answer %s', async (_how, way, payload) => {
    for (const next of ['answer lost', 'command lost'] as const) {
      const { t3, inbox, card } = await laptop(COLOUR);
      const send = (one: typeof inbox) => one.post(`/api/cards/${card.id}/${way}`, { ...payload, expectedAskMessageId: card.askMessageId });
      older.is = true;
      t3.state.next = next;
      expect(await send(inbox)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
      const [{ replyId }] = inbox.store.getRecentDispatchedReplies(null, 'thread-1').get('thread-1')!;
      expect(askOfReply(replyId!, [card.askMessageId])).toBeUndefined();
      await inbox.close();
      older.is = false;
      const later = await startInbox(t3, { own: true, dbPath: inbox.dbPath });
      expect(await send(later)).toMatchObject({ status: 200, ok: true, askSuperseded: false });
      expect(later.store.getCardById(card.id)?.status).toBe('done');
      expect(await send(later)).toMatchObject({ status: 200, ok: true });
      expect([t3.answers().length, t3.answerIds()]).toEqual([1, [replyId]]);
      expect(later.store.getRecentDispatchedReplies(null, 'thread-1').get('thread-1')).toHaveLength(1);
    }
  });

  it('is found again after an update also when the card shows another ask by then', async () => {
    const { t3, inbox, card, reply } = await laptop();
    older.is = true;
    t3.state.next = 'answer lost';
    await reply('Use blue', 'r-1');
    await inbox.online();
    older.is = false;
    const again = t3.agent(NEEDS('Pick a colour'));
    inbox.store.upsertCard(filed(t3, { askMessageId: again, fingerprint: card.fingerprint, askCreatedAt: at(9) }));
    // A page that says nothing of the ask it saw.
    expect(await reply('Use blue', 'r-1', { expectedAskMessageId: undefined })).toMatchObject({ status: 200, ok: true, askSuperseded: true });
    expect(inbox.store.getCardById(card.id)).toMatchObject({ status: 'open', askMessageId: again });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it.each(['approved_sent', 'request_revision'])('is found again after an update also when it is a note about a draft: %s', async (action) => {
    for (const next of ['answer lost', 'command lost'] as const) {
      const t3 = await fakeT3('studio', '', `**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, the new header is live.\n\n${NEEDS('Send it')}`);
      const presses = async (inbox: Inbox) => {
        const draft = () => inbox.store.listComms().find(({ direction }) => direction === 'outbound_draft');
        await vi.waitFor(() => expect(draft()).toBeTruthy(), { timeout: 5000 });
        return inbox.post(`/api/comms/${draft()!.id}/action`, { action, revisionNote: 'Say Tuesday', clientRequestId: 'c-1' });
      };
      const inbox = await startInbox(t3, { rule: at(0) });
      older.is = true;
      t3.state.next = next;
      expect(await presses(inbox)).toMatchObject({ status: 504 });
      const [{ replyId }] = inbox.store.getRecentDispatchedReplies(null, '@studio/thread-1').get('@studio/thread-1')!;
      expect(askOfReply(replyId!, [t3.askId])).toBeUndefined();
      await inbox.close();
      older.is = false;
      expect(await presses(await startInbox(t3, { dbPath: inbox.dbPath }))).toMatchObject({ status: 200, ok: true });
      expect(t3.answerIds()).toEqual([replyId]);
    }
  });

  it.each(ANSWERS)('says in its ID in T3 which ask it is for: %s', async (_how, way, payload) => {
    for (const expectedAskMessageId of [true, false]) {
      const { t3, inbox, card } = await laptop(COLOUR);
      expect(await inbox.post(`/api/cards/${card.id}/${way}`, { ...payload, ...(expectedAskMessageId ? { expectedAskMessageId: card.askMessageId } : {}) }))
        .toMatchObject({ status: 200, ok: true });
      expect(t3.answerIds().map((id) => askOfReply(id, ['another', card.askMessageId]))).toEqual([t3.askId]);
    }
  });

  it('takes a second press of a default for the first one', async () => {
    const { t3, inbox, card, status } = await laptop({
      items: [item('Pick a colour', 'blue'), item('Pick a size', 'large')], recommendedDefault: '1. blue | 2. large', reversibleDefault: true });
    const take = () => inbox.post(`/api/cards/${card.id}/take-default`, { expectedAskMessageId: card.askMessageId });
    expect(await take()).toMatchObject({ status: 200, ok: true });
    expect(status()).toBe('done');
    expect(await take()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  it('closes the card in the words of a default that T3 has from the first try, also when no message names its ask', async () => {
    for (const over of [{}, { askMessageId: null }]) {
      const { t3, inbox, card } = await laptop({ recommendedDefault: 'use blue', reversibleDefault: true, ...over });
      const take = () => inbox.post(`/api/cards/${card.id}/take-default`, { expectedAskMessageId: card.askMessageId ?? null });
      t3.state.next = 'answer lost';
      expect(await take()).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
      await inbox.online();
      expect(await take()).toMatchObject({ status: 200, ok: true });
      expect(t3.answers()).toHaveLength(1);
      expect(inbox.store.getCardById(card.id)).toMatchObject({ status: 'done', resolutionNote: 'default: use blue' });
    }
  });

  it('sends a default again once the person has asked something back since', async () => {
    const { t3, inbox, card, reply, status } = await laptop({ recommendedDefault: 'use blue', reversibleDefault: true });
    const take = () => inbox.post(`/api/cards/${card.id}/take-default`, { expectedAskMessageId: card.askMessageId });
    expect(await take()).toMatchObject({ status: 200, ok: true });
    await inbox.post(`/api/cards/${card.id}/status`, { status: 'open' });
    expect(await reply('Hold on, what does that cost?', 'r-1')).toMatchObject({ status: 200, ok: true, keptOpen: true });
    expect(await take()).toMatchObject({ status: 200, ok: true });
    expect(await take()).toMatchObject({ status: 200, ok: true });
    const word = 'Go with your default: use blue';
    expect(t3.answers()).toEqual([word, 'Hold on, what does that cost?', word]);
    expect(status()).toBe('done');
  });

  it('sends a default once when Dusk was killed before it had noted what it sends', async () => {
    const { t3, inbox, card } = await laptop({ recommendedDefault: 'use blue', reversibleDefault: true });
    const take = (one: typeof inbox) => one.post(`/api/cards/${card.id}/take-default`, { expectedAskMessageId: card.askMessageId });
    const dir = folder();
    // The disk as it is when the default is about to be noted. After that moment this Dusk does nothing more.
    vi.spyOn(inbox.store, 'recordDispatchedReply').mockImplementationOnce(() => {
      cpSync(path.dirname(inbox.dbPath), dir, { recursive: true });
      throw new Error('killed');
    });
    await take(inbox);
    expect(t3.answers()).toEqual([]);
    const later = await startInbox(t3, { own: true, dbPath: path.join(dir, path.basename(inbox.dbPath)) });
    expect(await take(later)).toMatchObject({ status: 200, ok: true });
    expect(await take(later)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Go with your default: use blue']);
    expect(later.store.getCardById(card.id)?.status).toBe('done');
  });

  it('says that a default may have arrived when nobody knows, and sends it again once the person has looked in the thread', async () => {
    const { cli, sent } = command('echo "socket hang up" >&2; exit 1');
    const { t3, inbox, card, status } = await laptop({ recommendedDefault: 'use blue', reversibleDefault: true }, { cli, scopes: ['orchestration:read'] });
    const take = (more: object = {}) => inbox.post(`/api/cards/${card.id}/take-default`, { expectedAskMessageId: card.askMessageId, ...more });
    expect(await take()).toMatchObject({ status: 502, mayHaveArrived: true });
    const again = await take();
    expect(again).toMatchObject({ status: 409, mayHaveArrived: true, error: expect.stringContaining('may already have reached the agent') });
    expect(again.repeat).toBeUndefined();
    expect(sent()).toHaveLength(1);
    writeFileSync(cli, '#!/bin/sh\necho \'{"messageId":"named-by-t3"}\'\n');
    expect(await take({ confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect(status()).toBe('done');
    expect(await take()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual([]);
  });

  it('takes no default that changed while T3 was asked about the first try', async () => {
    for (const [next, answer, said] of [
      ['command lost', { status: 409, mayHaveArrived: true, error: expect.stringContaining('This question changed') }, []],
      ['answer lost', { status: 200, ok: true, askSuperseded: true }, ['Go with your default: use blue']],
    ] as const) {
      const { t3, inbox, card, status } = await laptop({ recommendedDefault: 'use blue', reversibleDefault: true });
      const take = () => inbox.post(`/api/cards/${card.id}/take-default`, { expectedAskMessageId: card.askMessageId });
      t3.state.next = next;
      expect(await take()).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
      await inbox.online();
      const holds = T3HostAdapter.prototype.holds;
      vi.spyOn(T3HostAdapter.prototype, 'holds').mockImplementationOnce(function (this: T3HostAdapter, ...args) {
        inbox.store.upsertCard(filed(t3, { title: 'Pick a size', threadTitle: 'Header colour', recommendedDefault: 'use green', reversibleDefault: true }));
        return holds.apply(this, args);
      });
      expect(await take()).toMatchObject(answer);
      expect([t3.answers(), status()]).toEqual([said, 'open']);
      // The default was taken for the ask before, so the entry does not name the one the card shows now.
      expect(inbox.store.listRecentAudit().map(({ summary }) => summary)).toEqual(said.map(() => 'Replied to Header colour'));
    }
  });

  it('says that it may have arrived when the ask moved on before it could go out again, because a slow T3 can still write it', async () => {
    const { t3, inbox, card, reply } = await laptop();
    t3.state.next = 'slow';
    await reply('Use blue', 'r-1');
    await inbox.online();
    const again = t3.agent(NEEDS('Pick a colour'));
    inbox.store.upsertCard(filed(t3, { askMessageId: again, fingerprint: card.fingerprint, askCreatedAt: at(9) }));
    const moved = await reply('Use blue', 'r-1');
    expect(moved).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(moved.repeat).toBeUndefined();
    expect(t3.answers()).toEqual([]);
    t3.finish();
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('says that it may have arrived when T3 refuses it the second time, because a slow T3 can still write the first', async () => {
    const { t3, inbox, reply, decide } = await laptop({ items: [item('Pick a colour', 'use blue')] });
    for (const send of [() => reply('Use blue', 'r-1'), () => decide(0, 'd-1')]) {
      t3.state.next = 'slow';
      await send();
      await inbox.online();
      t3.state.next = 'refused';
      const refused = await send();
      expect(refused).toMatchObject({ status: 502, mayHaveArrived: true, dispatchFailedBeforeDelivery: false });
      expect(refused.repeat).toBeUndefined();
    }
  });

  it('asks for the same answer again while T3 is off, and does not know yet whether an earlier try arrived', async () => {
    const { t3, inbox, reply } = await laptop();
    t3.state.next = 'answer lost';
    await reply('Use blue', 'r-1');
    await t3.stop();
    await vi.waitFor(async () => expect((await inbox.app.inject('/api/environments')).json().environments[0].status).not.toBe('online'), { timeout: 5000 });
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    // One that never went out.
    const other = await reply('Use green', 'r-2');
    expect(other).toMatchObject({ status: 503, repeat: true, dispatchFailedBeforeDelivery: true, error: 'T3 is not answering right now.' });
    expect(other.mayHaveArrived).toBeUndefined();
    await t3.start();
    await inbox.online();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('marks what was answered when the connection broke during one of two decisions, and sends neither twice', async () => {
    const { t3, inbox, decide, status } = await laptop({ items: [item('Pick a colour', 'use blue'), item('Pick a size', 'use large')] });
    t3.state.next = 'answer lost';
    expect(await decide(0, 'd-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await decide(0, 'd-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
    expect(status()).toBe('open');
    // The person answers the second one. The first is marked, so this closes the card.
    expect(await decide(1, 'd-2')).toMatchObject({ status: 200, ok: true });
    expect(status()).toBe('done');
    expect(await decide(1, 'd-2')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(2);
  });

  it('never says that other words were sent because they came under a known ID', async () => {
    const { t3, inbox, card, reply } = await laptop();
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, keptOpen: true });
    const other = await reply('Use green', 'r-1', { markDone: false });
    expect(other).toMatchObject({ status: 409 });
    expect(other.repeat).toBeUndefined();
    expect(t3.answers()).toEqual(['Use blue']);
    expect(inbox.store.getCardById(card.id)?.status).toBe('open');
  });

  it.each([
    ['a question back', { message: 'What does that cost?' }, 'reply', 'Pick a colour'],
    ['an answer to one of two items', { decisions: [{ index: 0, choice: 'default', expectedAsk: 'Pick a colour' }] }, 'decide', 'Pick a size'],
  ])('leaves the ask open for the link to this device too after %s, which keeps the card once its history cannot be read', async (_what, body, route, waits) => {
    const { t3, inbox, card } = await laptop({}, {
      text: 'Ready for you.\n\nNEEDS YOU\nNeeds operator:\n1. Pick a colour\n2. Pick a size\nDefault:\n1. use blue\n2. use large',
    });
    expect(await inbox.post(`/api/cards/${card.id}/${route}`, { ...body, clientRequestId: 'r-1' })).toMatchObject({ status: 200, ok: true });
    await later();
    await inbox.close();
    const next = await startInbox(t3, { own: true, reads: false, dbPath: inbox.dbPath });
    next.store.db.prepare('UPDATE environment_asks SET card_due = 1').run();
    t3.agent('Nothing at all.');
    await next.shows(waits);
    expect(next.store.getCardById(card.id)?.status).toBe('open');
  });

  it('answers a second window that sends to the same card at the same moment with: again in a moment', async () => {
    const { t3, reply } = await laptop();
    const [first, second] = await Promise.all([reply('Use blue', 'r-1'), reply('Use blue', 'r-1')]);
    expect(first).toMatchObject({ status: 200 });
    expect(second).toMatchObject({ status: 409, repeat: true });
    expect(second.mayHaveArrived).toBeUndefined();
    expect(await reply('Use blue', 'r-1')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });
});

describe('An answer through the t3 command', () => {
  /** A device that is not paired with its T3, whose `t3` command does what the script says. */
  async function unpaired(script: string) {
    const t3 = await fakeT3('studio', 'Pick a colour');
    const { cli, sent } = command(script);
    const inbox = await startInbox(t3, { cli });
    const { card } = inbox.store.upsertCard(filed(t3));
    const reply = (message: string, clientRequestId: string, more: object = {}) =>
      inbox.post(`/api/cards/${card.id}/reply`, { message, clientRequestId, expectedAskMessageId: card.askMessageId, ...more });
    return { reply, sent };
  }

  it('goes out once, and never passes for other words that come under its ID', async () => {
    const { reply, sent } = await unpaired('echo \'{"messageId":"named-by-t3"}\'');
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use blue', 'r-1', { markDone: false })).toMatchObject({ status: 200, ok: true });
    expect(await reply('Use green', 'r-1', { markDone: false })).toMatchObject({ status: 409 });
    expect(sent()).toEqual(['Use blue']);
  });

  it('goes out again by itself while T3 is not running', async () => {
    const { reply } = await unpaired('echo "failed to connect: ECONNREFUSED" >&2; exit 1');
    const off = await reply('Use blue', 'r-1');
    expect(off).toMatchObject({ status: 503, repeat: true, dispatchFailedBeforeDelivery: true });
    expect(off.mayHaveArrived).toBeUndefined();
  });

  it('is left to the person when T3 may have it, because the command names no message', async () => {
    const { reply } = await unpaired('echo "socket hang up" >&2; exit 1');
    const unclear = await reply('Use blue', 'r-1');
    expect(unclear).toMatchObject({ status: 502, mayHaveArrived: true });
    expect(unclear.repeat).toBeUndefined();
    const again = await reply('Use blue', 'r-1');
    expect(again).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(again.repeat).toBeUndefined();
  });
});

describe('Which message in T3 is ours', () => {
  const receipt = (messageId: string | null) => ({
    id: 'dr-1', cardId: 'card-1', askMessageId: 'ask-1', clientRequestId: 'r-1', resolveOnEcho: true,
    messageHash: '', messageId, createdAtMs: start,
  });
  const turn = (message_id: string, created_by: string) => ({ message_id, role: 'user', created_by, created_at: at(1), text: 'OK' });

  it('gives every try of a reply the same IDs, and other words, another card or another request other ones', () => {
    const ids = replyIds('reply', 'card-1', 'r-1', 'OK', '');
    expect(replyIds('reply', 'card-1', 'r-1', 'OK', '')).toEqual(ids);
    const others = [replyIds('reply', 'card-1', 'r-1', 'No', ''), replyIds('reply', 'card-2', 'r-1', 'OK', ''),
      replyIds('reply', 'card-1', 'r-2', 'OK', ''), replyIds('decide', 'card-1', 'r-1', 'OK', '')];
    const all = [ids, ...others].flatMap(({ commandId, messageId }) => [commandId, messageId]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('names its ask in the ID of the message alone, and no ID that T3 makes does so', () => {
    const ids = replyIds('reply', 'card-1', 'r-1', 'OK', '');
    const named = forAsk(ids, 'ask-1');
    expect(named.commandId).toBe(ids.commandId);
    expect(named.messageId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-b[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect([isSameReply(named.messageId, ids.messageId), isSameReply(named.messageId, forAsk(replyIds('reply', 'card-1', 'r-2', 'OK', ''), 'ask-1').messageId)])
      .toEqual([true, false]);
    expect(askOfReply(named.messageId, ['ask-2', null, 'ask-1'])).toBe('ask-1');
    expect(askOfReply(named.messageId, ['ask-2', null])).toBeNull();
    // An answer from the version before this one, and what T3 calls a message that somebody types there.
    for (const id of [ids.messageId, named.messageId.slice(0, 14) + '4' + named.messageId.slice(15), 'm-1']) expect(askOfReply(id, ['ask-1'])).toBeUndefined();
  });

  it('never takes words the person typed in T3 for a reply of ours that says the same', () => {
    const unnamed = { ...receipt(null), messageHash: hashReplyText('OK') };
    // The `t3` command writes as an agent. What a person types in T3 is theirs.
    expect(matchDispatchedReplies([turn('typed', 'user')], [unnamed], false).size).toBe(0);
    expect(matchDispatchedReplies([turn('sent', 'agent')], [unnamed], false).get(0)?.id).toBe('dr-1');
    // Over the connection the reply has an ID of ours, and only that counts.
    const named = { ...receipt('ours'), messageHash: hashReplyText('OK') };
    expect(matchDispatchedReplies([turn('typed', 'user'), turn('ours', 'user')], [named], false).get(1)?.id).toBe('dr-1');
    expect(matchDispatchedReplies([turn('typed', 'user')], [named], false).size).toBe(0);
  });
});
