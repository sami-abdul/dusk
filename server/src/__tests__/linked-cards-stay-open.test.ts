import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { withoutReplyContext } from '@dusk/shared/reply-context';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { extractValidAnsweredDecisions } from '../services/decisions.js';
import { closedIn, closureOf, emptyEvidence, noteWindow, openClosingAsks, withAsides } from '../t3-host/asks.js';
import type { Message } from '../t3-host/types.js';
import type { InboxCard } from '../types.js';
import { at, cleanUp, fakeT3, folder, later, NEEDS, pair, startInbox, type FakeT3, type Inbox } from './fixtures/one-thread.js';

afterEach(cleanUp);

const COLOUR = 'Pick a colour';
const block = (state: string, ask = 'none', byDefault = 'none') => `${state}\nNeeds operator: ${ask}\nDefault: ${byDefault}`;
const DONE = `All set.\n\n${block('DONE')}`;
const RUNNING = `Still at it.\n\n${block('RUNNING')}`;
const THREE = `Three things are yours.\n\n${block('NEEDS YOU', '1. Pick a colour 2. Pick a size 3. Pick a font', '1. use blue 2. use large 3. use sans')}`;

/** The card of an ask. A thread of this computer goes by T3's own name for it, and one of another machine by that and the machine. */
const cardOf = (inbox: Inbox, ask: string): InboxCard =>
  (inbox.store.getCardByAsk('@studio/thread-1', ask) ?? inbox.store.getCardByAsk('thread-1', ask))!;
const post = (inbox: Inbox, card: InboxCard, route: string, body: object) =>
  inbox.post(`/api/cards/${encodeURIComponent(card.id)}/${route}`, { expectedAskMessageId: card.askMessageId, ...body });
const answer = async (inbox: Inbox, ask: string, message: string, extra: object = {}) =>
  expect(await post(inbox, cardOf(inbox, ask), 'reply', { message, clientRequestId: randomUUID(), ...extra })).toMatchObject({ status: 200, ok: true });

/**
 * Dusk, linked to Studio, where one thread asks for something. `rule` is when this inbox first ran with the
 * rule of today, and `addedAt` when a person connected Studio. Both are before all that is said, unless a test
 * says otherwise. `own`: Studio is this computer, and Dusk cannot read its history, so its cards come over the
 * connection too.
 */
async function studio({ text = NEEDS(COLOUR), rule = '2026-01-01T00:00:00.000Z', addedAt = at(0), before = (_t3: FakeT3): void => {}, own = false } = {}) {
  const t3 = await fakeT3('studio', COLOUR, text);
  before(t3);
  const dbPath = path.join(folder(), 'inbox.sqlite');
  pair(t3, dbPath, { addedAt });
  const seed = new Store(dbPath);
  seed.setMeta('done_rule_from', rule);
  seed.close();
  const start = () => startInbox(t3, { dbPath, own, reads: !own });
  return { t3, inbox: await start(), start };
}

/** Dusk has read so many messages of the agent after this question, whose card is open all the same. */
const waits = (inbox: Inbox, ask: string, after: number) => vi.waitFor(() =>
  expect(cardOf(inbox, ask)).toMatchObject({ status: 'open', buriedTurns: after }), { timeout: 5000 });
const closes = (inbox: Inbox, ask: string, note: string) => vi.waitFor(() =>
  expect(cardOf(inbox, ask)).toMatchObject({ status: 'done', resolutionNote: note }), { timeout: 5000 });

/** Every look that Dusk takes by itself: at T3's list, at the thread, and at the cards. */
async function looks(t3: FakeT3, inbox: Inbox) {
  t3.update();
  await later();
  await inbox.online();
  await later();
  await inbox.environments.checkLocal();
}

describe('a DONE closes only the card it answers, on a linked machine too', { timeout: 60_000 }, () => {
  it.each<[string, (t3: FakeT3, inbox: Inbox) => unknown, number]>([
    ['a note of another agent', (t3) => { t3.otherAgent('The logo is ready.'); t3.agent(DONE); }, 1],
    ['a prompt of a schedule', (t3) => { t3.scheduled('Write the report of today.'); t3.agent(DONE); }, 1],
    ['a question back', async (t3, inbox) => { await answer(inbox, t3.askId, 'What does it look like now?', { markDone: false }); t3.agent(DONE); }, 1],
    ['several others in turn', (t3) => { for (let i = 0; i < 3; i++) { t3.otherAgent(`Note ${i}.`); t3.agent(DONE); } }, 3],
  ])('keeps the question when the agent is done with %s, and takes the answer', async (_what, happens, after) => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    await happens(t3, inbox);
    await waits(inbox, t3.askId, after);
    await looks(t3, inbox);
    expect(cardOf(inbox, t3.askId).status).toBe('open');
    await answer(inbox, t3.askId, 'Blue');
    // The agent went on, so the answer says which question it is for.
    expect(withoutReplyContext(t3.answers().at(-1)!)).toBe(`[Re: ${COLOUR}]\n\nBlue`);
    t3.agent(DONE);
    await looks(t3, inbox);
    expect(cardOf(inbox, t3.askId)).toMatchObject({ status: 'done', resolutionNote: 'Blue' });
  });

  it('keeps the third of three questions when two were answered in a row, also over a restart between the two DONEs', async () => {
    const { t3, inbox: first } = await studio({ text: THREE });
    await vi.waitFor(() => expect(cardOf(first, t3.askId)?.status).toBe('open'), { timeout: 5000 });
    const choose = async (inbox: Inbox, index: number, overrideText: string) => {
      const card = cardOf(inbox, t3.askId);
      const prior = extractValidAnsweredDecisions(card)[index]?.answeredAt ?? null;
      const sent = await post(inbox, card, 'decide', { clientRequestId: randomUUID(),
        decisions: [{ index, choice: 'override', overrideText, expectedAsk: card.items[index].ask, expectedPriorAnsweredAt: prior }] });
      expect(sent).toMatchObject({ status: 200, ok: true });
      return sent;
    };
    expect((await choose(first, 0, 'Red')).allResolved).toBe(false);
    expect((await choose(first, 1, 'Small')).allResolved).toBe(false);
    const [colour, size] = t3.answerIds();
    t3.agent(DONE, colour);
    await waits(first, t3.askId, 1);
    await first.close();
    const again = await startInbox(t3, { dbPath: first.dbPath });
    t3.agent(DONE, size);
    await waits(again, t3.askId, 2);
    await looks(t3, again);
    const card = cardOf(again, t3.askId);
    expect([card.status, Object.keys(extractValidAnsweredDecisions(card))]).toEqual(['open', ['0', '1']]);
    expect((await choose(again, 2, 'Serif')).allResolved).toBe(true);
    expect(cardOf(again, t3.askId).status).toBe('done');
    expect(t3.answers()).toEqual([expect.stringContaining('Red'), expect.stringContaining('Small'), expect.stringContaining('Serif')]);
  });

  it('keeps the question while the agent goes on with it unanswered', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    t3.agent(RUNNING);
    await waits(inbox, t3.askId, 1);
    t3.otherAgent('The logo is ready.');
    t3.agent(RUNNING);
    await waits(inbox, t3.askId, 2);
  });

  it('keeps it in a thread that goes on so far that a read holds the question no more, also when it starts anew', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    for (let i = 0; i < 4; i++) { t3.otherAgent(`Note ${i}.`); t3.goesOn(30); t3.agent(DONE); }
    await looks(t3, inbox);
    expect(cardOf(inbox, t3.askId).status).toBe('open');
    expect(cardOf(inbox, t3.askId).buriedTurns).toBeGreaterThan(0);
    await inbox.close();
    const again = await startInbox(t3, { dbPath: inbox.dbPath });
    t3.otherAgent('One more note.');
    t3.agent(DONE);
    await looks(t3, again);
    expect(cardOf(again, t3.askId).status).toBe('open');
    await answer(again, t3.askId, 'Blue');
    expect(withoutReplyContext(t3.answers().at(-1)!)).toBe(`[Re: ${COLOUR}]\n\nBlue`);
  });

  it.each<[string, string, (t3: FakeT3) => void, string]>([
    ['asked and was done in one go', NEEDS(COLOUR), (t3) => { t3.agent(DONE); }, 'superseded_in_t3'],
    ['went on by itself after the default was due', `Ready.\n\n${block('NEEDS YOU', COLOUR, 'use blue at 14:03 PKT')}`,
      (t3) => { t3.otherAgent('Go on.'); t3.agent(DONE); }, 'superseded_in_t3'],
    ['asks something else', NEEDS(COLOUR), (t3) => { t3.otherAgent('Go on.'); t3.agent(NEEDS('Pick a size')); }, 'asked_again_later'],
  ])('closes the question when the agent %s', async (_what, text, happens, why) => {
    const { t3, inbox } = await studio({ text });
    await vi.waitFor(() => expect(cardOf(inbox, t3.askId)?.status).toBe('open'), { timeout: 5000 });
    happens(t3);
    await closes(inbox, t3.askId, why);
    await looks(t3, inbox);
    expect(cardOf(inbox, t3.askId).status).toBe('done');
  });

  it('keeps a question whose default was due when the DONE answers a question back', async () => {
    const { t3, inbox } = await studio({ text: `Ready.\n\n${block('NEEDS YOU', COLOUR, 'use blue at 14:03 PKT')}` });
    await vi.waitFor(() => expect(cardOf(inbox, t3.askId)?.status).toBe('open'), { timeout: 5000 });
    await answer(inbox, t3.askId, 'What does it look like now?', { markDone: false });
    t3.agent(DONE);
    await waits(inbox, t3.askId, 1);
  });

  it('reads what was written before the first start with this rule by the old one, so nothing comes back with the update', async () => {
    const { t3, inbox } = await studio({ rule: at(100), before: (one) => { one.otherAgent('Go on.'); one.agent(DONE); } });
    await looks(t3, inbox);
    expect(await inbox.linked()).toEqual([]);
    const size = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    t3.otherAgent('Go on.');
    t3.agent(DONE);
    await closes(inbox, size, 'superseded_in_t3');
  });

  it('brings no old question from a machine that a person connects now, and keeps those it has when they connect it again', async () => {
    const { t3, inbox } = await studio({ addedAt: at(5), before: (one) => { one.otherAgent('Go on.'); one.agent(DONE); one.goesOn(4); } });
    await looks(t3, inbox);
    expect(await inbox.linked()).toEqual([]);
    const size = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    t3.otherAgent('Go on.');
    t3.agent(DONE);
    await waits(inbox, size, 1);
    await inbox.close();
    pair(t3, inbox.dbPath, { addedAt: at(60) });
    const again = await startInbox(t3, { dbPath: inbox.dbPath });
    await looks(t3, again);
    expect(cardOf(again, size).status).toBe('open');
  });

  it('shows what a report asks although such an old question, which has no card, asked the same', async () => {
    const { t3, inbox } = await studio({ addedAt: at(5), before: (one) => { one.otherAgent('Go on.'); one.agent(DONE); one.goesOn(4); } });
    await looks(t3, inbox);
    expect(await inbox.linked()).toEqual([]);
    const report = t3.agent(`Still at it.\n\n${block('RUNNING', COLOUR)}`);
    await inbox.shows(COLOUR);
    await looks(t3, inbox);
    expect(cardOf(inbox, report)).toMatchObject({ status: 'open', metadata: { closingState: 'RUNNING' } });
  });

  it('shows a later run that fails beside the question, and keeps the question when that is answered', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    t3.otherAgent('The logo is ready.');
    t3.agent(DONE);
    await waits(inbox, t3.askId, 1);
    t3.otherAgent('Upload it.');
    t3.fails();
    await vi.waitFor(async () => expect((await inbox.linked()).sort()).toEqual([COLOUR, 'The run stopped']), { timeout: 5000 });
    const failed = inbox.store.listCards('open').find((card) => card.kind === 'failed_run')!;
    expect(await post(inbox, failed, 'reply', { message: 'Try again.', clientRequestId: randomUUID() })).toMatchObject({ status: 200, ok: true });
    t3.agent(DONE);
    await looks(t3, inbox);
    expect(await inbox.linked()).toEqual([COLOUR]);
    await answer(inbox, t3.askId, 'Blue');
    expect(await inbox.linked()).toEqual([]);
  });
});

/** What the page sends when a person presses Done, Hide or Reopen on a card. */
const status = async (inbox: Inbox, ask: string, to: string) => {
  const { status: expectedStatus, updatedAt: expectedUpdatedAt } = cardOf(inbox, ask);
  expect(await post(inbox, cardOf(inbox, ask), 'status', { status: to, expectedStatus, expectedUpdatedAt })).toMatchObject({ status: 200, ok: true });
};
const reopen = (inbox: Inbox, ask: string) => status(inbox, ask, 'open');

describe.each([
  ['a linked machine', false],
  ['this computer, when all its cards come over the connection', true],
])('a card of %s that is opened again by hand', { timeout: 60_000 }, (_where, own) => {
  const closings: [string, (t3: FakeT3, inbox: Inbox) => Promise<unknown>][] = [
    ['put away', (t3, inbox) => status(inbox, t3.askId, 'done')],
    ['put away, and the agent went on', async (t3, inbox) => {
      await status(inbox, t3.askId, 'done');
      t3.otherAgent('Go on.');
      t3.agent(NEEDS('Pick a size'));
      await inbox.shows('Pick a size');
    }],
    ['hidden by a rule', (_t3, inbox) => inbox.post('/api/rules', { ruleType: 'suppress', matchField: 'keyword', matchValue: 'a colour' })],
    ['answered', (t3, inbox) => answer(inbox, t3.askId, 'Blue')],
    ['answered, and the agent was done', async (t3, inbox) => {
      await answer(inbox, t3.askId, 'Blue');
      t3.agent(DONE);
      await later();
    }],
    ['answered in T3', (t3, inbox) => { t3.person('Blue.'); return closes(inbox, t3.askId, 'answered_in_t3'); }],
    ['replaced by another question', (t3, inbox) => {
      t3.otherAgent('Go on.');
      t3.agent(NEEDS('Pick a size'));
      return closes(inbox, t3.askId, 'asked_again_later');
    }],
    ['closed by the DONE of the same run', (t3, inbox) => { t3.agent(DONE); return closes(inbox, t3.askId, 'superseded_in_t3'); }],
  ];

  it.each(closings)('stays open after it was %s, and takes an answer', async (_how, close) => {
    const { t3, inbox: first, start } = await studio({ own });
    await vi.waitFor(() => expect(cardOf(first, t3.askId)?.status).toBe('open'), { timeout: 5000 });
    await close(t3, first);
    expect(['done', 'hidden']).toContain(cardOf(first, t3.askId).status);
    await reopen(first, t3.askId);
    await looks(t3, first);
    expect(cardOf(first, t3.askId).status).toBe('open');
    // The agent goes on with other things, asks something else, and Dusk starts again.
    t3.otherAgent('The logo is ready.');
    t3.agent(DONE);
    t3.otherAgent('Go on.');
    t3.agent(NEEDS('Pick a font'));
    await vi.waitFor(async () => expect(await first.linked()).toContain('Pick a font'), { timeout: 5000 });
    await first.close();
    const again = await start();
    await looks(t3, again);
    expect(cardOf(again, t3.askId).status).toBe('open');
    const before = t3.answers().length;
    await answer(again, t3.askId, 'Red');
    expect(t3.answers().slice(before).map(withoutReplyContext)).toEqual([`[Re: ${COLOUR}]\n\nRed`]);
    await looks(t3, again);
    expect(cardOf(again, t3.askId)).toMatchObject({ status: 'done', resolutionNote: 'Red' });
    // Only that question had an answer.
    expect(await again.linked()).toEqual(['Pick a font']);
  });

  it.each<[string, (t3: FakeT3) => unknown]>([
    ['is at work on that', () => {}],
    ['ended well after that', (t3) => t3.agent('It is in the store.')],
    ['was done after that', (t3) => t3.agent(DONE)],
    ['failed again after that', (t3) => t3.fails()],
  ])('stays open when it told of a failed run that they answered, and the agent %s', async (_what, happens) => {
    const { t3, inbox: first, start } = await studio({ own, text: 'Ready when you are.' });
    t3.state.works = true;
    t3.person('Build the app.');
    t3.fails();
    await first.shows('The run stopped');
    const [{ id }] = first.store.listCards('open');
    const card = (inbox: Inbox) => inbox.store.getCardById(id)!;
    const press = async (inbox: Inbox, route: string, body: object) => {
      const { status: expectedStatus, updatedAt: expectedUpdatedAt } = card(inbox);
      expect(await post(inbox, card(inbox), route, { expectedStatus, expectedUpdatedAt, ...body })).toMatchObject({ status: 200, ok: true });
    };
    await press(first, 'reply', { message: 'Build it again.', clientRequestId: randomUUID() });
    expect(card(first).status).toBe('done');
    happens(t3);
    await looks(t3, first);
    expect(card(first).status).toBe('done');
    await press(first, 'status', { status: 'open' });
    await looks(t3, first);
    expect(card(first).status).toBe('open');
    await first.close();
    const again = await start();
    await looks(t3, again);
    expect(card(again).status).toBe('open');
    await press(again, 'reply', { message: 'Use the old key.', clientRequestId: randomUUID() });
    expect(t3.answers().at(-1)).toContain('Use the old key.');
    await looks(t3, again);
    expect(card(again)).toMatchObject({ status: 'done', resolutionNote: 'Use the old key.' });
  });
});

describe('a card of a linked machine that is opened again by hand', { timeout: 60_000 }, () => {
  it('takes the answer at once, and closes with one that is given in T3', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    await answer(inbox, t3.askId, 'Blue');
    await reopen(inbox, t3.askId);
    await answer(inbox, t3.askId, 'Red');
    expect(t3.answers()).toEqual(['Blue', 'Red']);
    await reopen(inbox, t3.askId);
    await looks(t3, inbox);
    expect(cardOf(inbox, t3.askId).status).toBe('open');
    t3.person('Green after all.');
    await closes(inbox, t3.askId, 'answered_in_t3');
  });

  it('closes when a person goes back in T3 to before the question, and stays when they open it after that', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    t3.otherAgent('Go on.');
    const size = t3.agent(NEEDS('Pick a size'));
    await inbox.shows('Pick a size');
    await status(inbox, size, 'done');
    await reopen(inbox, size);
    await looks(t3, inbox);
    expect(cardOf(inbox, size).status).toBe('open');
    t3.goesBack(1);
    await closes(inbox, size, 'superseded_in_t3');
    await reopen(inbox, size);
    await looks(t3, inbox);
    expect(cardOf(inbox, size).status).toBe('open');
  });

  it('shows the newer question when the agent asks the same again, as one card', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    await answer(inbox, t3.askId, 'Blue');
    await reopen(inbox, t3.askId);
    const { id } = cardOf(inbox, t3.askId);
    const again = t3.agent(NEEDS(COLOUR));
    await vi.waitFor(() => expect(cardOf(inbox, again)).toMatchObject({ id, status: 'open' }), { timeout: 5000 });
    await looks(t3, inbox);
    expect(await inbox.linked()).toEqual([COLOUR]);
    await answer(inbox, again, 'Red');
    await looks(t3, inbox);
    expect(await inbox.linked()).toEqual([]);
  });

  it('stays open when T3 does not list its thread, and an answer says why it cannot go until it does', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    t3.state.archivedAt = at(9);
    t3.update();
    await closes(inbox, t3.askId, 'archived_or_deleted');
    await reopen(inbox, t3.askId);
    await looks(t3, inbox);
    const refused = await post(inbox, cardOf(inbox, t3.askId), 'reply', { message: 'Blue', clientRequestId: randomUUID() });
    expect(refused).toMatchObject({ status: 409, error: 'This thread was archived, settled, deleted or moved to another machine in T3.' });
    expect(cardOf(inbox, t3.askId).status).toBe('open');
    t3.state.archivedAt = null;
    await looks(t3, inbox);
    await answer(inbox, t3.askId, 'Blue');
    expect(t3.answers()).toHaveLength(1);
  });

  it('closes with its thread when that is archived after it was opened again', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    await answer(inbox, t3.askId, 'Blue');
    await reopen(inbox, t3.askId);
    t3.state.archivedAt = at(9);
    t3.update();
    await closes(inbox, t3.askId, 'archived_or_deleted');
  });

  it('stays open when its machine was taken out of Connections, and an answer says so', async () => {
    const { t3, inbox } = await studio();
    await inbox.shows(COLOUR);
    await inbox.app.inject({ method: 'DELETE', url: '/api/environments/studio' });
    await closes(inbox, t3.askId, 'machine_removed');
    await reopen(inbox, t3.askId);
    await inbox.environments.checkLocal();
    expect(cardOf(inbox, t3.askId).status).toBe('open');
    expect(await post(inbox, cardOf(inbox, t3.askId), 'reply', { message: 'Blue', clientRequestId: randomUUID() }))
      .toMatchObject({ status: 409, error: 'Studio is no longer in Machines.' });
  });
});

describe('what the messages of a thread say of its question', () => {
  type Who = 'agent' | 'another agent' | 'person' | 'question back';
  /** Who wrote it, in which run, and what. The first one asks. */
  type Step = [who: Who, run: number, text?: string];
  const DUE = block('NEEDS YOU', COLOUR, 'use blue at 14:02 PKT');
  const FAILED = 'The upload broke.\n\nFAILED';
  const messages = (steps: Step[], named: boolean): Message[] => steps.map(([who, run, text = 'Go on.'], i) => ({
    id: who === 'question back' ? `back-${i}` : `m${i}`, role: who === 'agent' ? 'assistant' : 'user', text,
    createdBy: who === 'agent' || who === 'another agent' ? 'agent' : 'user', createdAt: at(i), updatedAt: at(i), ...(named && { runId: `run-${run}` }),
  }));
  /** Whether the question stands, as Dusk holds the thread, as it weighs a card, and as an answer that sets out reads it. */
  const stands = (sent: Message[], { doneRuleFrom = 0, reopenedAt = null as string | null } = {}) => {
    const ask = { kind: 'closing' as const, askId: 'm0', askAt: at(0), reopenedAt };
    const asides = sent.filter(({ id }) => id.startsWith('back-')).map(({ id, updatedAt }) => ({ id, at: Date.parse(updatedAt) }));
    const evidence = { ...emptyEvidence(), doneRuleFrom };
    noteWindow(evidence, sent);
    const held = withAsides(evidence, asides);
    return { holds: reopenedAt ? undefined : openClosingAsks(held).some(({ id }) => id === 'm0'), weighs: closureOf(ask, held) === null,
      answers: closedIn(ask, sent, [], { ...emptyEvidence(), doneRuleFrom }, asides) === null };
  };
  const all = (stand: boolean) => ({ holds: stand, weighs: stand, answers: stand });

  const threads: [string, boolean, Step[]][] = [
    ['a DONE to another agent', true, [['agent', 1, NEEDS(COLOUR)], ['another agent', 2], ['agent', 2, DONE]]],
    ['a DONE to each of two', true, [['agent', 1, NEEDS(COLOUR)], ['another agent', 2], ['agent', 2, DONE], ['another agent', 3], ['agent', 3, DONE]]],
    ['the work going on', true, [['agent', 1, NEEDS(COLOUR)], ['agent', 1, RUNNING], ['another agent', 2], ['agent', 2, RUNNING]]],
    ['the work going on, and then a DONE to another agent', true, [['agent', 1, NEEDS(COLOUR)], ['agent', 1, RUNNING], ['another agent', 2], ['agent', 2, DONE]]],
    ['a DONE in one go with it', false, [['agent', 1, NEEDS(COLOUR)], ['agent', 1, DONE]]],
    ['a DONE to a message that came in while it was asked', true, [['agent', 1, NEEDS(COLOUR)], ['another agent', 1], ['agent', 1, DONE]]],
    ['a DONE to another agent after its default was due', false, [['agent', 1, DUE], ['another agent', 2], ['agent', 2, DONE]]],
    ['a DONE to a question back after its default was due', true, [['agent', 1, DUE], ['question back', 2], ['agent', 2, DONE]]],
    ['a DONE to a question back, and one to another agent after its default was due', false,
      [['agent', 1, DUE], ['question back', 2], ['agent', 2, DONE], ['another agent', 3], ['agent', 3, DONE]]],
    ['another question', false, [['agent', 1, NEEDS(COLOUR)], ['another agent', 2], ['agent', 2, NEEDS('Pick a size')]]],
    ['words of a person after a DONE to another agent', false, [['agent', 1, NEEDS(COLOUR)], ['another agent', 2], ['agent', 2, DONE], ['person', 3, 'Blue.']]],
    ['a failure that the agent got over', false, [['agent', 1, FAILED], ['another agent', 2], ['agent', 2, DONE]]],
    ['a failure that it was asked about', true, [['agent', 1, FAILED], ['question back', 2], ['agent', 2, DONE]]],
  ];
  // More messages than Dusk holds of a thread.
  const onAndOn = (run: number) => Array.from({ length: 250 }, (): Step => ['agent', run, 'Still at it.']);

  it.each(threads)('weighs %s the same everywhere, whether T3 names the runs or not, and however far the agent went on', (_what, stand, steps) => {
    for (const named of [true, false]) {
      expect(stands(messages(steps, named))).toEqual(all(stand));
      expect(stands(messages([...steps, ...onAndOn(steps.at(-1)![1])], named))).toEqual(all(stand));
    }
  });

  it('knows what a DONE answers however long the agent was at it', () => {
    const steps: Step[] = [['agent', 1, DUE], ['question back', 2], ['agent', 2, DONE], ['question back', 3], ...onAndOn(3), ['agent', 3, DONE]];
    expect(stands(messages(steps, true))).toEqual(all(true));
    expect(stands(messages([...steps, ['another agent', 4], ...onAndOn(4), ['agent', 4, DONE]], true))).toEqual(all(false));
  });

  it('reads a DONE from before the rule by the old one', () => {
    const read = messages([['agent', 1, NEEDS(COLOUR)], ['another agent', 2], ['agent', 2, DONE], ['another agent', 3], ['agent', 3, DONE]], true);
    expect(stands(read, { doneRuleFrom: Date.parse(at(2)) })).toEqual(all(true));
    expect(stands(read, { doneRuleFrom: Date.parse(at(2)) + 1 })).toEqual(all(false));
    expect(stands(read, { doneRuleFrom: undefined })).toEqual(all(true));
    expect(stands(read, { doneRuleFrom: Infinity })).toEqual(all(false));
  });

  it('closes a question that was opened again only with what a person writes after that', () => {
    const steps: Step[] = [['agent', 1, NEEDS(COLOUR)], ['person', 2, 'Blue.'], ['agent', 2, DONE], ['another agent', 3], ['agent', 3, NEEDS('Pick a size')]];
    const opened = { weighs: true, answers: true };
    expect(stands(messages(steps, true), { reopenedAt: at(2) })).toMatchObject(opened);
    expect(stands(messages([...steps, ...onAndOn(3)], true), { reopenedAt: at(2) })).toMatchObject(opened);
    expect(stands(messages(steps, true), { reopenedAt: at(0) })).toMatchObject({ weighs: false, answers: false });
    expect(stands(messages([...steps, ['person', 4, 'Green.']], true), { reopenedAt: at(2) })).toMatchObject({ weighs: false, answers: false });
  });
});
