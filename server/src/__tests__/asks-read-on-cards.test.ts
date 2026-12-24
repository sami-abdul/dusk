import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THIS_COMPUTER } from '../own-devices.js';
import { setPersonTimeZone } from '../person-time.js';
import { Store } from '../db.js';
import { askPlan, item, when } from './fixtures/asks.js';
import { anotherMachine, at, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said, type Said } from './fixtures/linked-machine.js';

/** What a plan reads of an ask, on the cards of the whole app: the ones of a paired machine and those of this computer. */

beforeEach(() => setPersonTimeZone('Asia/Karachi'));
afterEach(cleanUp);

const ASK = 'Merge the branch?';
const TITLE = 'New shop';
const TASK = [said('task', 'user', 'Do the page.', 0), said('begins', 'assistant', 'I begin with the page.', 1)];
const ASKS = said('asks', 'assistant', NEEDS(ASK), 3);
/** What another agent sends to it, and what it says then. */
const TOLD: Said = { ...said('told', 'user', 'Merge it, I looked at it.', 8), createdBy: 'agent', senderThreadId: 'the-other-one' };
const MERGED = said('merged', 'assistant', 'The branch is merged, the build is green.', 9);

/** T3 with one thread, whose agent asks once Dusk is there, and a plan that reads it. */
async function shop(where: 'a paired machine' | 'this computer', withPlan = true) {
  const t3 = where === 'a paired machine' ? await anotherMachine() : null;
  const own = t3 ? null : ownHistory();
  const dbPath = database();
  const plan = askPlan();
  let messages: Said[] = [];
  const row = () => {
    const wrote = (which: (one: Said) => boolean) => messages.filter((one) => one.role === 'user' && which(one)).at(-1)!.createdAt;
    const { updatedAt } = messages.at(-1)!;
    return listed('shop', TITLE, { latestUserMessageAt: wrote(() => true), latestUserAuthoredMessageAt: wrote(({ createdBy }) => createdBy === 'user'),
      latestRunStartedAt: wrote(() => true), latestRunCompletedAt: updatedAt, updatedAt });
  };
  const holds = (...said: Said[]) => {
    messages = [...messages, ...said];
    (t3 ?? own)!.hold(row(), messages);
  };
  const passes = async () => {
    await later();
    await inbox.sync.syncNow(true);
    // The reader looks a moment after the last change.
    await new Promise((resolve) => { setTimeout(resolve, 600); });
  };
  const start = () => dusk(t3, dbPath, own?.config, undefined, withPlan ? { readAsk: plan.readAsk } : {});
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
    ...plan, passes,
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
    async restarts() {
      await inbox.close();
      inbox = await start();
      await passes();
    },
  };
  await d.writes(ASKS);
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

  it('closes without a sound when it was no ask at all', async () => {
    const d = await shop(where);
    d.says(() => ({ guesses: [{ guess: 1, is: 'no ask', line: 0 }] }));
    await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'done', resolutionNote: 'no_operator_action_needed' }));
    await d.passes();
    expect([(await d.card()).status, d.inbox.alerts]).toEqual(['done', []]);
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
    const d = await shop(where);
    d.says((say) => [item(say(ASK), { needed: when(say(ASK), 'Tue', '', 'from') })]);
    const needed = { is: 'from', saidBy: 'agent', messageId: 'asks' };
    await vi.waitFor(async () => expect(await d.card()).toMatchObject({ status: 'open', items: [{ needed }] }));
    const { items, dueAt } = await d.card();
    await d.passes();
    await d.restarts();
    expect(await d.card()).toMatchObject({ status: 'open', items, dueAt });
  });

  it('leaves the cards as the rules made them while no plan may read, and rings at once', async () => {
    const d = await shop(where, false);
    const { id } = await d.card();
    expect(await d.card()).toMatchObject({ status: 'open', items: [{ ask: ASK }] });
    expect(d.inbox.alerts).toEqual([id]);
  });
});
