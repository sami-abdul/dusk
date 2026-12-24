import { randomUUID } from 'node:crypto';
import { askTextHash, sha256Hex } from '@dusk/shared/decisions';
import { asCollectedText } from '@dusk/shared/long-text';
import { isStateChanges, stateName, withChanges } from '@dusk/shared/state-changes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIGNED_OUT } from '../access/asker.js';
import { SignIns } from '../access/sign-ins.js';
import type { Asked } from '../access/where-from.js';
import { readableText } from '../long-texts.js';
import { extractValidAnsweredDecisions } from '../services/decisions.js';
import { T3HostAdapter } from '../t3-host/adapter.js';
import { closedIn, emptyEvidence, inOrder, noteHuman, noteWindow, OUT_OF_SIGHT, type Aside } from '../t3-host/asks.js';
import type { DashboardSnapshot, InboxCard } from '../types.js';
import { at, cleanUp, command, fakeT3, later, NEEDS, pair, startInbox, type FakeT3, type Inbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

const THREAD = '@studio/thread-1';
/** The card that shows an ask of the thread, whatever became of it. */
const cardOf = (t3: FakeT3, inbox: Inbox, ask = t3.askId): InboxCard =>
  inbox.store.getCardByAsk(t3.id === 'studio' ? THREAD : 'thread-1', ask)!;
const send = (inbox: Inbox, card: InboxCard, route: 'reply' | 'decide' | 'take-default', body: object) =>
  inbox.post(`/api/cards/${encodeURIComponent(card.id)}/${route}`, { expectedAskMessageId: card.askMessageId, ...body });
/** An answer to an ask, as the page sends it. The same `requestId` is the same answer. */
const answer = (t3: FakeT3, inbox: Inbox, message: string, requestId: string = randomUUID(), ask = t3.askId, more: object = {}) =>
  send(inbox, cardOf(t3, inbox, ask), 'reply', { message, clientRequestId: requestId, ...more });

/** Dusk, linked to Studio, where one thread asks for something. */
async function studio(options: Parameters<typeof startInbox>[1] = {}, text?: string, ask = 'Pick a colour') {
  const t3 = await fakeT3('studio', ask, text);
  const inbox = await startInbox(t3, options);
  await inbox.shows(ask);
  return { t3, inbox };
}
/** Waits until Dusk has seen in T3 whatever it sent there without answering. */
const seen = (inbox: Inbox) => vi.waitFor(() =>
  expect(inbox.store.repliesLeavingAskOpen(THREAD).map((one) => one.writtenAt)).not.toContain(null), { timeout: 5000 });
const THREE = ['Three things are yours.', '', 'NEEDS YOU', 'Needs operator: 1. Pick a colour 2. Pick a size 3. Pick a font',
  'Default: 1. use blue 2. use large 3. use sans'].join('\n');
const PLAN = 'Hello Dana, here is the full plan for Friday.';
const DRAFT = `**Draft for Dana Reyes, Email**\n\n${PLAN}\n\nNEEDS YOU\nNeeds operator: Send the email to Dana Reyes\nDefault: hold it`;

describe('An answer to another machine is one message in its T3', () => {
  it('sends the same answer again when T3 took it and the connection broke before it said so, and T3 has it once', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true, askSuperseded: false });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', resolutionNote: 'Use blue' });
    // Once more, as a second window would.
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(inbox.store.listRecentAudit().filter((entry) => entry.action === 't3_reply').map((entry) => entry.detail)).toEqual(['Use blue']);
  });

  it('says that the answer arrived when the agent has asked something new since', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    await inbox.online();
    const next = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(await inbox.linked()).toEqual(['Pick a size']);
    // The new question takes an answer of its own.
    expect(await answer(t3, inbox, 'Large', randomUUID(), next)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue', 'Large']);
  });

  it('finds the answer when the thread has gone on far past it', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    t3.goesOn();
    t3.otherAgent('A note from the agent of another thread.');
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue', 'A note from the agent of another thread.']);
  });

  it('sends it when T3 never got it, and says that it may have arrived when the ask moved on before that', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'command lost';
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);

    const next = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    const second = randomUUID();
    t3.state.next = 'command lost';
    await answer(t3, inbox, 'Large', second, next);
    await inbox.online();
    t3.agent(NEEDS('Pick a font'));
    await inbox.shows('Pick a font');
    const moved = await answer(t3, inbox, 'Large', second, next);
    expect(moved).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(moved.repeat).toBeUndefined();
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('is left to the person once the machine is turned off in Connections, until it is turned on again', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    expect((await inbox.turn(false)).statusCode).toBe(200);
    const left = await answer(t3, inbox, 'Use blue', requestId);
    expect(left).toMatchObject({ status: 409, mayHaveArrived: true, error: 'Studio is turned off in Connections. Turn it on there, then send again.' });
    expect(left.repeat).toBeUndefined();
    await inbox.turn(true);
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('still knows the answer after Dusk was restarted', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    await inbox.close();
    const again = await startInbox(t3, { dbPath: inbox.dbPath });
    expect(await answer(t3, again, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('says that nobody knows when it fails after T3 took the answer, and closes the card once it is sent again', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    const update = inbox.store.updateCardStatus.bind(inbox.store);
    let full = true;
    vi.spyOn(inbox.store, 'updateCardStatus').mockImplementation((id, status, options) => {
      if (full && options?.resolutionNote === 'Use blue') throw new Error('database or disk is full');
      return update(id, status, options);
    });
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({
      status: 500, repeat: true, mayHaveArrived: true, error: 'Something went wrong here before the result was saved.' });
    full = false;
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
    expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', resolutionNote: 'Use blue' });
  });

  it('marks an answered item when the same request comes again after the disk refused that, and sends nothing more', async () => {
    const { t3, inbox } = await studio({}, THREE);
    const card = cardOf(t3, inbox);
    const update = inbox.store.updateCardMetadata.bind(inbox.store);
    let full = true;
    vi.spyOn(inbox.store, 'updateCardMetadata').mockImplementation((id, metadata) => {
      if (full && metadata.answeredDecisions) throw new Error('database or disk is full');
      return update(id, metadata);
    });
    const decide = () => send(inbox, card, 'decide', { decisions: [{ index: 0, choice: 'default', expectedAsk: card.items[0].ask }], clientRequestId: 'd-1' });
    expect(await decide()).toMatchObject({ status: 500, repeat: true, mayHaveArrived: true });
    full = false;
    expect(await decide()).toMatchObject({ status: 200, ok: true, allResolved: false, askSuperseded: false });
    expect(Object.keys(extractValidAnsweredDecisions(cardOf(t3, inbox)))).toEqual(['0']);
    expect(await decide()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  it('never asks for the same answer again when nothing names it', async () => {
    const { t3, inbox } = await studio();
    vi.spyOn(inbox.store, 'updateCardStatus').mockImplementation(() => { throw new Error('database or disk is full'); });
    const failed = await send(inbox, cardOf(t3, inbox), 'reply', { message: 'Use blue' });
    expect(failed).toMatchObject({ status: 500, mayHaveArrived: true });
    expect(failed.repeat).toBeUndefined();
  });

  it('never says that other words were sent because they came under a known ID', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200 });
    expect(await answer(t3, inbox, 'Use green', requestId)).toMatchObject({ status: 409 });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('stops on what T3 refuses, and goes out when it is sent again', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'refused';
    const refused = await answer(t3, inbox, 'Use blue', requestId);
    expect(refused).toMatchObject({ status: 502, dispatchFailedBeforeDelivery: true });
    expect([refused.repeat, refused.mayHaveArrived]).toEqual([undefined, undefined]);
    expect(cardOf(t3, inbox).status).toBe('open');
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('says that nobody can tell when T3 does not show the thread any more, and does not ask again and again', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    t3.state.next = 'answer lost';
    await answer(t3, inbox, 'Use blue', requestId);
    await t3.stop();
    // Until T3 can be asked, it may change.
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await t3.start();
    await inbox.online();
    t3.state.gone = true;
    const gone = await answer(t3, inbox, 'Use blue', requestId);
    expect(gone).toMatchObject({ status: 502, mayHaveArrived: true });
    expect(gone.repeat).toBeUndefined();
  });

  it('has one message for a default, however often and in however many windows it is taken', async () => {
    const { t3, inbox } = await studio({}, THREE);
    const card = cardOf(t3, inbox);
    const take = () => send(inbox, card, 'take-default', {});
    t3.state.next = 'answer lost';
    expect(await take()).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    const [first, second] = await Promise.all([take(), take()]);
    expect(first).toMatchObject({ status: 200, ok: true });
    expect(second).toMatchObject({ status: 409, repeat: true });
    expect(await take()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
    expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', resolutionNote: expect.stringMatching(/^default: /) });
    // The same question asked again is another ask, and takes a default of its own.
    const again = t3.agent(THREE);
    await inbox.shows('Pick a colour');
    expect(await send(inbox, cardOf(t3, inbox, again), 'take-default', {})).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(2);
  });

  it.each([['T3 tells of it a moment later', false], ['T3 tells of it at once', true]])(
    'takes a second press of a default for the first one when %s', async (_when, tellsAtOnce) => {
      const { t3, inbox } = await studio({}, THREE);
      t3.state.tellsAtOnce = tellsAtOnce;
      const card = cardOf(t3, inbox);
      const take = () => send(inbox, card, 'take-default', {});
      expect(await take()).toMatchObject({ status: 200, ok: true });
      expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', resolutionNote: expect.stringMatching(/^default: /) });
      expect(await take()).toMatchObject({ status: 200, ok: true });
      await later();
      expect(await take()).toMatchObject({ status: 200, ok: true });
      expect(t3.answers()).toHaveLength(1);
    });

  it('has one message for a draft that is confirmed in two windows, and it names the draft', async () => {
    const { t3, inbox } = await studio({}, DRAFT, 'Send the email to Dana Reyes');
    const card = cardOf(t3, inbox);
    expect(card).toMatchObject({ kind: 'outbound_draft', metadata: { draftContact: 'Dana Reyes', draftChannel: 'Email', draftBody: PLAN } });
    t3.agent('I wait for your word.');
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBe(1), { timeout: 5000 });
    const confirm = () => send(inbox, card, 'reply', { message: 'Confirmed sent.', confirmSent: true, clientRequestId: randomUUID() });
    t3.state.next = 'command lost';
    expect(await confirm()).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    t3.state.next = 'answer lost';
    expect(await confirm()).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await confirm()).toMatchObject({ status: 200, ok: true });
    expect(await confirm()).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual([`Sent message to Dana Reyes. This is about your Email draft that reads "${PLAN}".`]);
    expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', resolutionNote: 'Confirmed sent.' });
  });

  it('confirms no draft that changed while T3 was asked about the first try', async () => {
    const { t3, inbox } = await studio({}, DRAFT, 'Send the email to Dana Reyes');
    const card = cardOf(t3, inbox);
    const confirm = () => send(inbox, card, 'reply', { message: 'Confirmed sent.', confirmSent: true, clientRequestId: randomUUID() });
    t3.state.next = 'command lost';
    expect(await confirm()).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    const holds = T3HostAdapter.prototype.holds;
    vi.spyOn(T3HostAdapter.prototype, 'holds').mockImplementationOnce(function (this: T3HostAdapter, ...args) {
      inbox.store.updateCardMetadata(card.id, { ...card.metadata, draftBody: 'Hello Dana, the plan is off.' });
      return holds.apply(this, args);
    });
    expect(await confirm()).toMatchObject({ status: 409, mayHaveArrived: true, error: expect.stringContaining('changed') });
    expect([t3.answers(), cardOf(t3, inbox).status]).toEqual([[], 'open']);
  });

  it('is not sent over the link for a draft that Comms keeps too, which has a way and a record of its own', async () => {
    const t3 = await fakeT3('laptop', 'Send the email to Dana Reyes', DRAFT);
    const inbox = await startInbox(t3, { own: true, reads: false });
    inbox.store.db.prepare('UPDATE environment_asks SET card_due = 1').run();
    t3.update();
    await inbox.shows('Send the email to Dana Reyes');
    const card = cardOf(t3, inbox);
    inbox.store.updateCardMetadata(card.id, { ...card.metadata, draftId: 'draft-1' });
    const confirmed = await send(inbox, card, 'reply', { message: 'Confirmed sent.', confirmSent: true, clientRequestId: randomUUID() });
    expect(confirmed).toMatchObject({ status: 503, error: expect.stringContaining('Nothing was sent') });
    expect([t3.answers(), cardOf(t3, inbox).status]).toEqual([[], 'open']);
    // The person asks for a change instead, which goes out like every answer.
    expect(await answer(t3, inbox, 'Make it shorter.')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  it('is not sent over the link after a try through the `t3` command that may have arrived', async () => {
    const { cli, sent } = command('echo "socket hang up" >&2; exit 1');
    const t3 = await fakeT3('laptop', 'Pick a colour');
    // The link of this computer may only read at first, so the command takes the answer.
    const first = await startInbox(t3, { own: true, cli, scopes: ['orchestration:read'] });
    const { card } = first.store.upsertCard({
      fingerprint: 'ask', kind: 'decision', workspace: 'general', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
      title: 'Header colour', summary: 'Pick a colour', body: NEEDS('Pick a colour'), recommendedDefault: null, defaultDeadlinePkt: null,
      reversibleDefault: false, items: [], threadId: 'thread-1', threadTitle: 'Header colour', threadLink: null, source: 't3', sourceRef: 't3:thread-1',
      sender: null, channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: new Date().toISOString(), snoozedUntil: null, resolvedAt: null,
      resolutionNote: null, appliedRuleIds: [], askMessageId: t3.askId, metadata: {},
    } as never);
    const same = { message: 'Use blue', clientRequestId: 'r-1' };
    expect(await send(first, card, 'reply', same)).toMatchObject({ status: 502, mayHaveArrived: true });
    await first.close();
    // The history reader stops, and the link takes over its card.
    pair(t3, first.dbPath);
    const next = await startInbox(t3, { own: true, reads: false, dbPath: first.dbPath, cli });
    next.store.db.prepare('UPDATE environment_asks SET card_due = 1').run();
    t3.agent('Still here.');
    await next.shows('Pick a colour');
    expect(cardOf(t3, next).id).toBe(card.id);
    const again = await send(next, card, 'reply', same);
    expect(again).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(again.repeat).toBeUndefined();
    expect([t3.answers(), sent()]).toEqual([[], ['Use blue']]);
    // The person looked in the thread, did not find it, and sends it.
    expect(await send(next, card, 'reply', { ...same, confirmNotDelivered: true })).toMatchObject({ status: 200, ok: true });
    expect([t3.answers().length, sent()]).toEqual([1, ['Use blue']]);
  });
});

describe('The card of a linked machine', () => {
  it('stays open after a question back, also once T3 sent the question on and after a restart, and closes with the answer', async () => {
    const { t3, inbox } = await studio();
    const card = cardOf(t3, inbox);
    expect(await answer(t3, inbox, 'What does the page look like now?')).toMatchObject({ status: 200, ok: true, keptOpen: true });
    await later();
    expect(await inbox.linked()).toEqual(['Pick a colour']);
    t3.agent('It is all grey.');
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBe(1), { timeout: 5000 });
    await inbox.close();
    // So much follows that a read holds neither the ask nor the question back.
    t3.goesOn();
    t3.otherAgent('A note from the agent of another thread.');
    t3.goesOn();
    const next = await startInbox(t3, { dbPath: inbox.dbPath });
    await later();
    expect(await next.linked()).toEqual(['Pick a colour']);
    expect(await answer(t3, next, 'Use blue')).toMatchObject({ status: 200, ok: true, keptOpen: false });
    await later();
    expect(cardOf(t3, next)).toMatchObject({ id: card.id, status: 'done' });
    expect(t3.answers()).toHaveLength(3);
  });

  it('has one message for a question back that two windows send, until the agent has written something to it', async () => {
    const { t3, inbox } = await studio();
    t3.state.works = true;
    const ask = (text: string) => answer(t3, inbox, text);
    for (let window = 1; window <= 2; window++) {
      expect(await ask('What does it look like now?')).toMatchObject({ status: 200, ok: true, keptOpen: true });
      await seen(inbox);
    }
    expect(t3.answers()).toEqual(['What does it look like now?']);
    expect(inbox.store.repliesLeavingAskOpen(THREAD)).toHaveLength(1);
    expect(await ask('And on a phone?')).toMatchObject({ status: 200, ok: true });
    t3.agent('It is grey now.');
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBe(1), { timeout: 5000 });
    // Asked again after that, it is a question of its own.
    for (let times = 1; times <= 2; times++) expect(await ask('And on a phone?')).toMatchObject({ status: 200, ok: true });
    // Both times it says what it is about, because the agent began a run for the first question since its ask.
    const phone = expect.stringMatching(/Pick a colour[\s\S]*And on a phone\?$/);
    expect(t3.answers()).toEqual(['What does it look like now?', phone, phone]);
    expect(cardOf(t3, inbox).status).toBe('open');
  });

  it('knows two messages apart that differ only in the token each holds, which is hidden here', async () => {
    const { t3, inbox } = await studio();
    t3.state.works = true;
    const [first, second] = ['a1', 'b2'].map((some) => `Does it work with ${'ghp_' + some.repeat(20)}?`);
    for (const text of [first, first, second]) {
      expect(await answer(t3, inbox, text)).toMatchObject({ status: 200, ok: true, keptOpen: true });
      await seen(inbox);
    }
    // The agent began a run for the first, so the second says what it is about.
    expect(t3.answers()).toEqual([first, expect.stringContaining(second)]);
  });

  it('has one message for it too while the question waits behind a run that goes on, and the agent writes to that', async () => {
    const { t3, inbox } = await studio();
    const ask = (text: string) => answer(t3, inbox, text);
    t3.state.busy = true;
    expect(await ask('Why?')).toMatchObject({ status: 200, ok: true, keptOpen: true });
    t3.agent('Step 2 of what I was at.');
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBe(1), { timeout: 5000 });
    // The second window quotes the ask by now, which the first one had no reason to do. It hears which message T3 has.
    const [{ id: messageId }] = inbox.store.repliesLeavingAskOpen(THREAD);
    expect(await ask('Why?')).toMatchObject({ status: 200, ok: true, keptOpen: true, messageId });
    expect(t3.answers()).toEqual(['Why?']);
    expect(await ask('And on a phone?')).toMatchObject({ status: 200, ok: true });
    expect(await ask('And on a phone?')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(2);
    expect(cardOf(t3, inbox).status).toBe('open');
  });

  it('has one message for a choice that a second window makes too, when the first never heard that it arrived', async () => {
    const { t3, inbox } = await studio({}, THREE);
    const card = cardOf(t3, inbox);
    const decide = () => send(inbox, card, 'decide', { clientRequestId: randomUUID(),
      decisions: [{ index: 0, choice: 'default', expectedAsk: card.items[0].ask }] });
    t3.state.works = true;
    t3.state.next = 'answer lost';
    expect(await decide()).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    expect(await decide()).toMatchObject({ status: 200, ok: true, allResolved: false });
    expect(t3.answers()).toHaveLength(1);
  });

  it.each<[string, 'reply' | 'decide', (words: string, card: InboxCard) => object]>([
    ['words', 'reply', (message) => ({ message, markDone: false })],
    ['a choice', 'decide', (overrideText, card) => ({ decisions: [{
      index: 0, choice: 'override', overrideText, expectedAsk: card.items[0].ask,
      expectedPriorAnsweredAt: extractValidAnsweredDecisions(card)[0]?.answeredAt,
    }] })],
  ])('has %s again that the person goes back to, also while everything before still waits for the agent', async (_what, route, body) => {
    const { t3, inbox } = await studio({}, THREE);
    t3.state.busy = true;
    const say = (words: string) => send(inbox, cardOf(t3, inbox), route, { clientRequestId: randomUUID(), ...body(words, cardOf(t3, inbox)) });
    for (const words of ['use blue', 'use red', 'use blue']) expect(await say(words)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['blue', 'red', 'blue'].map((colour) => expect.stringContaining(colour)));
    // A second window that says the same has the message that stands last.
    expect(await say('use blue')).toMatchObject({ status: 200, messageId: inbox.store.repliesLeavingAskOpen(THREAD).at(-1)!.id });
    expect(t3.answers()).toHaveLength(3);
  });

  it('has words again after others that were lost at first and went out late', async () => {
    const { t3, inbox } = await studio();
    const say = (words: string, requestId?: string) => answer(t3, inbox, words, requestId, t3.askId, { markDone: false });
    const late = randomUUID();
    t3.state.busy = true;
    t3.state.next = 'command lost';
    expect(await say('Red', late)).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    expect(await say('Blue')).toMatchObject({ status: 200 });
    await vi.waitFor(() => expect(inbox.store.repliesLeavingAskOpen(THREAD).at(-1)!.writtenAt).not.toBeNull(), { timeout: 5000 });
    // Dusk has only what it reads for the next answer to go by.
    t3.state.silent = true;
    expect(await say('Red', late)).toMatchObject({ status: 200 });
    expect(await say('Blue')).toMatchObject({ status: 200 });
    expect(t3.answers()).toEqual(['Blue', 'Red', 'Blue']);
  });

  it('stays open when T3 writes a question back late that another window has asked since', async () => {
    const { t3, inbox } = await studio();
    const late = randomUUID();
    t3.state.busy = true;
    t3.state.next = 'slow';
    expect(await answer(t3, inbox, 'Why?', late)).toMatchObject({ status: 503, mayHaveArrived: true });
    await inbox.online();
    for (const requestId of [randomUUID(), late]) expect(await answer(t3, inbox, 'Why?', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Why?']);
    t3.finish();
    t3.update();
    await later();
    expect(t3.answers()).toEqual(['Why?', 'Why?']);
    expect(cardOf(t3, inbox).status).toBe('open');
  });

  it('has an answer of its own for the next ask, also when the same words still wait for the agent', async () => {
    const { t3, inbox } = await studio();
    t3.state.busy = true;
    expect(await answer(t3, inbox, 'Why?')).toMatchObject({ status: 200, ok: true, keptOpen: true });
    const next = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    expect(await answer(t3, inbox, 'Why?', randomUUID(), next)).toMatchObject({ status: 200, ok: true, keptOpen: true });
    expect(t3.answers()).toHaveLength(2);
  });

  it('closes when a person answers in T3 after a question back from here', async () => {
    const { t3, inbox } = await studio();
    await answer(t3, inbox, 'What does the page look like now?');
    t3.person('Use blue.');
    await inbox.shows();
    expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
  });

  it('closes with an answer given in T3 that nothing shows any more, also in a thread where something was once asked back', async () => {
    const { t3, inbox } = await studio();
    await answer(t3, inbox, 'What does the page look like now?');
    const size = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    await inbox.close();
    t3.person('Large.');
    t3.otherAgent('A note from the agent of another thread.');
    t3.goesOn();
    const next = await startInbox(t3, { dbPath: inbox.dbPath });
    await next.shows();
    expect(cardOf(t3, next, size)).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
  });

  it('stays open when a question back to the ask before it reaches T3 after it, and closes with its own answer', async () => {
    const { t3, inbox } = await studio();
    t3.state.next = 'slow';
    expect(await answer(t3, inbox, 'What does the page look like now?')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    const size = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    t3.finish();
    // T3's list tells of it, and only then T3 shows it.
    t3.state.hidesNewest = true;
    t3.update();
    await later();
    expect(await inbox.linked()).toEqual(['Pick a size']);
    t3.state.hidesNewest = false;
    t3.update();
    await seen(inbox);
    expect(await inbox.linked()).toEqual(['Pick a size']);
    t3.person('Large.');
    await inbox.shows();
    expect(cardOf(t3, inbox, size)).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
  });

  it('stays open with what is left after one of three items is answered, whatever the agent writes next, and closes with the last', async () => {
    const { t3, inbox } = await studio({}, THREE);
    const card = cardOf(t3, inbox);
    expect(card.items).toHaveLength(3);
    const decide = (index: number, requestId: string) => send(inbox, card, 'decide', {
      decisions: [{ index, choice: 'default', expectedAsk: card.items[index].ask }], clientRequestId: requestId });
    // The link breaks before T3 says that it has the first one.
    t3.state.next = 'answer lost';
    expect(await decide(0, 'd-1')).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    await inbox.online();
    expect(await inbox.linked()).toEqual(['Pick a colour']);
    expect(await decide(0, 'd-1')).toMatchObject({ status: 200, ok: true, allResolved: false });
    t3.agent('Blue it is.');
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBe(1), { timeout: 5000 });
    expect([cardOf(t3, inbox).status, Object.keys(extractValidAnsweredDecisions(cardOf(t3, inbox)))]).toEqual(['open', ['0']]);
    expect(await decide(1, 'd-2')).toMatchObject({ status: 200, ok: true, allResolved: false });
    expect(await decide(2, 'd-3')).toMatchObject({ status: 200, ok: true, allResolved: true });
    await later();
    expect(cardOf(t3, inbox).status).toBe('done');
    expect(await decide(2, 'd-3')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(3);
  });

  it('quotes the ask in an answer to one that the agent has written past', async () => {
    const { t3, inbox } = await studio();
    t3.agent('I tidied the folder meanwhile.');
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBe(1), { timeout: 5000 });
    expect(await answer(t3, inbox, 'Use blue')).toMatchObject({ status: 200, dispatchedMessage: expect.stringContaining('Pick a colour') });
    expect(t3.answers()).toEqual([expect.stringMatching(/Pick a colour[\s\S]*Use blue$/)]);
    expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', resolutionNote: 'Use blue' });
  });

  it('has its plan, its model and its lane in the T3 of its machine, and says so to a page that sets them here', async () => {
    const { t3, inbox } = await studio();
    const thread = `/api/threads/${encodeURIComponent(THREAD)}`;
    expect(await inbox.post(thread + '/configure', { provider: 'claudeAgent', model: 'claude-sonnet-5' })).toMatchObject({
      status: 409, error: 'The plan and model of this thread are set in T3, on the computer that runs it. Nothing was changed.',
    });
    expect(await inbox.post(thread + '/lane', { lane: 'max' })).toMatchObject({
      status: 409, error: 'The lane of this thread is set in T3, on the computer that runs it. Nothing was changed.',
    });
    expect(t3.answers()).toEqual([]);
  });

  it('takes an answer of twenty thousand characters as it was typed', async () => {
    const { t3, inbox } = await studio();
    const text = 'A long answer. '.repeat(1400).trim();
    expect(await answer(t3, inbox, text)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual([text]);
  });
});

/** An open page. It says which state it has, and is sent what changed since, with its answers and on the live stream. */
async function openPage(inbox: Inbox) {
  const origin = await inbox.app.listen({ port: 0, host: '127.0.0.1' });
  const states: DashboardSnapshot[] = [];
  const leadsTo = (message: unknown, from: DashboardSnapshot | null) => {
    if (isStateChanges(message)) expect(message.from).toBe(from && stateName(from));
    states.push(isStateChanges(message) ? withChanges(from!, message) : message as DashboardSnapshot);
    return states.at(-1)!;
  };
  /** What the page shows: the newest state it was given. */
  const shown = () => states.reduce((a, b) => (b.snapshotSeq! >= a.snapshotSeq! ? b : a));
  const stream = (await fetch(origin + '/api/events?changes=1')).body!.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let [text, last] = ['', null as DashboardSnapshot | null];
    for (let part = await stream.read(); !part.done; part = await stream.read()) {
      const messages = (text += part.value).split('\n\n');
      text = messages.pop()!;
      for (const [, event, data] of messages.map((message) => /^event: (\S+)\ndata: (.*)$/.exec(message) ?? [])) {
        if (event === 'snapshot' || event === 'changes') last = leadsTo(JSON.parse(data), last);
      }
    }
  })().catch(() => undefined);
  await vi.waitFor(() => expect(states).not.toEqual([]));
  const post = async (url: string, body: object) => {
    const known = shown();
    const res = await fetch(origin + url, { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', 'X-State': stateName(known)! } });
    const { snapshot, ...said } = await res.json() as { snapshot?: unknown };
    expect(isStateChanges(snapshot)).toBe(true);
    return { ...said, state: leadsTo(snapshot, known) };
  };
  return { shown, post, since: (first: DashboardSnapshot) => states.filter((state) => state.snapshotSeq! >= first.snapshotSeq!) };
}

describe('A page that was open before a card was answered', () => {
  it('is without that card from then on, whatever the machine tells next', async () => {
    const { t3, inbox } = await studio();
    const page = await openPage(inbox);
    const card = cardOf(t3, inbox);
    const status = (state: DashboardSnapshot) => state.cards.find(({ id }) => id === card.id)?.status ?? 'gone';
    expect(status(page.shown())).toBe('open');
    const { state } = await page.post(`/api/cards/${encodeURIComponent(card.id)}/reply`,
      { message: 'Use blue', clientRequestId: 'r-1', expectedAskMessageId: card.askMessageId, markDone: true });
    expect(status(state)).not.toBe('open');

    // T3 tells of the answer, the agent goes on, the connection breaks and comes back, and the agent asks something else.
    await later();
    t3.goesOn(3);
    await later();
    await t3.stop();
    await t3.start();
    await inbox.online();
    t3.agent(NEEDS('Pick a size'));
    await vi.waitFor(() => expect(page.shown().cards.filter((one) => one.status === 'open').map((one) => one.summary)).toEqual(['Pick a size']),
      { timeout: 5000 });
    const after = page.since(state);
    expect(after.length).toBeGreaterThan(2);
    expect(after.map(status)).not.toContain('open');
  });
});

describe('An answer to an ask that a long run followed', () => {
  const far = async (after: (t3: FakeT3) => void) => {
    const { t3, inbox } = await studio();
    after(t3);
    await later();
    return { t3, inbox };
  };

  it('goes out while nobody answered it, and its card stays until then', async () => {
    const { t3, inbox } = await far((one) => one.goesOn());
    expect(await inbox.linked()).toEqual(['Pick a colour']);
    expect(await answer(t3, inbox, 'Use blue')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual([expect.stringContaining('Use blue')]);
  });

  it('goes out when T3 left it out between messages that it did send, also after a restart', async () => {
    const { t3, inbox } = await studio();
    const waits = async (now: Inbox) => {
      await later();
      expect([await now.linked(), cardOf(t3, now).status]).toEqual([['Pick a colour'], 'open']);
    };
    // A read has what the run began with and the last thing the agent said in it.
    t3.agent('I tidy the folder meanwhile.');
    t3.usesTools();
    await waits(inbox);
    // Here it has those behind the next run.
    t3.otherAgent('A note from another thread.');
    t3.agent('Noted.');
    await waits(inbox);
    await inbox.close();
    const next = await startInbox(t3, { dbPath: inbox.dbPath });
    await waits(next);
    expect(await answer(t3, next, 'Use blue')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['A note from another thread.', expect.stringMatching(/Pick a colour[\s\S]*Use blue$/)]);
  });

  it('goes out while the agent still works on', async () => {
    const { t3, inbox } = await far((one) => {
      one.state.works = true;
      one.otherAgent('The header is on the phone page too.');
      one.state.busy = true;
      // T3 finishes this word when the first tool begins, so a read has it as said.
      one.agent('I look at that page meanwhile.');
      one.usesTools();
    });
    expect(await inbox.linked()).toEqual(['Pick a colour']);
    expect(await answer(t3, inbox, 'Use blue')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers().at(-1)).toMatch(/Pick a colour[\s\S]*Use blue$/);
  });

  it('goes out when only another agent wrote to the thread since', async () => {
    const { t3, inbox } = await far((one) => { one.otherAgent('A note from another thread.'); one.goesOn(); });
    expect(await inbox.linked()).toEqual(['Pick a colour']);
    expect(await answer(t3, inbox, 'Use blue')).toMatchObject({ status: 200, ok: true });
  });

  it('goes out after two questions back and for one of three items after the other, whoever writes in between', async () => {
    const { t3, inbox } = await studio({}, THREE);
    const card = cardOf(t3, inbox);
    const item = (index: number) => () => send(inbox, card, 'decide', { clientRequestId: randomUUID(),
      decisions: [{ index, choice: 'override', overrideText: 'Whatever you like best.', expectedAsk: card.items[index].ask }] });
    const ask = (text: string) => () => answer(t3, inbox, text);
    for (const say of [ask('What does it look like now?'), ask('And on a phone?'), item(0), item(1), item(2)]) {
      expect(cardOf(t3, inbox).status).toBe('open');
      expect(await say()).toMatchObject({ status: 200, ok: true });
      await seen(inbox);
      t3.otherAgent('A note from another thread.');
      t3.goesOn();
      await later();
    }
    expect(cardOf(t3, inbox).status).toBe('done');
    expect(t3.answers().filter((text) => !text.startsWith('A note'))).toHaveLength(5);
  });

  it.each<[string, (t3: FakeT3) => void]>([
    ['a person answered it in T3', (t3) => { t3.person('Use green.'); t3.goesOn(); }],
    ['a person answered it in T3 and another agent wrote after that', (t3) => { t3.person('Use green.'); t3.otherAgent('A note.'); t3.goesOn(); }],
  ])('does not go out when %s', async (_what, after) => {
    // The page still shows the card: its machine was away, and nothing of this has reached Dusk yet.
    const { t3, inbox } = await studio();
    await t3.stop();
    after(t3);
    await t3.start();
    await inbox.online();
    const refused = await answer(t3, inbox, 'Use blue');
    expect(refused).toMatchObject({ status: 409, error: 'This was already answered in T3.' });
    expect([refused.repeat, refused.mayHaveArrived]).toEqual([undefined, undefined]);
    expect(t3.answers()[0]).toBe('Use green.');
    expect(t3.state.commands).toEqual([]);
  });

  it('does not go out when a person may have answered it, which only a row says that Dusk cannot read', async () => {
    const { t3, inbox } = await studio();
    await t3.stop();
    t3.person('Use green.');
    t3.otherAgent('A note.');
    t3.goesOn();
    t3.state.unreadable = true;
    await t3.start();
    await inbox.online();
    expect(await answer(t3, inbox, 'Use blue')).toMatchObject({ status: 409, error: expect.stringContaining('Look in T3') });
    expect(t3.state.commands).toEqual([]);
  });

  it.each([1, 2])('does not go out when a person went back to before the ask, whose card then closes, with %i runs undone', async (count) => {
    const { t3, inbox } = await studio();
    // Nothing has told Dusk of it.
    t3.state.silent = true;
    if (count > 1) t3.otherAgent('A note.');
    t3.goesBack(count);
    expect(await answer(t3, inbox, 'Use blue')).toMatchObject({ status: 409, error: 'The agent has moved on from this question.' });
    expect(t3.state.commands).toEqual([]);
    await inbox.shows();
    t3.state.silent = false;
    t3.person('Pick a font for the header');
    t3.agent(NEEDS('Pick a font'));
    await inbox.shows('Pick a font');
  });
});

describe('An answer is for the ask that the person read', () => {
  /** What a person can send to a card: words of their own, the default of its first item, and all its defaults. */
  const ways: [string, 'reply' | 'decide' | 'take-default', (card: InboxCard) => object][] = [
    ['in own words', 'reply', () => ({ message: 'Go ahead with all three.', clientRequestId: randomUUID() })],
    ['as a decision', 'decide', (card) => ({ clientRequestId: randomUUID(),
      decisions: [{ index: 0, choice: 'default', expectedAsk: card.items[0].ask }] })],
    ['as a default', 'take-default', (card) => ({
      expectedItems: card.items.map((item, index) => ({ index, expectedAsk: item.ask, expectedDefaultAction: item.defaultAction })) })],
  ];

  it.each(ways)('and never for another one that the agent made of it since, when it is given %s', async (_how, route, body) => {
    const { t3, inbox } = await studio({}, THREE);
    const card = cardOf(t3, inbox);
    // Nothing has told Dusk of it, so the card still shows the colour.
    t3.state.silent = true;
    t3.edits(t3.askId, THREE.replace('use blue', 'use green'));
    const refused = await send(inbox, card, route, body(card));
    expect(refused).toMatchObject({ status: 409, error: 'The agent changed this question. Read it again, then answer.', dispatchFailedBeforeDelivery: true });
    expect([refused.repeat, refused.mayHaveArrived, t3.answers()]).toEqual([undefined, undefined, []]);
    // The read that refused it brings the new question to the card, which takes an answer.
    const now = cardOf(t3, inbox);
    expect([now.id, now.status, now.items[0].defaultAction]).toEqual([card.id, 'open', 'use green']);
    expect(await send(inbox, now, route, body(now))).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  // The card of a very long question has only its start and its end, and these stay as they were.
  const LONG = THREE.replace('.', `. ${'It has a door. '.repeat(1_000)}It is for the shop. ${'It has a window. '.repeat(1_000)}`);
  it.each([
    ...ways.map((way) => [...way, THREE, 'Three things are yours.'] as const),
    ...ways.map(([how, ...way]) => [`${how} to a very long question`, ...way, LONG, 'It is for the shop.'] as const),
  ])('and never for a text that a page still shows after the agent changed it, when it is given %s', async (_how, route, body, before, about) => {
    const { t3, inbox } = await studio({}, before);
    const shown = cardOf(t3, inbox);
    const press = (card: InboxCard) => send(inbox, card, route, { ...body(card), expectedTextHash: askTextHash(card) });
    // The questions read as before. What they are about does not.
    const text = before.replace(about, 'This is for the other shop now.');
    t3.state.silent = true;
    t3.edits(t3.askId, text);
    // The first press brings the new text to Dusk, and not to a page that hears nothing.
    for (let times = 1; times <= 3; times++) {
      expect(await press(shown)).toMatchObject({ status: 409, error: 'The agent changed this question. Read it again, then answer.', dispatchFailedBeforeDelivery: true });
      expect(cardOf(t3, inbox)).toMatchObject({ id: shown.id, status: 'open', body: asCollectedText(text) });
    }
    expect(t3.answers()).toEqual([]);
    expect(await press(cardOf(t3, inbox))).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  it('and for all the words of one that is hard to read, of which its card has a few', async () => {
    const text = THREE.replace('.', `.${' \n'.repeat(50_000)}`);
    const { t3, inbox } = await studio({}, text);
    const card = cardOf(t3, inbox);
    expect(card).toMatchObject({ body: readableText(text), metadata: { environment: { textHash: sha256Hex(text) } } });
    expect(card.body.length).toBeLessThan(THREE.length + 200);
    expect(await send(inbox, card, 'reply', { message: 'Go ahead.', expectedTextHash: askTextHash(card) })).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });

  it('and for the words it has by then when a person opens a finished card again', async () => {
    const { t3, inbox } = await studio({}, LONG);
    const card = cardOf(t3, inbox);
    const put = (status: string) => inbox.post(`/api/cards/${encodeURIComponent(card.id)}/status`, { status });
    const says = (shown: InboxCard) => send(inbox, card, 'reply', { message: 'Go ahead.', expectedTextHash: askTextHash(shown) });
    await put('done');
    const text = LONG.replace('It is for the shop.', 'This is for the other shop now.');
    t3.edits(t3.askId, text);
    await vi.waitFor(() => expect(cardOf(t3, inbox)).toMatchObject({ status: 'done', metadata: { environment: { textHash: sha256Hex(text) } } }), { timeout: 5000 });
    await put('open');
    expect(await says(card)).toMatchObject({ status: 409, error: 'The agent changed this question. Read it again, then answer.' });
    expect(await says(cardOf(t3, inbox))).toMatchObject({ status: 200, ok: true });
  });

  it.each(ways)('and goes out for one that T3 no longer shows only in words that quote it: %s', async (_how, route, body) => {
    const { t3, inbox } = await studio({}, THREE);
    const card = cardOf(t3, inbox);
    await t3.stop();
    // The agent went on by itself, asked something else and wrote on. Neither ask is in what T3 sends.
    t3.agent(NEEDS('Drop the old table'));
    t3.goesOn();
    await t3.start();
    await inbox.online();
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBeGreaterThan(0), { timeout: 5000 });
    const said = await send(inbox, card, route, body(card));
    if (route === 'reply') {
      expect(said).toMatchObject({ status: 200, ok: true });
      expect(t3.answers()).toEqual([expect.stringMatching(/^\[Re: [\s\S]*Pick a colour[\s\S]*Go ahead with all three\.$/)]);
    } else {
      expect(said).toMatchObject({ status: 409, error: expect.stringContaining('Look in T3, or answer in your own words.') });
      expect(t3.answers()).toEqual([]);
    }
  });

  it.each<[string, (inbox: Inbox, card: InboxCard, words: string) => ReturnType<typeof send>]>([
    ['as a reply', (inbox, card, message) => send(inbox, card, 'reply', { message, clientRequestId: randomUUID() })],
    ['as a choice', (inbox, card, overrideText) => send(inbox, card, 'decide', { clientRequestId: randomUUID(),
      decisions: [{ index: 0, choice: 'override', overrideText, expectedAsk: card.items[0].ask }] })],
  ])('and goes out for one that T3 no longer shows when the words name it themselves, %s', async (_how, say) => {
    const { t3, inbox } = await studio();
    const card = cardOf(t3, inbox);
    t3.goesOn();
    await vi.waitFor(() => expect(cardOf(t3, inbox).buriedTurns).toBeGreaterThan(0), { timeout: 5000 });
    const elsewhere = await say(inbox, card, '[Re: Pick a size] Large');
    expect(elsewhere).toMatchObject({ status: 409, error: expect.stringContaining('Look in T3, or answer in your own words.') });
    expect(await say(inbox, card, 'Pick a colour: use blue')).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Pick a colour: use blue']);
    expect(cardOf(t3, inbox).status).toBe('done');
  });

  it('and waits for its quote when Dusk had not heard yet that the agent went on', async () => {
    const { t3, inbox } = await studio();
    t3.state.silent = true;
    t3.goesOn();
    const requestId = randomUUID();
    expect(await answer(t3, inbox, 'Yes', requestId)).toMatchObject({ status: 409, error: expect.stringContaining('Look in T3') });
    expect(t3.answers()).toEqual([]);
    expect(await answer(t3, inbox, 'Yes', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual([expect.stringMatching(/Pick a colour[\s\S]*Yes$/)]);
  });
});

describe('A read of a thread that does not hold the ask', () => {
  const said = (id: string, minute: number, by: 'agent' | 'person' | 'another agent' = 'agent') => ({
    id, role: by === 'agent' ? 'assistant' as const : 'user' as const, text: 'Step ' + id, streaming: false,
    createdBy: by === 'person' ? 'user' : 'agent', createdAt: at(minute), updatedAt: at(minute),
  });
  const newest = [said('one', 30), said('two', 31), said('three', 32)];
  /** What Dusk held before: the messages it saw, and when a person last wrote as T3's list said at `listed`. */
  const held = (wrote: number, { listed = 40, messages = [] as ReturnType<typeof said>[] } = {}) => {
    const evidence = emptyEvidence();
    noteWindow(evidence, messages);
    noteHuman(evidence, at(wrote), at(listed));
    return evidence;
  };

  it('puts the older messages that T3 adds at the end where they were written', () => {
    const runs = [{ id: 'run-1' }, { id: 'run-2' }];
    const inRun = (runId: string, ...messages: ReturnType<typeof said>[]) => messages.map((message) => ({ ...message, runId }));
    const ids = (...messages: ReturnType<typeof said>[]) => inOrder({ messages, runs }).map((message) => message.id).join(' ');
    const [begin, steps] = [inRun('run-1', said('begin', 1, 'person')), inRun('run-1', ...newest)];
    expect(ids(...steps, ...begin, ...inRun('run-1', said('word', 2)))).toBe('begin word one two three');
    expect(ids(...steps, ...inRun('run-2', said('answer', 33, 'person')))).toBe('one two three answer');
    expect(ids(...steps, ...inRun('run-1', said('same moment', 30, 'person')))).toBe('one two three same moment');
    // Written at minute 3, it waited until the first run was over.
    const next = inRun('run-2', said('next', 3, 'person'));
    expect(ids(...steps, ...begin, ...next)).toBe('begin one two three next');
    expect(ids(...next, ...inRun('run-2', said('reply', 40)), ...begin, ...inRun('run-1', said('last', 32)))).toBe('begin last next reply');
    // Of a message without a run only the time is known.
    expect(ids(...newest, said('begin', 1, 'person'))).toBe('begin one two three');
    expect(ids()).toBe('');
  });

  const begin = said('begin', 1, 'person');
  const note = said('note', 14, 'another agent');
  const back = said('back', 12, 'person');
  const aside = (id: string, minute: number | null): Aside => ({ id, at: minute === null ? null : Date.parse(at(minute)) });
  it.each<[string, string | null, ReturnType<typeof said>[], ReturnType<typeof held>?, Aside[]?]>([
    ['waits while the agent was last sent something before it', null, [...newest, begin]],
    ['is answered by what a person wrote after it', 'answered_in_t3', [...newest, back]],
    ['waits when that was a question back from here', null, [...newest, back], held(12), [aside('back', 12)]],
    ['waits when another agent wrote last and a person did only before it', null, [...newest, note], held(1)],
    ['is answered when another agent wrote last and a person did after it', 'answered_in_t3', [...newest, note], held(12)],
    ['waits when another agent wrote last and the person asked back from here', null, [...newest, note], held(12), [aside('back', 12)]],
    ['is answered when a person wrote in T3 after they had asked back from here', 'answered_in_t3', [...newest, note], held(13), [aside('back', 12)]],
    ['is answered by a person who wrote after it, whatever they asked back before', 'answered_in_t3', [...newest, note], held(12), [aside('earlier', 5)]],
    ['is out of sight when another agent wrote last and nobody says when a person did', OUT_OF_SIGHT, [...newest, note]],
    ['is out of sight when another agent wrote last and the list is from before that', OUT_OF_SIGHT, [...newest, note], held(1, { listed: 13 })],
    ['waits when the list is as new as what that agent wrote', null, [...newest, note], held(1, { listed: 14 })],
    ['is out of sight while T3 has not shown the question back that it may speak of', OUT_OF_SIGHT, [...newest, note], held(12), [aside('back', null)]],
    ['waits when it speaks of one that T3 has shown, whatever became of another', null, [...newest, note], held(12), [aside('lost', null), aside('back', 12)]],
    ['waits when nobody wrote since, whatever became of a question back', null, [...newest, note], held(9), [aside('lost', null)]],
    ['is answered when a person did after it, whatever from before it still waits behind the rest', 'answered_in_t3', [...newest, note, begin], held(12)],
    ['is out of sight when the read names nothing the agent was sent', OUT_OF_SIGHT, newest, held(1)],
  ])('%s', (_what, result, read, before, asides) => {
    expect(closedIn({ kind: 'closing', askId: 'ask', askAt: at(10) }, read, [], before, asides)).toBe(result);
  });

  it('waits when the messages go on around it, and no longer once a person undid its run', () => {
    const inRun = (status: string) => closedIn({ kind: 'closing', askId: 'ask', askAt: at(31) }, [...newest, begin],
      [{ id: 'run', startedAt: at(1), completedAt: at(33), status }]);
    expect([inRun('completed'), inRun('rolled_back')]).toEqual([null, 'superseded_in_t3']);
  });

  it('waits no longer when it was written between the last run that stands and the moment a person went back, whichever runs T3 names', () => {
    const asked = (begun: number, done: number, end: string | null = at(6)) => closedIn({ kind: 'closing', askId: 'ask', askAt: at(done), content: { writtenAt: at(begun) } },
      [said('before', 5), begin, note], [{ id: 'stands', startedAt: at(1), completedAt: end, status: 'completed' },
        { id: 'last', startedAt: at(14), completedAt: at(20), status: 'rolled_back' }], held(1));
    expect([asked(3, 4), asked(6, 7), asked(9, 10), asked(21, 22)]).toEqual([null, null, 'superseded_in_t3', null]);
    // Of a run whose end T3 does not say, nothing is known.
    expect(asked(9, 10, null)).toBeNull();
  });

  it('is not answered by what a person wrote in its own moment, which only that read tells of', () => {
    const evidence = held(1, { messages: [said('ask', 10)] });
    noteWindow(evidence, [said('same moment', 10, 'person'), ...newest]);
    expect(evidence.marks.map((mark) => mark.id)).toEqual(['same moment', 'ask', 'one', 'two', 'three']);
  });
});

describe('An answer from a browser that was signed out meanwhile', () => {
  it.each<['reply' | 'decide' | 'take-default', object]>([
    ['reply', { message: 'Use blue', clientRequestId: 'one' }],
    ['decide', { decisions: [{ index: 0, choice: 'default' }], clientRequestId: 'one' }],
    ['take-default', {}],
  ])('does not go to the other machine, and the same one from another browser does: %s', async (route, body) => {
    const { t3, inbox } = await studio({}, THREE);
    const signIns = new SignIns(inbox.store, '');
    const asked = { headers: {}, socket: {} } as Asked;
    const { id, secret } = signIns.make(asked, { device: 'iphone', browser: 'safari', tailscaleDevice: null });
    const note = inbox.store.recordDispatchedReply.bind(inbox.store);
    vi.spyOn(inbox.store, 'recordDispatchedReply').mockImplementationOnce((...sent) => { signIns.end(id); return note(...sent); });
    const card = cardOf(t3, inbox);
    const res = await inbox.app.inject({
      method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/${route}`, payload: { expectedAskMessageId: card.askMessageId, ...body },
      headers: { cookie: signIns.cookie(secret, asked) },
    });
    expect({ status: res.statusCode, ...res.json() }).toEqual({ status: 409, error: SIGNED_OUT, dispatchFailedBeforeDelivery: true });
    expect(t3.answers()).toEqual([]);
    expect(cardOf(t3, inbox).status).toBe('open');
    expect(await send(inbox, card, route, body)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toHaveLength(1);
  });
});

describe('An answer to a machine that cannot take it now', () => {
  it('waits while the machine sleeps, also after a restart of Dusk, and goes out once when it is back', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    await t3.stop();
    const asleep = async (now: Inbox) => {
      const off = await answer(t3, now, 'Use blue', requestId);
      expect(off).toMatchObject({ status: 503, repeat: true, dispatchFailedBeforeDelivery: true, error: 'Studio cannot be reached right now.' });
      expect(off.mayHaveArrived).toBeUndefined();
    };
    await asleep(inbox);
    await inbox.close();
    const next = await startInbox(t3, { dbPath: inbox.dbPath, asleep: true });
    expect(await next.linked()).toEqual(['Pick a colour']);
    await asleep(next);
    await t3.start();
    await next.online();
    expect(await answer(t3, next, 'Use blue', requestId)).toMatchObject({ status: 200, ok: true });
    expect(t3.answers()).toEqual(['Use blue']);
  });

  it('is not sent when the ask was answered on that machine while it was away, and says so', async () => {
    const { t3, inbox } = await studio();
    const requestId = randomUUID();
    await t3.stop();
    expect(await answer(t3, inbox, 'Use blue', requestId)).toMatchObject({ status: 503, repeat: true });
    t3.person('Use green.');
    await t3.start();
    await inbox.online();
    const late = await answer(t3, inbox, 'Use blue', requestId);
    expect(late).toMatchObject({ status: 409, error: 'This was already answered in T3.' });
    expect([late.repeat, late.mayHaveArrived]).toEqual([undefined, undefined]);
    expect(t3.answers()).toEqual(['Use green.']);
  });

  it('says what became of an ask that waits no longer', async () => {
    const { t3, inbox } = await studio();
    const card = cardOf(t3, inbox);
    t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    expect(await send(inbox, card, 'reply', { message: 'Use blue' })).toMatchObject({ status: 409, error: 'The agent has moved on from this question.' });
    const size = inbox.store.listCards('open').find((one) => one.threadId === THREAD)!;
    t3.state.archivedAt = new Date().toISOString();
    t3.update();
    await inbox.shows();
    expect(await send(inbox, size, 'decide', { decisions: [{ index: 0, choice: 'default' }] }))
      .toMatchObject({ status: 409, error: 'This thread was archived, settled, deleted or moved to another machine in T3.' });
    expect(t3.answers()).toEqual([]);
  });

  it('says in plain words what is missing when the link may only read, and sends nothing', async () => {
    const { t3, inbox } = await studio({ scopes: ['orchestration:read'] }, THREE);
    const card = cardOf(t3, inbox);
    for (const [route, body] of [['reply', { message: 'Use blue' }], ['take-default', {}],
      ['decide', { decisions: [{ index: 0, choice: 'default', expectedAsk: 'Pick a colour' }] }]] as const) {
      const refused = await send(inbox, card, route, body);
      expect(refused).toMatchObject({ status: 403, dispatchFailedBeforeDelivery: true, error: expect.stringMatching(/^Studio can be read, but not answered/) });
      expect([refused.repeat, refused.mayHaveArrived]).toEqual([undefined, undefined]);
    }
    expect([t3.state.commands, cardOf(t3, inbox).status]).toEqual([[], 'open']);
  });

  it('keeps files here, since they lie on this computer', async () => {
    const { t3, inbox } = await studio();
    const upload = await inbox.app.inject({ method: 'POST', url: '/api/uploads', headers: { 'content-type': 'multipart/form-data; boundary=x' },
      payload: '--x\r\nContent-Disposition: form-data; name="file"; filename="header.png"\r\nContent-Type: image/png\r\n\r\npixels\r\n--x--\r\n' });
    const { path } = upload.json();
    expect(path).toBeTruthy();
    const refused = await answer(t3, inbox, 'Use this', randomUUID(), t3.askId, { attachments: [{ path }] });
    expect(refused).toMatchObject({ status: 409, error: 'Files stay on this computer. Send your answer to Studio without them.' });
    expect(t3.state.commands).toEqual([]);
  });

  it('waits for a question or an approval that T3 asks itself, which is answered there', async () => {
    const { t3, inbox } = await studio();
    const card = cardOf(t3, inbox);
    t3.state.pending = { id: 'request-1', kind: 'command_approval', status: 'pending', createdAt: new Date().toISOString() };
    const refused = await send(inbox, card, 'reply', { message: 'Use blue' });
    expect(refused).toMatchObject({ status: 409, error: expect.stringContaining('T3 waits for') });
    expect(refused.repeat).toBeUndefined();
    t3.update();
    await vi.waitFor(async () => expect(await inbox.linked()).toContain('Review command approval in T3'), { timeout: 5000 });
    const request = inbox.store.listCards('open').find((one) => one.askMessageId === null)!;
    for (const [route, body] of [['reply', { message: 'Yes' }], ['decide', { decisions: [] }]] as const) {
      expect(await send(inbox, request, route, body)).toMatchObject({ status: 409 });
    }
    expect(t3.state.commands).toEqual([]);
  });

  it('is not sent for a card that another window has finished', async () => {
    const { t3, inbox } = await studio();
    const card = cardOf(t3, inbox);
    await inbox.app.inject({ method: 'POST', url: `/api/cards/${encodeURIComponent(card.id)}/status`, payload: { status: 'done' } });
    expect(await send(inbox, card, 'reply', { message: 'Use blue' })).toMatchObject({ status: 409, error: 'This card is no longer open' });
    expect(t3.answers()).toEqual([]);
  });

  it('says what to do on a page from before the update, which still sends to the address that is gone', async () => {
    const { t3, inbox } = await studio();
    const old = { cardId: t3.askId, text: 'Use blue', requestId: randomUUID(), threadId: 'thread-1', environmentId: 'studio', confirmed: true };
    expect(await inbox.post('/api/environments/studio/reply', old))
      .toMatchObject({ status: 410, error: expect.stringMatching(/^Nothing was sent\. .*Reload this page/) });
    expect(t3.state.commands).toEqual([]);
  });
});
