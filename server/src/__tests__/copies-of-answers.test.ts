import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  anotherMachine, at, cleanUp, dusk, later, listed, NEEDS, said, WISH, type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

/**
 * T3 writes what a person answers to a question of its own, and why they declined an approval, into the thread as a
 * message of theirs. That message answers nothing that the agent asked in a run before.
 */

const COLOUR = { id: 'colour', header: 'Footer', question: 'Which colour should the footer have?', options: [
  { label: 'Blue', description: '' }, { label: 'Green', description: '' }] };
const inRun = (run: number, one: Said): Said => ({ ...one, runId: `run:header:${run}` });
const TASK = said('task', 'user', 'Do the header.', 0);
const ASK = said('ask', 'assistant', NEEDS('pick a font'), 1);
/** The agent asked in one run, and another agent sent it on. */
const BEFORE = [inRun(0, TASK), inRun(0, ASK), inRun(1, { ...said('more', 'user', 'Do the footer too.', 2), createdBy: 'agent' })];
/** The agent asked in the run that it still works in. */
const SAME = [inRun(1, TASK), inRun(1, ASK)];

/** What T3 itself waits on, and how that ends in T3 with words of the person. */
const KINDS = [
  ['an answer to its own question', (t3: Machine, row: Listed, words: Said[]) => t3.asks(row, [COLOUR], {}, words),
    { status: 'resolved', answers: { colour: 'Blue' } }, 'answered_in_t3'],
  ['the reason for a no', (t3: Machine, row: Listed, words: Said[]) => t3.asksLeave(row, WISH, {}, words),
    { status: 'resolved', decision: 'decline', feedback: 'Not today.' }, 'declined_in_t3'],
] as const;

describe.each(KINDS)('What T3 writes down for %s', (_what, waits, end, note) => {
  /** A thread with an older ask of its agent, that now waits for an answer to T3 itself. */
  async function waiting(words: Said[] = BEFORE) {
    const t3 = await anotherMachine();
    const row = listed('header', 'Website header', { status: 'running', activeRunId: 'run:header:1', latestRunStartedAt: at(2), latestRunCompletedAt: null, updatedAt: at(3) });
    t3.hold(row, words);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'header/ask': 'open' }), { timeout: 5000 });
    waits(t3, row, words);
    t3.send(t3.updated(t3.rows.get('header')!));
    await vi.waitFor(() => expect(d.asks()).toEqual({ 'header/ask': 'open', 'header/request-header': 'open' }), { timeout: 5000 });
    return { t3, d };
  }
  const ends = (t3: Machine) => t3.closes('header', 'request-header', end);
  const over = (d: { asks(): object }, ask = 'open') =>
    vi.waitFor(() => expect(d.asks()).toEqual({ 'header/ask': ask, 'header/request-header': note }), { timeout: 5000 });

  it('leaves the ask of a run before open, and a reply to that still goes out', async () => {
    const { t3, d } = await waiting();
    ends(t3);
    await over(d);
    await later();
    await d.sync.syncNow(true);
    await over(d);
    expect(await d.cards()).toEqual(['header']);
    expect(await d.answer('header', 'The one of the logo.')).toEqual([200, undefined]);
    expect(t3.state.answers).toEqual([expect.stringContaining('The one of the logo.')]);
  });

  it('leaves it open after Dusk starts again too, when T3 says no more than its list', async () => {
    const { t3, d } = await waiting();
    ends(t3);
    await over(d);
    await d.close();
    Object.assign(t3.state, { failReads: 99, slowToTell: true });
    const next = await dusk(t3, d.dbPath);
    await vi.waitFor(async () => expect(await next.threads()).toEqual(['header']), { timeout: 5000 });
    await later();
    await over(next);
  }, 20_000);

  it('leaves it open when it came while Dusk was off', async () => {
    const { t3, d } = await waiting();
    await d.close();
    ends(t3);
    const next = await dusk(t3, d.dbPath);
    await over(next);
    await later();
    await over(next);
  }, 20_000);

  it('does not keep it open once the person writes', async () => {
    const { t3, d } = await waiting();
    ends(t3);
    await over(d);
    const words = { ...inRun(1, said('words', 'user', 'The one of the logo.', 0)), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const row = { ...t3.rows.get('header')!, latestUserMessageAt: words.createdAt, latestUserAuthoredMessageAt: words.createdAt, updatedAt: words.createdAt };
    t3.hold(row, [...t3.messages.get('header')!, words]);
    t3.live('header', 'message.updated', words);
    t3.send(t3.updated(row));
    await over(d, 'answered_in_t3');
  });

  it('answers what the agent asked in the same run', async () => {
    const { t3, d } = await waiting(SAME);
    ends(t3);
    await over(d, 'answered_in_t3');
  });
});
