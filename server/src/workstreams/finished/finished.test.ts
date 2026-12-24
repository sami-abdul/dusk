import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closing, FILES, finishedRun, minute, ORDER, REPORT, RUN, wrote } from '../../__tests__/finished-run.js';
import type { LastWords, MachineWords } from '../../t3-host/aggregator.js';
import { markOf } from '../../t3-host/asks.js';
import type { Ending } from '../../t3-host/types.js';
import type { InboxCard } from '../../types.js';
import { Finished, type PlanWord } from './finished.js';

const DAY = 86_400_000;
/** The hour after the run of `finished-run.ts` ended. */
const NOW = Date.parse(minute(60));
beforeEach(() => { vi.useFakeTimers({ now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

/** A thread whose agent said in `report` that it is done, ten minutes after the person ordered it. */
const done = (id = 'app', more: Partial<LastWords> = {}): LastWords => ({
  id, title: 'Faster start page', said: { id: 'report', at: minute(10), isDone: true }, wroteAt: Date.parse(minute(0)),
  undone: { after: Infinity, until: -Infinity }, isSnoozed: false, isRunning: false, ...more,
});
/** The next piece of the same thread. The person ordered it at minute 20, and it was done at minute 30. */
const NEXT = { said: { id: 'report-2', at: minute(30), isDone: true }, wroteAt: Date.parse(minute(20)) };
const RUN_2 = { id: 'run-2', status: 'completed', startedAt: minute(20), completedAt: minute(30), userMessageId: 'order-2' };
const nextRun = () => finishedRun({
  messages: [ORDER, wrote('report', 'assistant', REPORT, 10), wrote('order-2', 'user', 'Now the menu.', 20, { runId: 'run-2' }),
    wrote('report-2', 'assistant', `The menu is tidy now.\n\n${closing('DONE')}`, 30, { runId: 'run-2' })],
  runs: [RUN, RUN_2], checkpoints: [FILES, { ...FILES, runId: 'run-2' }],
});
/** Or another agent wrote there at minute 20, and nothing came of it. */
const THANKED = { ...NEXT, wroteAt: Date.parse(minute(0)) };
const thanked = () => finishedRun({
  messages: [ORDER, wrote('report', 'assistant', REPORT, 10), { ...wrote('order-2', 'user', 'Thank you!', 20, { runId: 'run-2' }), createdBy: 'agent', senderThreadId: 'other' },
    wrote('report-2', 'assistant', `Nothing to do.\n\n${closing('DONE')}`, 30, { runId: 'run-2' })],
  runs: [RUN, RUN_2], checkpoints: [FILES, { ...FILES, runId: 'run-2', files: [] }],
});

/** T3 on one machine or two, with threads that a test can change, and the service over it. */
function start(threads: LastWords[] = [done()], { db = new DatabaseSync(':memory:') } = {}) {
  const studio: MachineWords = { environmentId: 'studio', label: 'Studio', state: 'read', arrived: true, threads };
  const t3 = {
    machines: [studio], studio,
    asks: [] as { environmentId: string; threadId: string; card: InboxCard }[],
    /** What T3 answers for a thread. Null: it does not answer. */
    endings: new Map<string, Ending | null>(), asked: [] as string[],
    plan: new Map<string, PlanWord>(),
  };
  const changed = vi.fn();
  const finished = new Finished({
    store: { db }, here: () => 'laptop', changed, told: (_machine, thread) => t3.plan.get(thread),
    threads: {
      lastWords: () => t3.machines, openAsks: () => t3.asks,
      ending: async (_machine, thread) => {
        t3.asked.push(thread);
        const ending = t3.endings.has(thread) ? t3.endings.get(thread) : finishedRun();
        if (!ending) throw new Error('T3 did not answer');
        return ending;
      },
    },
  });
  /** Looks, and waits until T3 answered all that it was asked. */
  const look = async () => {
    finished.look();
    await vi.advanceTimersByTimeAsync(0);
  };
  const standing = () => finished.standing().map(({ ref, piece }) => `${ref} ${piece.what}`);
  const asks = (at: string, more: Partial<InboxCard> = {}) => {
    t3.asks = [{ environmentId: 'studio', threadId: 'app', card: { kind: 'needs_you', askCreatedAt: at, askMessageId: 'question', ...more } as InboxCard }];
  };
  return { db, t3, studio, finished, changed, look, standing, asks };
}
const FASTER = 'studio:app The start page loads twice as fast now.';
const TIDY = 'studio:app The menu is tidy now.';

describe('what an agent finished for the person', () => {
  it('stands with the words, the time and the thread of the agent, and T3 is asked once', async () => {
    const { finished, changed, look, t3 } = start();
    await look();
    expect(finished.standing()).toEqual([{ ref: 'studio:app', piece: {
      id: expect.stringMatching(/^done_[0-9a-f]{24}$/), threadId: '@studio/app', thread: 'Faster start page', link: 't3-thread://v2/studio/app', machine: 'Studio',
      what: 'The start page loads twice as fast now.', look: null, url: null, at: minute(10), by: 'rule',
    } }]);
    expect(changed).toHaveBeenCalledTimes(1);
    await look();
    expect([t3.asked, changed.mock.calls.length]).toEqual([['app'], 1]);
  });

  it('goes by the plain ID for a thread of this computer, and by the title when the report says nothing in a sentence', async () => {
    const { finished, look, t3, studio } = start();
    t3.machines = [{ ...studio, environmentId: 'laptop', label: 'Laptop' }];
    t3.endings.set('app', finishedRun({ messages: [ORDER, wrote('report', 'assistant', closing('DONE'), 10)] }));
    await look();
    expect(finished.standing()).toMatchObject([{ ref: 'laptop:app', piece: { threadId: 'app', what: 'Faster start page', link: 't3-thread://v2/laptop/app' } }]);
  });

  it.each<[string, Partial<LastWords>]>([
    ['the agent says no such thing', { said: { id: 'report', at: minute(10), isDone: false } }],
    ['the agent wrote nothing', { said: null }],
    ['no person ever wrote there', { wroteAt: -Infinity }],
    ['the person wrote since', { wroteAt: Date.parse(minute(11)) }],
    ['the person went back to before it', { undone: { after: Date.parse(minute(5)), until: Date.parse(minute(10)) } }],
    ['it is two weeks old', { said: { id: 'report', at: new Date(NOW - 14 * DAY).toISOString(), isDone: true }, wroteAt: 0 }],
  ])('asks T3 nothing when %s', async (_when, more) => {
    const { look, standing, t3 } = start([done('app', more)]);
    await look();
    expect([t3.asked, standing()]).toEqual([[], []]);
  });

  it('stands nowhere when nothing was changed, and T3 is not asked for that again', async () => {
    const { look, standing, t3 } = start();
    t3.endings.set('app', finishedRun({ checkpoints: [{ ...FILES, files: [] }] }));
    await look();
    await look();
    expect([t3.asked, standing()]).toEqual([['app'], []]);
  });

  it('is what the agent reported before its newest message, when nothing came of that one', async () => {
    const { finished, look, t3, asks } = start([done('app', THANKED)]);
    t3.endings.set('app', thanked());
    // The agent asked something in between, and that ended it.
    asks(minute(12));
    await look();
    expect([finished.standing(), t3.asked]).toEqual([[], ['app']]);
    const again = start([done('app', THANKED)]);
    again.t3.endings.set('app', thanked());
    await again.look();
    await again.look();
    expect(again.finished.standing()).toMatchObject([{ piece: { what: 'The start page loads twice as fast now.', at: minute(10) } }]);
    expect(again.t3.asked).toEqual(['app']);
  });

  it('keeps the whole report for the detail, up to a length', async () => {
    const { finished, look, t3 } = start();
    await look();
    expect(finished.detail(['studio:app'])).toMatchObject({ finished: [{ what: 'The start page loads twice as fast now.', report: REPORT }], finishedBefore: [] });
    expect(finished.detail(['studio:other'])).toEqual({ finished: [], finishedBefore: [] });
    t3.studio.threads = [done('app', NEXT)];
    t3.endings.set('app', finishedRun({ messages: [wrote('order', 'user', 'All of it.', 20), wrote('report-2', 'assistant', `${'word '.repeat(60_000)}\n\n${closing('DONE')}`, 30)] }));
    await look();
    expect(finished.detail(['studio:app']).finished[0].report!.length).toBeLessThanOrEqual(200_000);
  });
});

describe('what ends it', () => {
  it.each<[string, (t3: ReturnType<typeof start>) => void]>([
    ['the person writes there', ({ studio }) => { studio.threads = [done('app', { wroteAt: Date.parse(minute(11)) })]; }],
    ['the person goes back to before it', ({ studio }) => { studio.threads = [done('app', { undone: { after: Date.parse(minute(5)), until: Date.parse(minute(10)) } })]; }],
    ['the agent asks something', ({ asks }) => asks(minute(12))],
    ['the agent asks something in a form', ({ asks }) => asks(minute(12), { askMessageId: null })],
    ['the same message asks something', ({ asks }) => asks(minute(10), { askMessageId: 'report' })],
  ])('is over for good when %s', async (_when, happens) => {
    const all = start();
    await all.look();
    expect(all.standing()).toEqual([FASTER]);
    happens(all);
    await all.look();
    expect(all.standing()).toEqual([]);
    expect(all.finished.detail(['studio:app'])).toMatchObject({ finished: [], finishedBefore: [{ what: 'The start page loads twice as fast now.', at: minute(10) }] });
    // What ended it goes away again, such as a question that the person closed.
    all.t3.asks = [];
    all.studio.threads = [done()];
    await all.look();
    expect([all.standing(), all.t3.asked]).toEqual([[], ['app']]);
  });

  it.each<[string, (t3: ReturnType<typeof start>) => void]>([
    ['the agent goes on and writes how far it is', ({ studio }) => { studio.threads = [done('app', { said: { id: 'more', at: minute(20), isDone: false } })]; }],
    ['an older question is still open', ({ asks }) => asks(minute(5))],
    ['a run fails after it', ({ asks }) => asks(minute(12), { kind: 'failed_run' })],
  ])('stands on when %s', async (_when, happens) => {
    const all = start();
    await all.look();
    happens(all);
    await all.look();
    expect(all.standing()).toEqual([FASTER]);
  });

  it('gives its place to what is finished next in the same thread', async () => {
    const { finished, look, standing, studio, t3 } = start();
    await look();
    const [{ piece: first }] = finished.standing();
    studio.threads = [done('app', NEXT)];
    t3.endings.set('app', nextRun());
    await look();
    expect(standing()).toEqual([TIDY]);
    expect(finished.detail(['studio:app'])).toMatchObject({ finished: [{ at: minute(30) }], finishedBefore: [{ at: minute(10) }] });
    const [older, newer] = [first.id, finished.standing()[0].piece.id].map((id) => finished.find(id)!.piece);
    expect([finished.hasNewer(older, null), finished.hasNewer(newer, null)]).toEqual([true, false]);
  });

  it('goes by itself after two weeks, and the detail still says when it was done', async () => {
    const { finished, look, standing } = start();
    await look();
    vi.setSystemTime(Date.parse(minute(10)) + 14 * DAY - 1);
    expect(standing()).toEqual([FASTER]);
    vi.setSystemTime(Date.parse(minute(10)) + 14 * DAY);
    expect(standing()).toEqual([]);
    expect(finished.detail(['studio:app'])).toMatchObject({ finished: [], finishedBefore: [{ at: minute(10) }] });
  });

  it('is hidden while the thread is put away in T3, and is back with the thread', async () => {
    const { look, standing, studio } = start();
    await look();
    studio.threads = [done('app', { isSnoozed: true })];
    await look();
    expect(standing()).toEqual([]);
    studio.threads = [];
    await look();
    expect(standing()).toEqual([]);
    studio.threads = [done()];
    await look();
    expect(standing()).toEqual([FASTER]);
  });
});

describe('what the person writes about a piece while the agent goes on', () => {
  /** The newest message of the agent, as T3 has it right before something goes out there. */
  const said = (text: string, at = 30) => markOf(finishedRun({ messages: [wrote('report-2', 'assistant', text, at, { runId: 'run-2' })] }).messages[0], 'app');
  const newest = ({ finished }: ReturnType<typeof start>, mark: ReturnType<typeof said> | null) => finished.hasNewer(finished.find(finished.standing()[0].piece.id)!.piece, mark);

  it('waits for a report that nobody has judged yet, and goes out once nothing came of that', async () => {
    const all = start();
    await all.look();
    const more = said(`Nothing to do.\n\n${closing('DONE')}`);
    expect(newest(all, more)).toBe(true);
    all.studio.threads = [done('app', THANKED)];
    // T3 has yet to look at the files.
    all.t3.endings.set('app', finishedRun({ ...thanked(), runs: [RUN, { ...RUN_2, completedAt: minute(60) }], checkpoints: [FILES] }));
    await all.look();
    expect([all.standing(), newest(all, more)]).toEqual([[FASTER], true]);
    all.t3.endings.set('app', thanked());
    await vi.advanceTimersByTimeAsync(2_000);
    expect([all.standing(), newest(all, more)]).toEqual([[FASTER], false]);
  });

  it('goes out when the agent only wrote how far it is, and when the plan has read the newer report', async () => {
    const all = start();
    await all.look();
    expect([newest(all, said('Looking at the menu.')), newest(all, said(closing('DONE'), 5))]).toEqual([false, false]);
    // The report of the piece itself is nothing newer, also when T3 touched it since. After a restart nobody was asked about it.
    const again = start([done()], { db: all.db });
    await again.look();
    expect(newest(again, { ...said(REPORT, 40), id: 'report' })).toBe(false);
    all.t3.plan.set('app', { upTo: 'report-2', finished: null });
    expect(newest(all, said(closing('DONE')))).toBe(false);
  });
});

describe('what the person says of it', () => {
  it('"Looks good" holds for this piece, over a restart, and the next one shows again', async () => {
    const { db, finished, look, standing } = start();
    await look();
    const [{ piece }] = finished.standing();
    finished.see(piece.id);
    await look();
    expect([standing(), finished.seen()]).toEqual([[], [piece.id]]);
    const again = start([done()], { db });
    await again.look();
    expect([again.standing(), again.t3.asked]).toEqual([[], []]);
    again.studio.threads = [done('app', NEXT)];
    again.t3.endings.set('app', nextRun());
    await again.look();
    expect(again.standing()).toEqual([TIDY]);
  });

  it('stays said when the agent goes on and nothing comes of it', async () => {
    const { finished, look, standing, studio, t3 } = start();
    await look();
    finished.see(finished.standing()[0].piece.id);
    studio.threads = [done('app', THANKED)];
    t3.endings.set('app', thanked());
    await look();
    expect([standing(), t3.asked]).toEqual([[], ['app', 'app']]);
  });

  it('can be taken back, unless the piece is over by then', async () => {
    const { finished, look, standing, studio } = start();
    await look();
    const [{ piece }] = finished.standing();
    finished.see(piece.id);
    finished.unsee(piece.id);
    expect(standing()).toEqual([FASTER]);
    finished.see(piece.id);
    studio.threads = [done('app', { wroteAt: Date.parse(minute(40)) })];
    await look();
    finished.unsee(piece.id);
    await look();
    expect(standing()).toEqual([]);
  });

  it('is nothing for a piece that is over or that nobody knows', async () => {
    const { finished, look } = start();
    await look();
    const [{ piece }] = finished.standing();
    finished.end(piece.id);
    finished.see(piece.id);
    finished.see('done_unknown');
    expect([finished.seen(), finished.find('done_unknown')]).toEqual([[], null]);
  });
});

describe('T3 that is slow, away or gone', () => {
  it('is asked again a little later each time, for as long as it cannot say it yet', async () => {
    const { look, standing, t3 } = start();
    t3.endings.set('app', null);
    await look();
    for (const [seconds, times] of [[1, 1], [2, 2], [4, 3], [8, 4], [16, 5]]) {
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
      await look();
      expect(t3.asked).toHaveLength(times);
      await vi.advanceTimersByTimeAsync(1);
    }
    t3.endings.delete('app');
    await vi.advanceTimersByTimeAsync(600_000);
    expect([standing(), t3.asked.length]).toEqual([[FASTER], 6]);
  });

  it('is asked at once when the run ends, however long the agent was already done', async () => {
    const { look, standing, studio, t3 } = start([done('app', { isRunning: true })]);
    t3.endings.set('app', finishedRun({ runs: [{ ...RUN, status: 'running', completedAt: null }], checkpoints: [] }));
    await look();
    await vi.advanceTimersByTimeAsync(100_000);
    const asked = t3.asked.length;
    t3.endings.set('app', finishedRun({ checkpoints: [] }));
    studio.threads = [done('app')];
    vi.setSystemTime(Date.parse(minute(11)));
    await look();
    expect([t3.asked.length, standing()]).toEqual([asked + 1, []]);
    // And soon again for the files, which T3 looks at right after.
    t3.endings.delete('app');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(standing()).toEqual([FASTER]);
  });

  it('is not asked while the machine is away, and what is known stands meanwhile', async () => {
    const { look, standing, studio, t3 } = start();
    await look();
    studio.threads = [done('app', NEXT), done('new')];
    studio.state = 'offline';
    await look();
    expect(t3.asked).toEqual(['app']);
    studio.state = 'read';
    t3.endings.set('app', nextRun());
    await look();
    expect(standing()).toEqual([TIDY, 'studio:new The start page loads twice as fast now.']);
  });

  it('is asked about one thread after the other, also when more come meanwhile', async () => {
    const { finished, look, standing, studio, t3 } = start([done('a'), done('b')]);
    finished.look();
    expect(t3.asked).toEqual(['a']);
    studio.threads = [done('a'), done('b'), done('c')];
    await look();
    expect([t3.asked, standing().sort()]).toEqual([['a', 'b', 'c'], ['a', 'b', 'c'].map((id) => `studio:${id} The start page loads twice as fast now.`)]);
  });

  it('shows what it kept before the machine sent its threads after a restart', async () => {
    const { db, look } = start();
    await look();
    const again = start([], { db });
    again.studio.arrived = false;
    again.studio.state = 'sending';
    await again.look();
    expect(again.standing()).toEqual([FASTER]);
    again.studio.arrived = true;
    await again.look();
    expect(again.standing()).toEqual([]);
  });

  it('takes its words along when the machine is disconnected, and comes back without what looked good', async () => {
    const { db, finished, look, standing, t3, studio } = start([done('app'), done('other')]);
    await look();
    const [app, other] = ['studio:app', 'studio:other'].map((ref) => finished.standing().find((one) => one.ref === ref)!.piece.id);
    finished.see(app);
    finished.forget('studio');
    t3.machines = [];
    await look();
    expect([standing(), finished.find(app), finished.find(other), finished.detail(['studio:app', 'studio:other'])]).toEqual([[], null, null, { finished: [], finishedBefore: [] }]);
    expect(JSON.stringify(db.prepare('SELECT * FROM work_finished').all())).not.toMatch(/start page|Studio/);
    t3.machines = [studio];
    await look();
    expect(standing()).toEqual(['studio:other The start page loads twice as fast now.']);
    // Undo was pressed late, and the words are found anew.
    finished.unsee(app);
    expect(standing()).toEqual(['studio:other The start page loads twice as fast now.']);
    await look();
    expect(standing().sort()).toEqual([FASTER, 'studio:other The start page loads twice as fast now.']);
  });

  it('is asked no more after the end', async () => {
    const { finished, look, t3 } = start();
    t3.endings.set('app', null);
    await look();
    finished.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    await look();
    expect(t3.asked).toEqual(['app']);
  });
});

describe('the word of the plan', () => {
  const word = (more: object = {}): PlanWord => ({ upTo: 'report', finished: {
    messageId: 'report', at: minute(10), what: 'Start page, twice as fast', look: 'Open the start page on your phone.', url: 'https://example.com/start', ...more } });

  it('takes the place of what the first look said of the same message, and leaves "Looks good" as it is', async () => {
    const { finished, look, t3 } = start();
    await look();
    t3.plan.set('app', word());
    await look();
    expect(finished.standing()).toMatchObject([{ piece: { what: 'Start page, twice as fast', look: 'Open the start page on your phone.', url: 'https://example.com/start', by: 'plan' } }]);
    expect(finished.detail(['studio:app']).finished[0].report).toBe(REPORT);
    finished.see(finished.standing()[0].piece.id);
    t3.plan.set('app', word({ what: 'The start page is faster' }));
    await look();
    expect([finished.standing(), t3.asked]).toEqual([[], ['app']]);
  });

  it('names no address that is too long to send', async () => {
    const { finished, look, t3 } = start();
    t3.plan.set('app', word({ url: `https://example.com/${'a'.repeat(2_000)}` }));
    await look();
    expect(finished.standing()).toMatchObject([{ piece: { url: null } }]);
  });

  it('counts before the first look, and T3 is asked for the report alone', async () => {
    const { finished, look, standing, t3 } = start();
    t3.plan.set('app', word());
    t3.endings.set('app', finishedRun({ checkpoints: [] }));
    await look();
    expect(standing()).toEqual(['studio:app Start page, twice as fast']);
    expect([finished.detail(['studio:app']).finished[0].report, t3.asked]).toEqual([REPORT, ['app']]);
  });

  it('finds what the facts cannot say, such as a piece in the middle of the work', async () => {
    const { finished, look, t3 } = start([done('app', { said: { id: 'more', at: minute(20), isDone: false } })]);
    t3.plan.set('app', { ...word(), upTo: 'more' });
    await look();
    expect(finished.standing()).toMatchObject([{ piece: { at: minute(10), by: 'plan' } }]);
  });

  it('takes a wrong guess away, and the piece that the guess had ended stands again', async () => {
    const { look, standing, studio, t3 } = start();
    t3.plan.set('app', word());
    await look();
    studio.threads = [done('app', { ...NEXT, wroteAt: Date.parse(minute(0)) })];
    t3.endings.set('app', finishedRun({ messages: [ORDER, wrote('report', 'assistant', REPORT, 10), wrote('report-2', 'assistant', `Nothing to do.\n\n${closing('DONE')}`, 30)] }));
    await look();
    expect(standing()).toEqual(['studio:app Nothing to do.']);
    t3.plan.set('app', { ...word(), upTo: 'report-2' });
    await look();
    expect(standing()).toEqual(['studio:app Start page, twice as fast']);
  });

  it('says that nothing is finished, and then the first look says nothing either', async () => {
    const { changed, look, standing, t3 } = start();
    await look();
    expect(standing()).toEqual([FASTER]);
    t3.plan.set('app', { upTo: 'report', finished: null });
    await look();
    await look();
    expect([standing(), t3.asked, changed.mock.calls.length]).toEqual([[], ['app'], 2]);
  });

  it('leaves a newer message to the first look until the plan has read it', async () => {
    const { look, standing, studio, t3 } = start();
    t3.plan.set('app', { upTo: 'report', finished: null });
    await look();
    expect([standing(), t3.asked]).toEqual([[], []]);
    studio.threads = [done('app', NEXT)];
    t3.endings.set('app', nextRun());
    await look();
    expect(standing()).toEqual([TIDY]);
  });

  it('holds for all that the plan has read, also when nothing came of the newest message', async () => {
    const { look, standing, t3 } = start([done('app', THANKED)]);
    t3.plan.set('app', { upTo: 'report', finished: null });
    t3.endings.set('app', thanked());
    await look();
    expect([standing(), t3.asked]).toEqual([[], ['app']]);
  });

  it('brings back nothing that is over', async () => {
    const { look, standing, studio, t3 } = start();
    studio.threads = [done('app', { wroteAt: Date.parse(minute(11)) })];
    t3.plan.set('app', word());
    await look();
    expect(standing()).toEqual([]);
  });
});
