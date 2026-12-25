import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { THIS_COMPUTER } from '../own-devices.js';
import { setPersonTimeZone } from '../person-time.js';
import { forAsk, replyIds } from '../t3-host/reply-ids.js';
import type { ReadAnswer } from '../answers/question.js';
import { Store } from '../db.js';
import { plan as answerPlan } from './fixtures/answers.js';
import { askPlan, item, when } from './fixtures/asks.js';
import { anotherMachine, at, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said, type Said } from './fixtures/linked-machine.js';

/** What a plan reads of an ask, on the cards of the whole app: the ones of a paired machine and those of this computer. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));
afterEach(cleanUp);

const ASK = 'Merge the branch?';
const TITLE = 'New shop';
const TASK = [said('task', 'user', 'Do the page.', 0), said('begins', 'assistant', 'I begin with the page.', 1)];
const ASKS = said('asks', 'assistant', NEEDS(ASK), 3);
/** The same in plain words, and with a day. */
const IN_WORDS = { ...ASKS, text: `The page is ready.\n\n${ASK}` };
const FROM_TUESDAY = { ...ASKS, text: `You can do it from Tuesday on.\n\n${NEEDS(ASK)}` };
/** What another agent sends to it, and what it says then. */
const TOLD: Said = { ...said('told', 'user', 'Merge it, I looked at it.', 8), createdBy: 'agent', senderThreadId: 'the-other-one' };
const MERGED = said('merged', 'assistant', 'The branch is merged, the build is green.', 9);

type Where = 'a paired machine' | 'this computer';

/** T3 with one thread, whose agent asks once Dusk is there, and a plan that reads it. */
async function shop(where: Where, withPlan = true, asks: Said = ASKS, readAnswer?: ReadAnswer) {
  const t3 = where === 'a paired machine' ? await anotherMachine() : null;
  const own = t3 ? null : ownHistory();
  const dbPath = database();
  const plan = askPlan();
  let messages: Said[] = [];
  const row = () => {
    const wrote = (which: (one: Said) => boolean) => messages.filter((one) => one.role === 'user' && which(one)).at(-1)!.createdAt;
    const { updatedAt, streaming } = messages.at(-1)!;
    return listed('shop', TITLE, { latestUserMessageAt: wrote(() => true), latestUserAuthoredMessageAt: wrote(({ createdBy, scheduledTaskId }) => createdBy === 'user' && !scheduledTaskId),
      latestRunStartedAt: wrote(() => true), latestRunCompletedAt: streaming ? null : updatedAt, updatedAt,
      ...(streaming && { status: 'running', activeRunId: 'run:shop:1' }) });
  };
  /** A message with the ID of one that is there takes its place. While the last one is not whole, the agent works. */
  const holds = (...said: Said[]) => {
    messages = [...messages.filter(({ id }) => !said.some((one) => one.id === id)), ...said];
    (t3 ?? own)!.hold(row(), messages);
    const { createdAt, streaming } = messages.at(-1)!;
    own?.change(`DELETE FROM orchestration_v2_projection_runs; ${streaming ? `INSERT INTO orchestration_v2_projection_runs
      VALUES ('run:shop:1', 'shop', 1, 'claude', 'claudeAgent', 'running', '${createdAt}', NULL, '{"startedAt":"${createdAt}"}')` : ''}`);
  };
  const passes = async () => {
    await later();
    await inbox.sync.syncNow(true);
    // The reader looks a moment after the last change.
    await new Promise((resolve) => { setTimeout(resolve, 600); });
  };
  const start = (isAsked = withPlan) => dusk(t3, dbPath, own?.config, undefined, { ...(isAsked && { readAsk: plan.readAsk }), readAnswer });
  holds(...TASK);
  if (own) {
    // Signed up before the ask, so that this alerts it.
    const seed = new Store(dbPath);
    seed.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
    seed.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(at(0));
    seed.close();
  }
  let inbox = await start();
  await passes();
  const d = {
    ...plan, passes, t3,
    get inbox() { return inbox; },
    card: async () => (await inbox.board())[TITLE],
    /** Messages are written now, and Dusk hears of them. */
    async writes(...said: Said[]) {
      holds(...said.map((one, index) => {
        const now = new Date(Date.now() + index).toISOString();
        return { ...one, createdAt: now, updatedAt: now };
      }));
      if (t3) t3.send(t3.updated(row()));
      else own!.stores(5000 * messages.length);
      await passes();
    },
    /** Dusk stops, and starts again with a plan or without one. */
    async restarts(isAsked = withPlan) {
      await inbox.close();
      inbox = await start(isAsked);
      await passes();
    },
  };
  await d.writes(asks);
  return d;
}

describe.each(['a paired machine', 'this computer'] as const)('an ask of %s that a plan reads', { timeout: 60_000 }, (where) => {
  it('rings once it is read, closes when it was settled elsewhere, and stays closed', async () => {
    const d = await shop(where);
    const { id } = await d.card();
    expect([d.asked.length, d.inbox.alerts, (await d.card()).status]).toEqual([1, [], 'open']);
    d.says((say) => [item(say(ASK))]);
    await vi.waitFor(() => expect(d.inbox.alerts).toEqual([id]));
    await d.writes(TOLD, MERGED);
    expect([d.asked.length, (await d.card()).status]).toEqual([2, 'open']);
    d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('The branch is merged')[0] }] }));
    const closed = { id, status: 'done', resolutionNote: 'agent_wrote: The branch is merged, the build is green.' };
    await vi.waitFor(async () => expect(await d.card()).toMatchObject(closed));
    const { counts, workstreams } = (await d.inbox.call('GET', '/snapshot')).body;
    expect([counts.needsYou, workstreams]).toMatchObject([0, [{ title: TITLE, status: 'idle', blockedOnMeCount: 0 }]]);
    await d.passes();
    expect(d.inbox.alerts).toEqual([id]);
    await d.restarts();
    expect(await d.card()).toMatchObject(closed);
    expect([d.asked.length, d.inbox.alerts]).toEqual([2, []]);
  });

  it('stays and rings when the agent itself says that it needs the person, whatever the plan calls it', async () => {
    const d = await shop(where);
    d.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }] }));
    const { id } = await d.card();
    await vi.waitFor(() => expect(d.inbox.alerts).toEqual([id]));
    await d.passes();
    expect((await d.card()).status).toBe('open');
  });

  it('stays open for who opens it again', async () => {
    const d = await shop(where);
    d.says((say) => [item(say(ASK))]);
    await d.writes(TOLD, MERGED);
    const settled = () => d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('The branch is merged')[0] }] }));
    settled();
    await vi.waitFor(async () => expect((await d.card()).status).toBe('done'));
    const { id } = await d.card();
    expect((await d.inbox.call('POST', `/cards/${encodeURIComponent(id)}/status`, { status: 'open' })).status).toBe(200);
    await d.passes();
    expect((await d.card()).status).toBe('open');
    await d.writes(said('more', 'assistant', 'I look at the header now.', 12));
    expect(d.asked).toHaveLength(3);
    settled();
    await d.passes();
    expect(await d.card()).toMatchObject({ id, status: 'open' });
  });

  it('shows the day that the conversation names, which every later pass leaves as it is', async () => {
    const d = await shop(where, true, FROM_TUESDAY);
    d.says((say) => [item(say(ASK), { needed: when(say('from Tuesday on'), 'Tue', '', 'from') })]);
    const needed = { is: 'from', saidBy: 'agent', messageId: 'asks' };
    await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'open', items: [{ needed }] }));
    const { items, dueAt } = await d.card();
    await d.passes();
    await d.restarts();
    expect(await d.card()).toMatchObject({ status: 'open', items, dueAt });
  });

  it('reads a message once it is whole, and takes what a schedule wrote for no word of the person', async () => {
    const d = await shop(where, false);
    const daily = { ...said('scheduled-task-message:daily:1', 'user', 'Merge what is ready.', 7), scheduledTaskId: 'daily' };
    await d.writes(daily, TOLD, { ...MERGED, text: 'The branch is', streaming: true });
    await d.restarts(true);
    const read = () => d.asked.at(-1)!.question.messages.map(({ id, by, text }) => [id, by, text]).slice(2);
    const before = [['asks', 'agent', NEEDS(ASK)], [daily.id, 'other', daily.text], ['told', 'other', TOLD.text]];
    expect([d.asked.length, read()]).toEqual([1, before]);
    d.says((say) => [item(say(ASK))]);
    await d.writes(MERGED);
    expect([d.asked.length, read()]).toEqual([2, [...before, ['merged', 'agent', MERGED.text]]]);
  });

  it('reads the newest message too when T3 holds on to a run that is long over', async () => {
    const d = await shop(where, false);
    await d.writes(TOLD, { ...MERGED, streaming: true });
    const { now } = Date;
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 11 * 60_000);
    await d.restarts(true);
    expect(d.asked.at(-1)?.question.messages.at(-1)).toMatchObject({ id: 'merged', text: MERGED.text });
  });

  it('settles nothing with an answer that another inbox sent to another ask', async () => {
    const d = await shop(where);
    d.says((say) => [item(say(ASK))]);
    const { messageId } = forAsk(replyIds('reply', 'a card', 'a press', 'Yes, go on.'), 'an-ask-from-before');
    await d.writes(said(messageId, 'user', 'Yes, go on.', 8), said('goes-on', 'assistant', 'I go on with the header.', 9));
    expect(d.asked).toHaveLength(2);
    d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('Yes, go on')[0] }] }));
    await d.passes();
    expect((await d.card()).status).toBe('open');
  });

  it('leaves what the person put off without a day to their own next words, whatever the agent writes', async () => {
    const answers = answerPlan();
    const d = await shop(where, true, ASKS, answers.readAnswer);
    d.says((say) => [item(say(ASK))]);
    const later = 'Not now, I will come back to it.';
    await d.writes(said('later', 'user', later, 8));
    expect(answers.asked).toHaveLength(1);
    answers.says({}, { moved: { 1: { words: later, day: '' } } });
    await d.writes(said('fine', 'assistant', 'Fine, nothing is needed until then.', 9));
    // Dusk looks at once after a start, and otherwise a minute after somebody's words were read.
    await d.restarts();
    expect(d.asked.at(-1)!.question.messages.at(-1)).toMatchObject({ id: 'fine' });
    d.says((say) => ({ guesses: [{ guess: 1, is: 'settled', line: say('Fine, nothing')[0] }] }));
    await d.passes();
    expect(await d.card()).toMatchObject({ status: 'open', items: [{ ask: ASK }], keptBy: { quote: later } });
    await d.writes(said('go', 'user', 'Merge it now.', 10));
    answers.says({ 1: 'Merge it now.' });
    await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'done', resolutionNote: 'Merge it now.' }));
  });

  it('leaves the cards as the rules made them while no plan may read, and rings at once', async () => {
    const d = await shop(where, false);
    const { id } = await d.card();
    expect(await d.card()).toMatchObject({ status: 'open', items: [{ ask: ASK }] });
    expect(d.inbox.alerts).toEqual([id]);
  });
});

it('closes without a sound what was no ask at all, sends what somebody typed there meanwhile, and lets nobody press a default unseen', async () => {
  const d = await shop('a paired machine', true, IN_WORDS);
  d.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }] }));
  await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'done', resolutionNote: 'no_operator_action_needed' }));
  await d.passes();
  expect(d.inbox.alerts).toEqual([]);
  const { id, askMessageId: expectedAskMessageId } = await d.card();
  const post = (what: string, body: object) => d.inbox.call('POST', `/cards/${encodeURIComponent(id)}/${what}`, { clientRequestId: randomUUID(), expectedAskMessageId, ...body });
  const decide = (...decisions: object[]) => post('decide', { decisions: decisions.map((one, index) => ({ index, expectedPriorAnsweredAt: null, ...one })) });
  for (const press of [() => post('take-default', {}), () => decide({ choice: 'default' }), () => decide({ choice: 'approve' })]) {
    expect(await press()).toMatchObject({ status: 409, body: { error: expect.stringContaining('closed because nothing on it waits for you any more') } });
  }
  expect(d.t3!.state.answers).toEqual([]);
  expect(await post('reply', { message: 'Merge it after lunch.' })).toMatchObject({ status: 200, body: { ok: true, keptOpen: false, askSuperseded: false } });
  expect(await decide({ choice: 'override', overrideText: 'Not before three.' })).toMatchObject({ status: 200, body: { ok: true } });
  // The agent does not wait for it any more, so the words say what they are about.
  const about = `shop: [Re: The page is ready. ${ASK}]`;
  expect(d.t3!.state.answers).toEqual([`${about}\n\nMerge it after lunch.`, `${about}\n\nNot before three.`]);
  expect((await d.card()).status).toBe('done');
});

it('tells of all that a machine brings with one alert, once each ask of it is read', async () => {
  const t3 = await anotherMachine();
  const plan = askPlan();
  const pages = ['One', 'Two', 'Three'];
  for (const page of pages) {
    t3.hold(listed(page, `Page ${page}`, { latestRunCompletedAt: at(3), updatedAt: at(3) }), [said(`task-${page}`, 'user', 'Do the page.', 0), said(`asks-${page}`, 'assistant', `It is ready.\n\nShall I publish page ${page}?`, 3)]);
  }
  const d = await dusk(t3, undefined, {}, undefined, { readAsk: plan.readAsk });
  const read = async (count: number) => vi.waitFor(() => expect(plan.asked).toHaveLength(count), { timeout: 5000 });
  await read(2);
  plan.says((say) => [item(say('Shall I publish'))], 0);
  await read(3);
  plan.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }] }), 1);
  await d.sync.syncNow(true);
  await later();
  expect(d.alerts).toEqual([]);
  plan.says((say) => [item(say('Shall I publish'))], 2);
  await vi.waitFor(() => expect(d.alerts).toHaveLength(1), { timeout: 5000 });
  await d.sync.syncNow(true);
  await later();
  expect(d.alerts).toHaveLength(1);
  expect(JSON.parse(String(vi.mocked(webpush.sendNotification).mock.lastCall![1])).title).toBe('Studio: 2 cards need you');
});
