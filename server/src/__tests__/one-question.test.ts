import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showNewestPutAway } from '../services/asked-again.js';
import { extractDecisionProgress } from '../services/decisions.js';
import { pushKey } from '../services/push.js';
import { lines, onALinkedMachine, onThisComputer, SIDES, talk, type Point, type Side } from './fixtures/both-sides.js';

vi.mock('../collectors/health.js', async () => (await import('./fixtures/quiet-sources.js')).quietHealth());
vi.mock('../collectors/trackers.js', async () => (await import('./fixtures/quiet-sources.js')).quietTrackers('2026-12-24'));
vi.mock('../services/push.js', async (original) => ({ ...(await original<object>()), ...(await import('./fixtures/quiet-sources.js')).quietPush() }));

/** Dusk as it was when it stopped at a blank line below the first default. */
const older = vi.hoisted(() => ({ is: false }));
vi.mock('../collectors/closing-lines.js', async (original) => {
  const now = await original<typeof import('../collectors/closing-lines.js')>();
  const { untilTheGap } = await import('./fixtures/older-lists.js');
  return { ...now, readClosingPairs: (...args: Parameters<typeof now.readClosingPairs>) => (older.is ? untilTheGap(now) : now.readClosingPairs)(...args) };
});

const DAY = 'Pick the day for the Northwind workshop, Tuesday or Thursday.';
const DAY_AGAIN = 'Which day for the Northwind workshop: Tuesday or Thursday?';
const LIST = 'Approve the new price list before it goes to print.';
const LIST_AGAIN = 'The new price list still waits for your approval, so that we can print it.';
const LOGO = 'Say which logo the summer page gets.';
const COLOUR = 'Say "blue" or "green" for the header.';
const MERGE = (n: number) => `Reply "Merge ${n}", pull request ${n} is ready.`;
/** Eleven that a list by kind and by time would show before a plain decision: sign-ins, and answers that are overdue. */
const PRESSING: Point[] = Array.from({ length: 11 }, (_, i) => (i % 2 ? `Sign in to shop account ${i}.` : [MERGE(i), 'merge it, at 00:01 PKT.']));

let side: Side;
const { all, waiting, asks, only, agent, reports, saysNext, types, post, decides, closes, opens, snoozes } = talk(() => side);
const stops = (...points: Point[]) => agent('NEEDS YOU', points);
const wishes = (...points: Point[]) => agent('DONE', points);
/** What became of each question, in the order in which the agent asked them. */
const ends = () => all().map((card) => [card.items.map((item) => item.ask).join(' + '), card.status === 'done' ? card.resolutionNote : card.status]);
/** Reads the thread again, also after a restart, and nothing may change with that. */
async function changesNothing() {
  const before = all();
  await side.read();
  await side.restart();
  await side.read();
  expect(all().map(({ updatedAt: _, ...card }) => card)).toEqual(before.map(({ updatedAt: _, ...card }) => card));
}
/** What Recent activity says about questions that gave way. */
const activity = () => side.dusk.store.listRecentAudit(40).filter(({ action }) => action.endsWith('asked_again'));
const undo = async () => {
  const res = await side.dusk.app.inject({ method: 'POST', url: '/api/cards/batch-restore', payload: { entries: activity()[0].closed } });
  expect(res.statusCode, res.body).toBe(200);
  // How far the agent went on after it is news to a card that was closed.
  await side.read();
};

const happens = (make: () => Promise<Side>) => {
  beforeEach(async () => { side = await make(); });
  afterEach(() => side.end());
};

describe.each([...SIDES, ['on this computer in the quick reading', () => onThisComputer({ quick: true })]] as const)(
  'a conversation shows one question that its agent stopped for, %s', { timeout: 60_000 }, (_where, make) => {
    happens(make);

    it('is the newest of twelve, and what the person types in T3 is for that one', async () => {
      for (let n = 1; n <= 12; n += 1) {
        await stops(MERGE(n));
        expect(asks()).toEqual([[MERGE(n)]]);
      }
      expect(all()).toHaveLength(12);
      await types('Merge 12');
      expect(ends()).toEqual([...Array.from({ length: 11 }, (_, i) => [MERGE(i + 1), 'asked_again_later']), [MERGE(12), 'answered_in_t3']]);
      await changesNothing();
    });

    it('is the newest of twelve too when that is a plain decision after sign-ins and answers that are overdue', async () => {
      for (const point of PRESSING) await stops(point);
      await stops(DAY);
      expect(asks()).toEqual([[DAY]]);
      await changesNothing();
    });

    it.each<[string, () => Promise<unknown>]>([
      ['is a sign-in', () => stops('Sign in to the Copper account.')],
      ['has a default that was due long ago', () => stops([DAY, 'Tuesday, at 00:01 PKT.'])],
      ['was made urgent by the person', async () => { await stops(DAY); await post(only(), 'priority', { priority: 'urgent' }); }],
    ])('is the newest also when the older one %s', async (_what, older) => {
      await older();
      await stops(LIST);
      expect(asks()).toEqual([[LIST]]);
      await changesNothing();
    });

    it('is none once the person closed the newest, and no older one comes back', async () => {
      await stops(DAY);
      await stops(LIST);
      await closes(only());
      await changesNothing();
      expect(ends()).toEqual([[DAY, 'asked_again_later'], [LIST, 'marked_done_in_inbox']]);
      await types('Thanks!');
      await stops(LOGO);
      expect(asks()).toEqual([[LOGO]]);
    });

    it('has one card beside it for what the agent asks without stopping, and a newer question takes the place of both', async () => {
      await stops(DAY);
      await reports([LIST]);
      expect(waiting().map((card) => [card.items[0].ask, card.priority !== 'low'])).toEqual([[DAY, true], [LIST, true]]);
      await wishes(LOGO);
      expect(ends()).toEqual([[DAY, 'open'], [LIST, 'asked_again_later'], [LOGO, 'open']]);
      await reports([LIST_AGAIN]);
      expect(asks()).toEqual([[DAY], [LIST_AGAIN]]);
      await changesNothing();
      await stops(COLOUR);
      expect(asks()).toEqual([[COLOUR]]);
      expect(new Set(ends().slice(0, -1).map(([, note]) => note))).toEqual(new Set(['asked_again_later']));
      await changesNothing();
    });

    it('gives way to a failed run that asks something, and to no other', async () => {
      await stops(DAY);
      await saysNext('The import stopped.\n\nFAILED');
      await saysNext('The import stopped once more.\n\nFAILED');
      expect(waiting().map((card) => [card.kind, card.items.length])).toEqual([['decision', 1], ['failed_run', 0]]);
      expect(all().map((card) => card.resolutionNote)).toEqual([null, 'superseded_in_t3', null]);
      await reports([LOGO]);
      await agent('FAILED', ['Nothing beyond the two above.']);
      expect(asks()).toEqual([[DAY], [LOGO], ['Nothing beyond the two above.']]);
      await changesNothing();
      await agent('FAILED', [LIST]);
      expect(asks()).toContainEqual([LIST]);
      expect(ends()[0]).toEqual([DAY, 'asked_again_later']);
      expect(ends()).toContainEqual([LOGO, 'asked_again_later']);
    });

    it.each(['NEEDS YOU', 'RUNNING', 'DONE'])('stays with the card beside it when the agent says under %s that there is nothing new', async (state) => {
      await stops(DAY);
      await reports([LIST]);
      for (const words of ['Nothing new from you, the two above still wait.', 'nothing beyond the two questions above', 'Nothing for this step.']) {
        await agent(state, [words]);
        expect(asks(), words).toEqual([[DAY], [LIST]]);
      }
      await changesNothing();
    });

    it('is "nothing new" itself while nothing from before that waits, and never under a word that waits for nobody', async () => {
      const NEWS = ['Nothing new from you yet, both posts are ready.', 'Nothing new for this step'];
      for (const state of ['RUNNING', 'DONE']) await agent(state, [NEWS[0]]);
      expect(all()).toEqual([]);
      for (const words of [...NEWS, DAY]) {
        await stops(words);
        expect(asks()).toEqual([[words]]);
        await changesNothing();
      }
      await stops(NEWS[0]);
      expect(asks()).toEqual([[DAY]]);
      // Nothing waits any more once the question has its answer, and the agent has stopped all the same.
      await types('Tuesday.');
      await stops(NEWS[1]);
      expect(asks()).toEqual([[NEWS[1]]]);
      await changesNothing();
    });

    it('is not "nothing new" beside the card of a report that waits', async () => {
      await reports([LIST]);
      await stops('Nothing new from you, the price list still waits.');
      expect(asks()).toEqual([[LIST]]);
      await changesNothing();
    });
  });

describe.each(SIDES)('a card that the person opened again, %s', { timeout: 60_000 }, (_where, make) => {
  happens(make);

  it('stays beside what the agent asks after it, and that goes on as ever', async () => {
    await stops(DAY);
    await stops(LIST);
    await opens(all()[0]);
    expect(asks()).toEqual([[DAY], [LIST]]);
    await reports([LOGO]);
    expect(asks()).toEqual([[DAY], [LIST], [LOGO]]);
    await stops(COLOUR);
    expect(asks()).toEqual([[DAY], [COLOUR]]);
    await changesNothing();
    // Asked once more it is the newest question, on the same card.
    const { id } = waiting()[0];
    await stops(DAY_AGAIN, LIST);
    expect(only()).toMatchObject({ id, items: [{ ask: DAY_AGAIN }, { ask: LIST }] });
    await changesNothing();
    await stops(LOGO);
    expect(asks()).toEqual([[LOGO]]);
  });

  it('keeps its own card beside the reports after it, whichever came first', async () => {
    await reports([DAY, LIST]);
    const first = only();
    await closes(first);
    await reports([DAY, LIST, LOGO]);
    const second = only();
    expect(asks()).toEqual([[LOGO]]);
    await opens(first);
    const both = () => waiting().map((card) => [card.id, card.items.map((item) => item.ask)]);
    expect(both()).toEqual([[first.id, [DAY, LIST]], [second.id, [LOGO]]]);
    await reports([DAY_AGAIN, LIST_AGAIN, LOGO]);
    expect(both().map(([id]) => id)).toEqual([first.id, second.id]);
    expect(both()[1][1]).toEqual([LOGO]);
    await changesNothing();
    await stops(DAY_AGAIN, LIST_AGAIN);
    expect(both()).toEqual([[first.id, [DAY_AGAIN, LIST_AGAIN]]]);
    await changesNothing();
  });

  it('is not the one that a later report goes on with when that one is about something else', async () => {
    await reports([DAY]);
    const first = only();
    await closes(first);
    await opens(first);
    await reports([LIST]);
    const second = waiting()[1];
    expect(asks()).toEqual([[DAY], [LIST]]);
    await reports([LIST_AGAIN, LOGO]);
    expect(waiting().map(({ id }) => id)).toEqual([first.id, second.id]);
    expect(asks()).toEqual([[DAY], [LIST_AGAIN, LOGO]]);
    await changesNothing();
    await stops(COLOUR);
    expect(asks()).toEqual([[DAY], [COLOUR]]);
  });
});

describe.each(SIDES)('the line in Recent activity, %s', { timeout: 60_000 }, (_where, make) => {
  happens(make);

  it('names the card that gave way, and Undo opens it beside the newer one', async () => {
    await stops(DAY);
    const [older] = all();
    await stops(LIST);
    expect(activity()).toMatchObject([{ action: 'asked_again', targetId: older.id, summary: `Asked again later: ${older.title}`,
      detail: 'A newer question took its place.', closed: [{ id: older.id, status: 'open' }] }]);
    await undo();
    expect(asks()).toEqual([[DAY], [LIST]]);
    expect(side.dusk.store.listRecentAudit(1)).toMatchObject([{ action: 'card_undo', summary: `Back in Open: ${older.title}` }]);
    await changesNothing();
    // The answer to it goes out like any other, and the newer question stays.
    await decides(waiting()[0], DAY, 'Tuesday.');
    expect(side.sent().at(-1)).toContain('Tuesday.');
    await side.read();
    expect(asks()).toEqual([[LIST]]);
    expect(activity()).toHaveLength(1);
  });

  it('is one for all that a question took the place of', async () => {
    await stops(DAY);
    await reports([LIST]);
    await stops(LOGO);
    expect(activity()).toMatchObject([{ action: 'batch_asked_again', detail: 'A newer question took their place.' }]);
    expect(activity()[0].summary).toMatch(/^Asked again later: 2 cards of ./);
    await undo();
    expect(asks()).toEqual([[DAY], [LIST], [LOGO]]);
    await changesNothing();
  });

  it('says nothing about a report that goes on, or about what was answered', async () => {
    await reports([DAY, LIST]);
    await reports([LIST_AGAIN, LOGO]);
    await reports([]);
    await stops(COLOUR);
    await types('Blue.');
    await stops(DAY);
    expect(activity()).toEqual([]);
  });
});

describe('a card in Later', { timeout: 60_000 }, () => {
  afterEach(() => side.end());

  it('stays there on this computer, and once it is back only what is asked after that takes its place', async () => {
    side = await onThisComputer();
    await stops(DAY);
    await snoozes(only());
    await stops(LIST);
    expect(ends()).toEqual([[DAY, 'snoozed'], [LIST, 'open']]);
    await stops(LOGO);
    expect(ends()).toEqual([[DAY, 'snoozed'], [LIST, 'asked_again_later'], [LOGO, 'open']]);
    // The time comes at which it is back.
    side.dusk.store.db.prepare("UPDATE cards SET snoozed_until = ? WHERE status = 'snoozed'").run(new Date().toISOString());
    await side.restart();
    expect(asks(waiting().filter((card) => card.status === 'open'))).toEqual([[DAY], [LOGO]]);
    await changesNothing();
    await stops(COLOUR);
    expect(asks()).toEqual([[COLOUR]]);
  });

  it('gives way to a newer question on a linked machine, and Undo puts it back to Later', async () => {
    side = await onALinkedMachine();
    await stops(DAY);
    await snoozes(only());
    const { snoozedUntil } = only();
    await stops(LIST);
    expect(ends()).toEqual([[DAY, 'asked_again_later'], [LIST, 'open']]);
    await undo();
    expect(waiting().map((card) => [card.status, card.snoozedUntil])).toEqual([['snoozed', snoozedUntil], ['open', null]]);
    await changesNothing();
  });
});

describe.each([['on this computer', false], ['in the quick reading of this computer', true]])('a question that has no card, %s', { timeout: 60_000 }, (_where, quick) => {
  happens(() => onThisComputer({ quick }));
  const seen = () => asks(waiting().filter(({ status }) => status === 'open'));

  it.each<[string, () => unknown]>([
    ['the person had dismissed', () => side.dusk.store.updateCardStatus(only().id, 'hidden')],
    ['they have in Later', () => snoozes(only())],
    ['a rule of theirs hides', () => side.dusk.store.addRule({ ruleType: 'suppress', matchField: 'keyword', matchValue: 'merge 12', priorityOverride: null, reason: '', active: true })],
  ])('takes no place of another when it comes in words that %s', async (_what, puts) => {
    await stops(MERGE(12));
    await puts();
    await stops(LIST);
    const said = activity().length;
    await stops(MERGE(12));
    expect(seen()).toEqual([[LIST]]);
    await changesNothing();
    expect(activity()).toHaveLength(said);
    // Dusk looks at the thread once more before the answer goes out.
    await decides(waiting().find(({ items }) => items[0].ask === LIST)!, LIST);
    expect([side.sent().at(-1), seen()]).toEqual([expect.stringContaining('Yes, do it.'), []]);
  });

  it('leaves the card of a report as it was, and the next one that has a card does not', async () => {
    await stops(MERGE(12));
    side.dusk.store.updateCardStatus(only().id, 'hidden');
    await reports([MERGE(12), LOGO]);
    expect(seen()).toEqual([[LOGO]]);
    await stops(MERGE(12));
    expect(seen()).toEqual([[LOGO]]);
    await changesNothing();
    await stops(LOGO);
    expect(seen()).toEqual([[LOGO]]);
    expect(waiting().at(-1)!.metadata.closingState).toBe('NEEDS YOU');
  });
});

describe('on this computer', { timeout: 60_000 }, () => {
  let here: Awaited<ReturnType<typeof onThisComputer>>;
  happens(async () => (here = await onThisComputer()));

  const db = () => here.dusk.store.db;
  /** Leaves the cards as a version with the limit of ten did: the ten oldest open, the others put away. */
  function asBefore() {
    all().forEach(({ id }, at) => db().prepare('UPDATE cards SET status = ?, resolution_note = ?, resolved_at = ? WHERE id = ?')
      .run(...(at < 10 ? ['open', null, null] : ['done', 'capped_by_per_thread_limit', new Date().toISOString()]) as [string, string | null, string | null], id));
    db().exec('DELETE FROM audit_log');
  }

  it('opens the newest question that an earlier version had put away, and rings for none', async () => {
    for (let n = 1; n <= 14; n += 1) await stops(MERGE(n));
    asBefore();
    db().exec('DELETE FROM push_sent_log');
    await side.restart();
    expect(asks()).toEqual([[MERGE(14)]]);
    expect(here.dusk.store.hasPushBeenSent(pushKey(only()))).toBe(true);
    const cards = all();
    // Each gave way when the next one came.
    expect(cards.slice(0, -1).map(({ resolutionNote, resolvedAt }) => [resolutionNote, resolvedAt]))
      .toEqual(cards.slice(1).map(({ askCreatedAt }) => ['asked_again_later', askCreatedAt]));
    // The ten that a person saw until now have their line, those that nobody saw have none.
    expect(activity().map(({ closed }) => closed?.length)).toEqual([10]);
    await changesNothing();
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['answered in T3', () => types('Merge 14'), 'answered_in_t3'],
    ['settled by a DONE of the same run', () => agent('DONE', [], { to: side.turn() }), 'superseded_in_t3'],
  ])('opens none that was %s meanwhile, and no older one in its place', async (_how, settles, note) => {
    for (let n = 1; n <= 14; n += 1) await stops(MERGE(n));
    await settles();
    asBefore();
    await side.restart();
    expect(asks()).toEqual([]);
    expect(ends().at(-1)).toEqual([MERGE(14), expect.stringMatching(new RegExp(`${note}|answered_in_t3`))]);
    await changesNothing();
  });

  it.each(['no_operator_action_needed', 'superseded_duplicate'])('opens the newest one put away beside a later card that asked nothing, and closed as %s', async (note) => {
    for (let n = 1; n <= 12; n += 1) await stops(MERGE(n));
    asBefore();
    const later = all().at(-1)!;
    here.dusk.store.updateCardStatus(later.id, 'done', { resolutionNote: note });
    showNewestPutAway(here.dusk.store);
    expect(asks(waiting()).at(-1)).toEqual([MERGE(11)]);
  });

  it('opens the newest one put away also when hundreds of messages came after it', async () => {
    for (let n = 1; n <= 12; n += 1) await stops(MERGE(n));
    const to = await side.say('user', 'agent', 'Go on.');
    for (let page = 1; page <= 520; page += 1) await side.say('assistant', 'agent', `Page ${page} is in.`, to);
    await side.read();
    asBefore();
    await side.restart();
    expect(asks()).toEqual([[MERGE(12)]]);
    await changesNothing();
  });

  it('closes the newest question when its message is gone from T3, and the one before it stays closed', async () => {
    await stops(DAY);
    const last = await stops(LIST);
    here.t3.projection.prepare('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?').run(last);
    await side.say('user', 'agent', 'Go on.');
    await side.read();
    expect(ends()).toEqual([[DAY, 'asked_again_later'], [LIST, 'superseded_duplicate']]);
    expect(activity()).toHaveLength(1);
    await changesNothing();
  });

  it('keeps what a person opened again when the message of the newest question is gone', async () => {
    await stops(DAY);
    const last = await stops(LIST);
    await undo();
    here.t3.projection.prepare('DELETE FROM orchestration_v2_projection_messages WHERE message_id = ?').run(last);
    await side.say('user', 'agent', 'Go on.');
    await side.read();
    expect(ends()).toEqual([[DAY, 'open'], [LIST, 'superseded_duplicate']]);
    await changesNothing();
  });

  it('takes words for the older of two questions for that one alone, now and at every later reading', async () => {
    const [COPPER, PAPER] = ['Sign in to the Copper account.', 'Sign in to the Paper account.'];
    for (const signsIn of [() => types('I signed in to Copper.'), () => saysNext('Copper login complete. I verified the connection.')]) {
      await stops(COPPER);
      await stops(PAPER);
      await undo();
      expect(asks()).toEqual([[COPPER], [PAPER]]);
      await signsIn();
      expect(asks()).toEqual([[PAPER]]);
      await changesNothing();
      await saysNext(`The export goes on.\n\n${lines('RUNNING', [])}`);
      expect(asks()).toEqual([[PAPER]]);
      await types('I signed in to Paper.');
      expect(asks()).toEqual([]);
    }
  });

  it('shows only the newest question of a conversation that nobody looked at', async () => {
    // Twelve came between two readings.
    for (const ask of [...PRESSING, LOGO]) {
      await side.say('user', 'agent', 'Go on.');
      await side.say('assistant', 'agent', `It goes on.\n\n${lines('NEEDS YOU', [ask])}`);
    }
    await side.read();
    expect(asks()).toEqual([[LOGO]]);
    expect(activity()).toEqual([]);
    await changesNothing();
  });
});

describe('on a linked machine', { timeout: 60_000 }, () => {
  let there: Awaited<ReturnType<typeof onALinkedMachine>>;
  happens(async () => (there = await onALinkedMachine()));

  it('closes the newest question when the person goes back in T3 to before it, and the one before it stays closed', async () => {
    await stops(DAY);
    await stops(LIST);
    there.t3.goesBack(1);
    await vi.waitFor(() => expect(ends()).toEqual([[DAY, 'asked_again_later'], [LIST, 'superseded_in_t3']]), { timeout: 5000 });
    await saysNext('The export goes on.');
    expect(ends()).toEqual([[DAY, 'asked_again_later'], [LIST, 'superseded_in_t3']]);
    await changesNothing();
    await undo();
    expect(asks()).toEqual([[DAY]]);
    await changesNothing();
  });
});

describe.each(SIDES)('a question that the version before an update had left out, %s', { timeout: 60_000 }, (_where, make) => {
  beforeEach(async () => { older.is = true; side = await make(); });
  afterEach(async () => { older.is = false; await side.end(); });
  const STATES = ['NEEDS YOU', 'RUNNING', 'DONE'];
  /** That version shows the first question alone. Then `meanwhile` happens to its card, and the update. */
  async function updated(state: string, meanwhile: (id: string) => Promise<unknown> = async () => {}) {
    const run = await side.say('user', 'agent', 'Go on.');
    await side.say('assistant', 'agent', `Here is where it stands.\n\n${lines(state, [[LIST, 'the old one']])}\n\n${lines('', [[LOGO, 'the first one']]).trim()}`, run);
    await side.read();
    expect(asks()).toEqual([[LIST]]);
    const { id } = only();
    await meanwhile(id);
    // It did not know that a report leaves out what another card asks.
    const { reportedAt: _, ...metadata } = side.dusk.store.getCardById(id)!.metadata;
    side.dusk.store.updateCardMetadata(id, metadata);
    older.is = false;
    await side.restart();
    return id;
  }

  it.each(STATES)('comes to the card of the other one while that is open under %s', async (state) => {
    const id = await updated(state);
    expect([asks(), all().map((card) => card.id)]).toEqual([[[LIST, LOGO]], [id]]);
    await changesNothing();
  });

  it.each(STATES)('is asked under %s once the other one had closed by itself', async (state) => {
    await updated(state, async (id) => { side.dusk.store.updateCardStatus(id, 'done', { resolutionNote: 'pr_merged' }); });
    expect(asks()).toEqual([[LIST, LOGO]]);
    await changesNothing();
  });

  it.each(STATES)('is asked under %s once the other one had its answer', async (state) => {
    await updated(state, () => decides(only(), LIST));
    // Over the link an answer ends a question for good, before an update as well as after it.
    const left = waiting().map((card) => card.items.filter((_, i) => !extractDecisionProgress(card).items[i]).map((item) => item.ask));
    expect(left).toEqual(make === onThisComputer ? [[LOGO]] : []);
    await changesNothing();
  });
});
