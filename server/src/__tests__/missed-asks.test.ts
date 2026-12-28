import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { type ReadEnding } from '../asks/endings.js';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { endingHash } from '../asks/readings.js';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { readableText } from '../long-texts.js';
import { askPlan, item } from './fixtures/asks.js';
import { anotherMachine, at, cleanUp, database, DONE, dusk, later, listed, NEEDS, ownHistory, said, type Machine } from './fixtures/linked-machine.js';

afterEach(cleanUp);

const ASK = 'Only the account owner can lift the lock.';
const REPORT = 'The export contains all ten entries.';
const OFFER = 'The total now includes the shipping cost, and all tests pass. Want me to add a note to the changelog as well?';
const answer = (quote: string) => ({ data: { quote }, by: 'Test plan' });
function hold(t3: Machine, id: string, text = ASK, minute = 1, extra = {}) {
  t3.hold(listed(id, id, { updatedAt: at(minute), latestRunCompletedAt: at(minute), latestRunStartedAt: at(minute - 1),
    latestUserAuthoredMessageAt: at(minute - 1), ...extra }),
  [said(id + '-start', 'user', 'Prepare the export.', minute - 1), said(id + '-end', 'assistant', text, minute)]);
}
const wait = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 2500 });

it('checks only eligible endings, newest first, and keeps both answers after a restart', async () => {
  expect(readPlainAsk(ASK)).toBeNull();
  expect(readPlainAsk(OFFER)?.offer).toBe(true);
  const t3 = await anotherMachine();
  hold(t3, 'report', REPORT);
  hold(t3, 'lock', ASK, 2);
  t3.messages.get('lock')!.unshift(said('earlier', 'assistant', 'Which export do you need?', 0));
  hold(t3, 'offer', OFFER, 3);
  hold(t3, 'old', ASK, -4500);
  hold(t3, 'running', ASK, 4, { status: 'running', activeRunId: 'run:running:1' });
  hold(t3, 'failed', ASK, 4, { status: 'failed' });
  hold(t3, 'snoozed', ASK, 4, { snoozedUntil: at(500) });
  hold(t3, 'done', DONE);
  hold(t3, 'closing', NEEDS('Choose a colour'));
  hold(t3, 'child', ASK, 4, { parentThreadId: 'other' });
  t3.asks(listed('form', 'form'), [], {}, [said('form-end', 'assistant', ASK, 4)]);
  t3.hold(listed('after', 'after', { latestUserAuthoredMessageAt: at(4) }), [said('a', 'assistant', ASK, 1), said('b', 'user', 'Wait.', 4)]);
  t3.hold(listed('stream', 'stream'), [{ ...said('a', 'assistant', ASK, 1), streaming: true }]);
  const db = database();
  const wattsonDir = path.join(path.dirname(db), 'kit');
  mkdirSync(wattsonDir);
  const readEnding = vi.fn<ReadEnding>(async (prompt) => answer(prompt.includes(ASK) ? ASK : ''));
  const d = await dusk(t3, db, { wattsonDir }, undefined, { readEnding });
  await wait(() => expect(readEnding).toHaveBeenCalledTimes(3));
  expect(readEnding.mock.calls.map(([, about]) => JSON.parse(about.key.split('\n')[1])[0])).toEqual(['@studio/offer', '@studio/lock', '@studio/report']);
  expect(readEnding.mock.calls[1][0]).toContain('Prepare the export.');
  expect(readEnding.mock.calls[2][0]).not.toContain('Prepare the export.');
  const card = (await d.board()).lock;
  expect(card).toMatchObject({ status: 'open', summary: ASK, recommendedDefault: null, askMessageId: 'lock-end' });
  expect(d.alerts).not.toContain(card.id);
  expect(t3.state.answers).toEqual([]);
  await d.close();
  const again = await dusk(null, db, { wattsonDir }, undefined, { readEnding });
  await wait(async () => expect(await again.cards()).toContain('lock'));
  await later();
  expect(readEnding).toHaveBeenCalledTimes(3);
  expect(await again.answer('lock', 'I lifted it.')).toEqual([200, undefined]);
  expect((await again.board()).lock.status).toBe('done');
  expect((await again.call('POST', '/cards/' + encodeURIComponent(card.id) + '/status', { status: 'open' })).status).toBe(200);
  await wait(async () => expect(await again.cards()).toContain('lock'));
});

it('keeps the rules without a plan, promotes an offer and checks an edit under the same ID again', async () => {
  const t3 = await anotherMachine();
  hold(t3, 'lock');
  hold(t3, 'offer', OFFER);
  const db = database();
  const before = await dusk(t3, db);
  await wait(async () => expect(await before.cards()).toEqual(['offer']));
  expect((await before.board()).offer.priority).toBe('low');
  await before.close();
  const readEnding = vi.fn<ReadEnding>(async (prompt) => answer(prompt.includes(OFFER) ? 'Want me to add a note to the changelog as well?' : ''));
  const d = await dusk(null, db, {}, undefined, { readEnding });
  await wait(async () => expect((await d.board()).offer.priority).toBe('normal'));
  await wait(() => expect(readEnding).toHaveBeenCalledTimes(2));
  expect(readPlainAsk(ASK.replace('lock', 'hold'))).toBeNull();
  hold(t3, 'lock', ASK.replace('lock', 'hold'));
  t3.send(t3.updated({ ...t3.rows.get('lock')!, latestVisibleMessage: t3.messages.get('lock')!.at(-1) }));
  await wait(() => expect(readEnding).toHaveBeenCalledTimes(3));
  expect(readEnding.mock.calls[2][0]).toContain('lift the hold');
  expect(await d.cards()).toEqual(['offer']);
});

it('discards the result if a person writes while the plan reads', async () => {
  const t3 = await anotherMachine();
  hold(t3, 'lock');
  const pending = Promise.withResolvers<ReturnType<typeof answer>>();
  const readEnding = vi.fn<ReadEnding>(() => pending.promise);
  const d = await dusk(t3, database(), {}, undefined, { readEnding });
  await wait(() => expect(readEnding).toHaveBeenCalledOnce());
  t3.hold(listed('lock', 'lock', { latestUserAuthoredMessageAt: at(3), updatedAt: at(3) }),
    [said('lock-end', 'assistant', ASK, 1), said('reply', 'user', 'I lifted it.', 3)]);
  t3.drop();
  await wait(() => expect(readEnding.mock.calls[0][1].stillWanted()).toBe(false));
  pending.resolve(answer(ASK));
  await later();
  expect(await d.cards()).toEqual([]);
  expect(d.store.db.prepare('SELECT * FROM ask_endings').all()).toHaveLength(0);
});

it('alerts for a fresh discovery and closes it when the person replies in T3', async () => {
  const t3 = await anotherMachine();
  hold(t3, 'lock', ASK, 125);
  const readEnding = vi.fn<ReadEnding>(async () => answer(ASK));
  const d = await dusk(t3, database(), {}, undefined, { readEnding });
  await wait(async () => expect(await d.cards()).toEqual(['lock']));
  const card = (await d.board()).lock;
  await wait(() => expect(d.alerts).toEqual([card.id]));
  const row = { ...t3.rows.get('lock')!, updatedAt: at(126), latestUserAuthoredMessageAt: at(126) };
  const reply = said('lifted', 'user', 'I lifted it.', 126);
  t3.hold(row, [...t3.messages.get('lock')!, reply]);
  t3.send(t3.updated({ ...row, latestVisibleMessage: reply }));
  await wait(async () => expect(await d.cards()).toEqual([]));
  expect(readEnding).toHaveBeenCalledOnce();
  expect(t3.state.answers).toEqual([]);
});

it('reads a recovered card normally without an open page or a first-start alert', async () => {
  const t3 = await anotherMachine();
  hold(t3, 'lock');
  const plan = askPlan();
  const d = await dusk(t3, database(), {}, undefined, { readEnding: async () => answer(ASK), readAsk: plan.readAsk });
  await wait(() => expect(plan.asked).toHaveLength(1));
  plan.says((say) => [item(say(ASK), { ask: 'Lift the lock.', kind: 'do', guesses: [1] })]);
  await wait(async () => expect((await d.board()).lock.askReading).toBeDefined());
  expect(d.alerts).toEqual([]);
});

it('uses only full text for local history without a second card or alert', { timeout: 15_000 }, async ({ onTestFinished }) => {
  const { askWaitMs } = READER_BOUNDS;
  Object.assign(READER_BOUNDS, { askWaitMs: 100 });
  onTestFinished(() => { Object.assign(READER_BOUNDS, { askWaitMs }); });
  const t3 = await anotherMachine();
  const local = ownHistory();
  const long = 'A finished row '.repeat(1800) + ASK;
  hold(t3, 'lock', long);
  local.hold(t3.rows.get('lock')!, t3.messages.get('lock')!);
  const d = await dusk(t3, database(), local.config, undefined, { readEnding: async () => answer(ASK) });
  await d.shows('lock');
  await wait(async () => expect((await d.board()).lock.summary).toBe(ASK));
  await d.sync.syncNow(true);
  expect(d.store.listCards('open').filter((c) => c.askMessageId === 'lock-end')).toHaveLength(1);
  expect(d.alerts).toEqual([]);
  expect(readableText(long)).not.toBe(long);
  expect(d.store.asksRead.ending('lock', 'lock-end', endingHash(long))).toBe(ASK);
  const edit = long.slice(0, 12_000) + 'X' + long.slice(12_001);
  expect(readableText(edit)).toBe(readableText(long));
  expect(d.store.asksRead.ending('lock', 'lock-end', endingHash(readableText(edit)))).toBeUndefined();
  expect(d.store.asksRead.ending('lock', 'lock-end', endingHash(edit))).toBeUndefined();
});

it('redacts a password when the request falls just before the context window', async () => {
  const t3 = await anotherMachine();
  const secret = 'lemons';
  hold(t3, 'lock', ASK, 13);
  t3.messages.set('lock', [said('prompt', 'assistant', 'Enter the password.', 1), said('word', 'user', secret, 2),
    ...Array.from({ length: 10 }, (_, i) => said('step' + i, 'assistant', 'Checking.', i + 3)), said('lock-end', 'assistant', ASK, 13)]);
  const readEnding = vi.fn<ReadEnding>(async () => answer(''));
  await dusk(t3, database(), {}, undefined, { readEnding });
  await wait(() => expect(readEnding).toHaveBeenCalledOnce());
  expect(readEnding.mock.calls[0][0]).not.toContain(secret);
});

it('gives the plan nothing of what the line above a reply says beside its question', async () => {
  const t3 = await anotherMachine();
  hold(t3, 'lock', ASK, 3);
  t3.messages.set('lock', [said('start', 'assistant', 'Which door?', 1),
    said('word', 'user', '[Re: Which door? | About: Go ahead tomorrow. | From your message of 28 December, 15:37 PKT.]\n\nThe left one.', 2),
    said('lock-end', 'assistant', ASK, 3)]);
  const d = await dusk(t3, database());
  await wait(() => expect(d.environments.endings()).toHaveLength(1));
  expect((await d.environments.endings()[0].conversation())![1].text).toBe('[Re: Which door?]\n\nThe left one.');
});

it('checks a sender visible only in the fresh conversation', async () => {
  const t3 = await anotherMachine();
  hold(t3, 'lock');
  const d = await dusk(t3, database());
  await d.shows('lock');
  await wait(() => expect(d.environments.endings()).toHaveLength(1));
  const one = d.environments.endings()[0];
  Object.assign(t3.messages.get('lock')![0], { createdBy: 'agent', senderThreadId: 'other' });
  expect(await one.conversation()).toBeNull();
});

it.each([true, false])('lets the plan decide only the questions the kit hides, kit installed %s', async (kit) => {
  const t3 = await anotherMachine();
  const words = 'Should I use green or blue?';
  const other = 'Should I use red or yellow?';
  hold(t3, 'colour', words);
  hold(t3, 'other', other);
  hold(t3, 'report', REPORT);
  const db = database();
  const wattsonDir = path.join(path.dirname(db), 'kit');
  if (kit) mkdirSync(wattsonDir);
  const readEnding = vi.fn<ReadEnding>(async (prompt) => answer(prompt.includes(words) ? words : ''));
  const d = await dusk(t3, db, { wattsonDir }, undefined, { readEnding });
  await wait(() => expect(readEnding).toHaveBeenCalledTimes(kit ? 3 : 1));
  await wait(async () => expect(await d.cards()).toEqual(kit ? ['colour'] : ['colour', 'other']));
  expect(readEnding.mock.calls.some(([prompt]) => prompt.includes(words))).toBe(kit);
  expect((await d.board()).colour.summary).toBe(words);
});

it('keeps a bare reply private on both discovery and the ordinary read of the new card', async () => {
  const t3 = await anotherMachine();
  hold(t3, 'lock');
  const hidden = 'lemons';
  t3.messages.set('lock', [said('word', 'user', hidden, 0), said('lock-end', 'assistant', ASK, 1)]);
  const plan = askPlan();
  const readEnding = vi.fn<ReadEnding>(async () => answer(ASK));
  await dusk(t3, database(), {}, undefined, { readEnding, readAsk: plan.readAsk });
  await wait(() => expect(plan.asked).toHaveLength(1));
  plan.says((say) => [item(say(ASK), { ask: 'Lift the lock.', kind: 'do', guesses: [1] })]);
  for (const prompt of [readEnding.mock.calls[0][0], plan.asked[0].question.prompt]) {
    expect(prompt).toContain(ASK);
    expect(prompt).not.toContain(hidden);
  }
});
