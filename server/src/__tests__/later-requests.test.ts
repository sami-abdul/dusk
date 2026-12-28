import { READER_BOUNDS } from '../adapters/t3-history.js';
import { onTestFinished, afterEach, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import type { ReadEnding } from '../asks/endings.js';
import { askPlan, item } from './fixtures/asks.js';
import { anotherMachine, ownHistory, at, cleanUp, database, dusk, later, listed, said } from './fixtures/linked-machine.js';

afterEach(cleanUp);
const wait = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const ASKS = 'Ready for you.\n\nNEEDS YOU\nNeeds operator:\n1. Which colour for the menu, green or blue?\n2. Can you look at the start page?\nDefault: wait';
const NEW = 'The menu is green and the start page is fine.\n\nOnly the account owner can lift the lock.';

const REPORT = 'The menu is green and the start page is fine. The sign fits.\nShop photos: **Accept.** Both fixes are merged.';
const open = (app: Awaited<ReturnType<typeof dusk>>) => app.store.listCards('open').map((c) => c.askMessageId).sort();

async function shop(local: boolean, readEnding: ReadEnding, report = false, full = false) {
  const { askWaitMs } = READER_BOUNDS;
  Object.assign(READER_BOUNDS, { askWaitMs: 100 });
  onTestFinished(() => { Object.assign(READER_BOUNDS, { askWaitMs }); });
  const path = database();
  const seed = new Store(path);
  seed.setMeta('done_rule_from', at(0));
  if (full) seed.setMeta('plan_checked_endings', JSON.stringify(Array(12).fill(Date.now())));
  seed.close();
  const t3 = await anotherMachine();
  const row = listed('shop', 'Shop', { updatedAt: at(5), latestRunCompletedAt: at(5), latestRunStartedAt: at(3), latestRunId: 'run:shop:2' });
  const messages = [said('start', 'user', 'Build the shop.', 0), said('ask', 'assistant', ASKS, 1),
    ...(report ? [said('sign', 'assistant', 'Making the sign.\n\nRUNNING\nNeeds operator: Which size for the sign?\nDefault: wait', 2)] : []),
    { ...said('scheduled-task-message:tick', 'user', 'Check the shop.', 3), scheduledTaskId: 'task-1' },
    said('new', 'assistant', report ? REPORT : NEW, report ? 5 : 4),
    ...(report ? [] : [said('after', 'assistant', 'The job finished.', 5)])];
  t3.hold(row, messages);
  const plan = askPlan();
  const own = local ? ownHistory() : null;
  own?.hold(row, messages);
  const start = async () => {
    const app = await dusk(t3, path, own?.config, undefined, { readEnding, readAsk: plan.readAsk });
    await app.shows('Shop');
    await later();
    await app.sync.syncNow(true);
    return app;
  };
  return { start, plan };
}

it.each([[true, true], [true, false], [false, true], [false, false]])(
  'keeps one copy of a later request through a restart, local %s, earlier card settled %s', { timeout: 30_000 }, async (local, settled) => {
    const quote = 'owner can lift the lock.';
    const { start, plan } = await shop(local, async (prompt) => ({ data: { quote: prompt.includes('job finished') ? '' : quote }, by: 'plan' }));
    const d = await start();
    await wait(() => expect(plan.asked).toHaveLength(1));
    expect(open(d)).toEqual(['ask']);
    plan.says((say) => ({
      guesses: (settled ? [1, 2] : [1]).map((guess) => ({ guess, is: 'settled' as const, line: say('The menu is green')[0] })),
      items: [item(say('Only the account owner'), { ask: 'Lift the lock.', kind: 'do' })],
    }));
    const expected = settled ? ['new'] : ['ask', 'new'];
    await wait(() => expect(open(d)).toEqual(expected));
    await d.sync.syncNow(true);
    expect(open(d)).toEqual(expected);
    await d.close();
    const next = await start();
    await wait(() => expect(open(next)).toEqual(expected));
    await next.sync.syncNow(true);
    expect(open(next)).toEqual(expected);
    expect(next.store.listCards('open').find((c) => c.askMessageId === 'new')?.summary).toBe(quote);
  });

it.each([true, false])('two readings share one check of a report, local %s', { timeout: 20_000 }, async (local) => {
  const check = Promise.withResolvers<Awaited<ReturnType<ReadEnding>>>();
  const read = vi.fn<ReadEnding>(() => check.promise);
  const { start, plan } = await shop(local, read, true);
  const d = await start();
  await wait(() => expect(plan.asked).toHaveLength(2));
  expect(open(d)).toEqual(['ask', 'sign']);
  for (const [i, { question }] of plan.asked.entries()) {
    const sign = question.messages[question.asked].id === 'sign';
    plan.says((at) => ({
      guesses: (sign ? [1] : [1, 2]).map((guess) => ({ guess, is: 'settled' as const, line: at(sign ? 'The sign fits' : 'The menu is green')[0] })),
      items: [item(at('Accept.'), { ask: 'Accept the shop photos?' })],
    }), i);
  }
  await wait(() => expect(read).toHaveBeenCalledOnce());
  await later();
  expect(open(d)).toEqual(['ask', 'sign']);
  check.resolve({ data: { quote: '' }, by: 'plan' });
  await wait(() => expect(open(d)).toEqual([]));
  expect(read).toHaveBeenCalledOnce();
  expect(JSON.parse(d.store.getMeta('plan_checked_endings')!)).toHaveLength(1);
});

it.each([[true, true], [true, false], [false, true], [false, false]])(
  'makes no card on a missing answer, local %s, budget full %s', { timeout: 20_000 }, async (local, full) => {
    let first = true;
    const { start, plan } = await shop(local, async () => first ? { none: 'failed', why: 'busy' } : { data: { quote: '' }, by: 'plan' }, false, full);
    const d = await start();
    const answer = () => plan.says((at) => ({
      guesses: [1, 2].map((guess) => ({ guess, is: 'settled' as const, line: at('The menu is green')[0] })),
      items: [item(at('Only the account owner'), { kind: 'do' })],
    }));
    await wait(() => expect(plan.asked).toHaveLength(1));
    answer();
    const thread = local ? 'shop' : '@studio/shop';
    await wait(() => expect(d.store.asksRead.get(thread, 'ask')?.activity).toBeNull());
    expect(open(d)).toEqual(['ask']);
    first = false;
    d.store.setMeta('plan_checked_endings', '[]');
    await d.close();
    const next = await start();
    await wait(() => expect(plan.asked).toHaveLength(2));
    answer();
    await wait(() => expect(open(next)).toEqual([]));
  });
