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

it.each([[true, true], [true, false], [false, true], [false, false]])(
  'keeps one copy of a later request through a restart, local %s, earlier card settled %s', { timeout: 30_000 }, async (local, settled) => {
    const { askWaitMs } = READER_BOUNDS;
    Object.assign(READER_BOUNDS, { askWaitMs: 100 });
    onTestFinished(() => { Object.assign(READER_BOUNDS, { askWaitMs }); });
    const path = database();
    const seed = new Store(path);
    seed.setMeta('done_rule_from', at(0));
    seed.close();
    const t3 = await anotherMachine();
    const row = listed('shop', 'Shop', { updatedAt: at(3), latestRunCompletedAt: at(3), latestRunStartedAt: at(2), latestRunId: 'run:shop:2' });
    const messages = [said('start', 'user', 'Build the shop.', 0), said('ask', 'assistant', ASKS, 1),
      { ...said('scheduled-task-message:tick', 'user', 'Check the shop.', 2), scheduledTaskId: 'task-1' }, said('new', 'assistant', NEW, 3)];
    t3.hold(row, messages);
    const plan = askPlan();
    const readEnding = vi.fn<ReadEnding>(() => new Promise(() => {}));
    const own = local ? ownHistory() : null;
    own?.hold(row, messages);
    const start = async () => {
      const app = await dusk(t3, path, own?.config, undefined, { readEnding, readAsk: plan.readAsk });
      await app.shows('Shop');
      await later();
      await app.sync.syncNow(true);
      return app;
    };
    const d = await start();
    await wait(() => expect(plan.asked).toHaveLength(1));
    const open = (app: typeof d) => app.store.listCards('open').map((c) => c.askMessageId).sort();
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
  });
