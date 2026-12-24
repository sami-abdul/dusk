import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { emptyEvidence, noteMessage, noteWindow, openClosingAsk } from '../t3-host/asks.js';
import { anotherMachine, at, cleanUp, DONE, dusk, FAILED, later, listed, NEEDS, said, type Machine, type Said } from './fixtures/linked-machine.js';

afterEach(cleanUp);

/** A message of a run, begun and finished at these minutes. */
const inRun = (run: number, id: string, role: Said['role'], text: string, begun: number, finished = begun): Said =>
  ({ ...said(id, role, text, begun), updatedAt: at(finished), runId: `run:${run}` });

/**
 * What an agent said in a run that it asked something in and then went on with. It asked from minute 2 to 3, and
 * the run ended at 9. T3 0.1.17 and 0.1.18 then give all that an ACP agent said since its last command the time
 * of that end.
 */
const work = (id: string, over = true): Said[] => [
  inRun(1, `${id}-task`, 'user', 'Do the page.', 0),
  inRun(1, `${id}-look`, 'assistant', 'I look at it.', 1, over ? 9 : 2),
  inRun(1, `ask-${id}`, 'assistant', NEEDS('pick a colour'), 2, over ? 9 : 3),
  { ...inRun(1, `${id}-on`, 'assistant', 'Meanwhile I do the footer.', 3, over ? 9 : 4), streaming: !over },
];
/** What a person or another agent sent at that minute. T3 lists it after all of the run that it had to wait for. */
const sent = (id: string, minute: number, by = 'user'): Said => ({ ...inRun(2, `${id}-sent`, 'user', 'Take blue.', minute), createdBy: by });
/** What the agent said to it. It asks for nothing, and says nothing of the ask. */
const next = (id: string): Said => inRun(2, `${id}-next`, 'assistant', 'I am on it.', 10, 12);

/** T3's row of such a thread, with when a person wrote last. */
const row = (id: string, wrote: number, more: Record<string, unknown> = {}) =>
  listed(id, id, { latestUserAuthoredMessageAt: at(wrote), latestUserMessageAt: at(wrote), latestRunCompletedAt: at(12), updatedAt: at(12), ...more });
const running = { status: 'running', activeRunId: 'run:1', latestRunId: 'run:1', latestRunCompletedAt: null, updatedAt: at(4) };
/** The run failed at that minute. */
const failed = (minute = 9) => ({ status: 'failed', latestRunId: 'run:1', latestRunCompletedAt: at(minute), updatedAt: at(minute) });
/** What the agent said, when it asked for that with a report of its failure. */
const reported = (id: string, over: boolean) => work(id, over).map((m) => (m.id === `ask-${id}` ? { ...m, text: FAILED('check the file') } : m));
const written = (all: Said[]) => all.map((m) => ({ ...m, streaming: false }));

const settle = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 5000 });
/** What the page shows for each thread. */
const states = async ({ call }: Awaited<ReturnType<typeof dusk>>) =>
  Object.fromEntries((await call('GET', '/snapshot')).body.workstreams.map((w: { title: string; status: string }) => [w.title, w.status]));
const open = (...ids: string[]) => Object.fromEntries(ids.map((id) => [`${id}/ask-${id}`, 'open']));

/** A machine whose agent has asked and works on, and Dusk, which has seen that. */
async function seen(id = 'colour', so = work(id, false)) {
  const t3 = await anotherMachine();
  t3.hold(row(id, 0, running), so);
  const inbox = await dusk(t3);
  await settle(async () => expect(await inbox.cards()).toEqual([id]));
  return { t3, inbox };
}

/** The run of a thread ends, and T3 says so: message by message, and then in its list. */
function ends(t3: Machine, id: string, wrote: number, after: Said[] = []) {
  t3.hold(row(id, wrote), [...work(id), ...after]);
  for (const message of work(id).filter((m) => m.role === 'assistant')) t3.live(id, 'message.updated', message);
  t3.send(t3.updated(t3.rows.get(id)!));
}

describe('An ask in the middle of a run that goes on', () => {
  it('is closed when it was answered before Dusk was connected, and open when it was not', async () => {
    const t3 = await anotherMachine();
    // Answered in T3 while the agent worked on: sent for after the run, or straight into it.
    t3.hold(row('answered', 5), [...work('answered'), sent('answered', 5), next('answered')]);
    t3.hold(row('steered', 5), [...work('steered'), { ...sent('steered', 5), runId: 'run:1' }]);
    // The agent went on in the very moment it had asked.
    t3.hold(row('quick', 5), [...work('quick').map((m) => (m.id === 'quick-on' ? { ...m, createdAt: at(2) } : m)), sent('quick', 5), next('quick')]);
    // Nobody answered these: nothing came, or it was sent before the agent had asked, or another agent sent it.
    t3.hold(row('waits', 0), work('waits'));
    t3.hold(row('before', 1.5), [...work('before'), sent('before', 1.5), next('before')]);
    t3.hold(row('typing', 2.5), [...work('typing'), sent('typing', 2.5), next('typing')]);
    t3.hold(row('agent', 0), [...work('agent'), sent('agent', 5, 'agent'), next('agent')]);
    const inbox = await dusk(t3);
    const waiting = ['agent', 'before', 'typing', 'waits'];
    await settle(async () => expect(await inbox.cards()).toEqual(waiting));
    await later();
    await inbox.sync.syncNow(true);
    expect(await inbox.cards()).toEqual(waiting);
    expect(inbox.asks()).toEqual(open(...waiting));
    expect(inbox.alerts.map((id) => id.split('/')[1]).sort()).toEqual(waiting);
  }, 20_000);

  it('is closed too when it was answered before Dusk was connected to a T3 that does not say when a person wrote', async () => {
    const t3 = await anotherMachine();
    t3.state.strange = true;
    t3.hold(row('unsaid', 5, { latestUserAuthoredMessageAt: undefined }), [...work('unsaid'), sent('unsaid', 5), next('unsaid')]);
    const inbox = await dusk(t3);
    await settle(async () => expect(t3.state.reads).toContain('unsaid'));
    await later();
    expect([await inbox.threads(), inbox.asks(), inbox.alerts]).toEqual([['unsaid'], {}, []]);
  }, 20_000);

  it('does not open as its run ends, when it was answered before that', async () => {
    const t3 = await anotherMachine();
    t3.hold(row('colour', 5, running), [...work('colour', false), sent('colour', 5)]);
    t3.hold(row('size', 0), work('size'));
    const inbox = await dusk(t3);
    await settle(async () => expect(await inbox.cards()).toEqual(['size']));
    expect(t3.state.subscribed).toEqual(['colour']);
    ends(t3, 'colour', 5, [sent('colour', 5)]);
    await settle(async () => expect(t3.state.reads.filter((id) => id === 'colour').length).toBeGreaterThan(0));
    await later();
    expect(await inbox.cards()).toEqual(['size']);
    expect(inbox.asks()).toEqual(open('size'));
  }, 20_000);

  it('stays open through the end of its run and a restart, until somebody answers it', async () => {
    const { t3, inbox } = await seen();
    // Sent before the agent had finished asking, so this answers something else.
    const early = sent('colour', 2.5);
    ends(t3, 'colour', 2.5, [early, next('colour')]);
    await settle(async () => expect(t3.state.reads).toContain('colour'));
    await later();
    expect(inbox.asks()).toEqual(open('colour'));
    await inbox.close();
    const again = await dusk(t3, inbox.dbPath);
    await settle(async () => expect((await again.feed()).threads).toHaveLength(1));
    await later();
    expect([await again.cards(), again.asks()]).toEqual([['colour'], open('colour')]);
    t3.hold(row('colour', 13, { updatedAt: at(13) }), [...work('colour'), early, next('colour'), { ...sent('colour', 13), id: 'answer', runId: 'run:3' }]);
    t3.send(t3.updated(t3.rows.get('colour')!));
    await settle(async () => expect(again.asks()).toEqual({ 'colour/ask-colour': 'answered_in_t3' }));
  }, 20_000);

  it('takes no second answer once it was answered in T3 while it was open here', async () => {
    const { t3, inbox } = await seen();
    // Dusk has not heard of it yet.
    t3.hold(row('colour', 5), [...work('colour'), sent('colour', 5)]);
    expect(await inbox.answer('colour', 'Take red.')).toEqual([409, 'This was already answered in T3.']);
    expect(t3.state.answers).toEqual([]);
  }, 20_000);

  it('stays open when the agent goes on so far that T3 no longer sends the ask', async () => {
    const t3 = await anotherMachine();
    const more = (id: string) => [next(id), ...[13, 14, 15].map((minute) => inRun(2, `${id}-${minute}`, 'assistant', 'One more step.', minute))];
    t3.hold(row('agent', 0), work('agent'));
    t3.hold(row('before', 1.5), [...work('before'), sent('before', 1.5)]);
    const inbox = await dusk(t3);
    await settle(async () => expect(await inbox.cards()).toEqual(['agent', 'before']));
    // Of the run with the ask only its last words are left, or nothing at all: then what waited for its end comes first.
    t3.state.runs.set('before', [{ id: 'run:1', status: 'completed', startedAt: at(0) }, { id: 'run:2', status: 'completed', startedAt: at(9.1) }]);
    t3.hold(row('agent', 0, { updatedAt: at(15) }), [...work('agent').slice(-1), sent('agent', 9.5, 'agent'), ...more('agent')]);
    t3.hold(row('before', 1.5, { updatedAt: at(15) }), [sent('before', 1.5), ...more('before')]);
    const reads = t3.state.reads.length;
    t3.send(t3.updated(t3.rows.get('agent')!), t3.updated(t3.rows.get('before')!));
    await settle(async () => expect(t3.state.reads.slice(reads)).toEqual(expect.arrayContaining(['agent', 'before'])));
    await later();
    expect(inbox.asks()).toEqual(open('agent', 'before'));
  }, 20_000);

  it('stays open, and takes an answer, when T3 leaves it out while messages from before it still wait for their run', async () => {
    const t3 = await anotherMachine();
    const ids = ['one', 'two'];
    for (const id of ids) t3.hold(row(id, 0, running), work(id, false));
    const inbox = await dusk(t3);
    await settle(async () => expect(await inbox.cards()).toEqual(ids));
    await inbox.close();
    // T3 sends the newest messages. Behind them comes what the run began with, and then all that waits for its end.
    const read = (id: string) => [inRun(1, `${id}-on`, 'assistant', 'Meanwhile I do the footer.', 3, 4), inRun(1, `${id}-more`, 'assistant', 'One more step.', 4, 5),
      inRun(1, `${id}-task`, 'user', 'Do the page.', 0), sent(id, 1.5)];
    t3.hold(row('one', 1.5, running), read('one'));
    t3.hold(row('two', 1.7, running), [...read('two'), inRun(3, 'two-second', 'user', 'And the title.', 1.7)]);
    for (const id of ids) {
      t3.state.runs.set(id, [{ id: 'run:1', status: 'running', startedAt: at(0) }, ...[2, 3].map((run) => ({ id: `run:${run}`, status: 'queued', startedAt: null }))]);
    }
    const again = await dusk(t3, inbox.dbPath);
    await settle(async () => expect(t3.state.subscribed.slice(ids.length).sort()).toEqual(ids));
    await later();
    expect([await again.cards(), again.asks()]).toEqual([ids, open(...ids)]);
    for (const id of ids) expect(await again.answer(id, 'Take red.')).toEqual([200, undefined]);
    expect(t3.state.answers).toEqual(ids.map((id) => `${id}: [Re: pick a colour]\n\nTake red.`));
  }, 20_000);

  it.each([['while Dusk looks on', false, false], ['while Dusk looks on and one more message waits', false, true], ['after Dusk started again', true, false]])(
    'takes an answer that quotes it while the agent only uses tools for somebody else, %s', async (_when, restart, waits) => {
    const t3 = await anotherMachine();
    // It ended its run with the ask.
    t3.hold(row('colour', 0, { latestRunCompletedAt: at(3), updatedAt: at(3) }), work('colour', false).slice(0, 3));
    const inbox = await dusk(t3);
    await settle(async () => expect(await inbox.cards()).toEqual(['colour']));
    if (restart) await inbox.close();
    // Of a run without a word of the agent, T3 sends only what it began with.
    // The list names the run that the last message will begin, also while that one waits.
    t3.state.runs.set('colour', [{ id: 'run:2', status: 'running', startedAt: at(10) }, ...(waits ? [{ id: 'run:3', status: 'queued', startedAt: null }] : [])]);
    t3.hold(row('colour', 0, { ...running, activeRunId: 'run:2', latestRunId: 'run:2', latestRunStartedAt: at(10), updatedAt: at(11),
      ...(waits ? { status: 'queued', latestRunId: 'run:3', latestRunStartedAt: null } : {}) }),
    [sent('colour', 10, 'agent'), ...(waits ? [{ ...sent('colour', 10.5, 'agent'), id: 'colour-waits', runId: 'run:3' }] : [])]);
    if (!restart) t3.send(t3.updated(t3.rows.get('colour')!));
    const now = restart ? await dusk(t3, inbox.dbPath) : inbox;
    await settle(async () => expect(t3.state.subscribed).toEqual(['colour']));
    await later();
    expect([await now.cards(), now.asks()]).toEqual([['colour'], open('colour')]);
    expect(await now.answer('colour', 'Take red.')).toEqual([200, undefined]);
    expect(t3.state.answers).toEqual(['colour: [Re: pick a colour]\n\nTake red.']);
  }, 20_000);

  it.each([['first seen then', false], ['while Dusk looks on', true]])(
    'has a card when T3 calls its run failed after a person wrote in the middle of it, %s', async (_when, watched) => {
    const t3 = await anotherMachine();
    // What a person wrote went straight into the run, or it waited, and T3 holds what waits when a run fails. Or the agent went on
    // from there and closed with something else. The messages of one agent have the time of the run's end.
    const steered = (id: string): Said => ({ ...sent(id, 5), runId: 'run:1' });
    const ids: Record<string, { over?: boolean; since: Said[]; held?: boolean }> = {
      again: { since: [steered('again'), inRun(1, 'again-done', 'assistant', DONE, 6, 7)] },
      held: { since: [sent('held', 5)], held: true },
      steered: { over: true, since: [steered('steered')] },
    };
    const names = Object.keys(ids);
    if (watched) for (const id of names) t3.hold(row(id, 0, running), reported(id, false));
    const fails = () => names.forEach((id) => {
      const { over = false, since, held } = ids[id];
      t3.state.runs.set(id, [{ id: 'run:1', status: 'failed', startedAt: at(0), completedAt: at(9) },
        ...(held ? [{ id: 'run:2', status: 'queued', startedAt: null, queueHeld: true }] : [])]);
      t3.hold(row(id, 5, failed()), [...written(reported(id, over)), ...since]);
    });
    if (!watched) fails();
    const inbox = await dusk(t3);
    if (watched) {
      await settle(async () => expect(t3.state.subscribed.slice().sort()).toEqual(names));
      for (const id of names) for (const message of ids[id].since) t3.live(id, 'message.updated', message);
      await later();
      expect(await inbox.cards()).toEqual([]);
      fails();
      for (const id of names) t3.send(t3.updated(t3.rows.get(id)!));
    }
    await settle(async () => expect(t3.state.reads).toEqual(expect.arrayContaining(names)));
    await later();
    expect(await inbox.cards()).toEqual(names);
    // An answer from here goes out, and what a person writes in T3 after the failure deals with it too.
    expect(await inbox.answer('held', 'Try it again.')).toEqual([200, undefined]);
    for (const id of ['again', 'steered']) {
      t3.hold(row(id, 10, { ...failed(), updatedAt: at(10) }), [...t3.messages.get(id)!, { ...sent(id, 10), id: `${id}-answer` }]);
      t3.send(t3.updated(t3.rows.get(id)!));
    }
    await settle(async () => expect(await inbox.cards()).toEqual([]));
    expect(t3.state.answers).toEqual(['held: [Re: check the file]\n\nTry it again.']);
    // What T3 holds is not under way.
    expect(await states(inbox)).toEqual({ again: 'failed', held: 'failed', steered: 'failed' });
  }, 20_000);

  it('keeps the card of a run that T3 tried again and that failed again after a person wrote, also when Dusk was off meanwhile', async () => {
    const t3 = await anotherMachine();
    const fails = (minute: number, wrote: number, ...since: Said[]) => {
      t3.state.runs.set('colour', [{ id: 'run:1', status: 'failed', startedAt: at(0), completedAt: at(minute) }]);
      t3.hold(row('colour', wrote, failed(minute)), [...written(reported('colour', false)), ...since]);
    };
    fails(9, 0);
    const inbox = await dusk(t3);
    await settle(async () => expect(inbox.asks()).toMatchObject(open('colour')));
    await inbox.close();
    fails(12, 11, { ...sent('colour', 11), runId: 'run:1' });
    const again = await dusk(t3, inbox.dbPath);
    await settle(async () => expect((await again.feed()).threads).toHaveLength(1));
    await later();
    expect(await again.cards()).toEqual(['colour']);
    expect(again.asks()).toMatchObject(open('colour'));
  }, 20_000);

  it('sends a question back again when its run failed and T3 holds the first one, and shows the thread as failed then', async () => {
    const { t3, inbox } = await seen();
    const why = () => inbox.answer('colour', 'Why?');
    expect(await why()).toEqual([200, undefined]);
    const userMessageId = t3.state.commands[0].messageId;
    const now = (more: Record<string, unknown>, first: object, second: object = {}) => {
      t3.state.runs.set('colour', [{ id: 'run:1', startedAt: at(0), ...first }, { id: 'run:2', status: 'queued', startedAt: null, userMessageId, ...second }]);
      t3.hold(row('colour', 5, more), [...work('colour', false), { ...sent('colour', 5), id: userMessageId, text: 'Why?' }]);
    };
    // It waits for the end of the run, so a second window has nothing to add.
    now(running, { status: 'running' });
    expect(await why()).toEqual([200, undefined]);
    expect(t3.state.answers).toEqual(['colour: Why?']);
    // T3 holds it from the failure on, until a person writes once more.
    now(failed(), { status: 'failed', completedAt: at(9) }, { queueHeld: true });
    t3.live('colour', 'run.updated', { id: 'run:2', status: 'queued', startedAt: null, userMessageId, queueHeld: true });
    t3.send(t3.updated(t3.rows.get('colour')!));
    expect(await why()).toEqual([200, undefined]);
    expect(t3.state.answers).toEqual(['colour: Why?', 'colour: Why?']);
    const [card] = (await inbox.feed()).cards;
    expect((await inbox.call('POST', `/cards/${encodeURIComponent(card.id)}/status`, { status: 'done' })).status).toBe(200);
    await settle(async () => expect(await states(inbox)).toEqual({ colour: 'failed' }));
  }, 20_000);

  it('opens again when a read shows that what closed it came first, in the very same moment', async () => {
    // The agent said it all at once.
    const said = (over: boolean) => work('colour', over).map((m) => (m.id === 'ask-colour' ? { ...m, createdAt: at(3) } : m));
    const { t3, inbox } = await seen('colour', said(false));
    const [task, look, ask, on] = said(true);
    const same = { ...sent('colour', 3), runId: 'run:1' };
    t3.live('colour', 'message.updated', same);
    await settle(async () => expect(inbox.asks()).toEqual({ 'colour/ask-colour': 'answered_in_t3' }));
    t3.hold(row('colour', 3), [task, look, same, ask, on]);
    t3.send(t3.updated(t3.rows.get('colour')!));
    await settle(async () => expect(inbox.asks()).toEqual(open('colour')));
  }, 20_000);

  it('keeps the words the agent changed when a read from before arrives late', () => {
    const evidence = emptyEvidence();
    noteWindow(evidence, work('colour'));
    noteMessage(evidence, { ...work('colour')[2], text: NEEDS('pick a size'), updatedAt: at(20) });
    noteWindow(evidence, work('colour'));
    expect(openClosingAsk(evidence)?.text).toContain('pick a size');
  });

  it('closes at the next read when an earlier version filed it with the time of the run\'s end', async () => {
    const { t3, inbox } = await seen();
    await inbox.close();
    const store = new Store(inbox.dbPath);
    store.db.prepare('UPDATE environment_asks SET ask_at = ?').run(at(9));
    store.close();
    t3.hold(row('colour', 5), [...work('colour'), sent('colour', 5), next('colour')]);
    const again = await dusk(t3, inbox.dbPath);
    await settle(async () => expect(again.asks()).toEqual({ 'colour/ask-colour': 'answered_in_t3' }));
    expect(await again.cards()).toEqual([]);
  }, 20_000);
});
