import { afterEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { linkedSource } from '../t3-host/linked-source.js';
import type { InboxCard } from '../types.js';
import {
  anotherMachine, at, cleanUp, database, dusk, FAILED, later, listed, NEEDS, ownHistory, pair, said, type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

type Dusk = Awaited<ReturnType<typeof dusk>>;

const TITLE = 'Build the app for the store';
const TASK = said('build-start', 'user', 'Build the app and send it to the store.', 0);
const CERTIFICATE = 'The signing certificate ran out on 20 December.';
const DISK = 'There is no space left on the disk.';
/** The thread once a run of it failed, as T3 lists it. */
const failed = (lastError: string | null, extra: Record<string, unknown> = {}): Listed =>
  listed('build', TITLE, { status: 'failed', lastError, lastErrorClass: lastError && 'provider_error', ...extra });
/** The same while its first run is at work. */
const atWork = (extra: Record<string, unknown> = {}): Listed =>
  listed('build', TITLE, { status: 'running', activeRunId: 'run:build:1', latestRunCompletedAt: null, ...extra });
/** A step of a run that failed, as the thread itself tells it. That of the run's first node is why the run failed. */
const step = (message: string, { run = 1, node = 'root' } = {}) => ({
  id: `turn-item:error:${run}:${node}`, threadId: 'build', runId: `run:build:${run}`, nodeId: `node:${run}:${node}`, type: 'error', status: 'failed',
  title: 'Provider error', ordinal: 9, startedAt: at(1), completedAt: at(1), updatedAt: at(1),
  failure: { class: 'provider_error', message, code: null, retryable: false },
});
/** What the thread itself tells of a run. */
const run = (status: string, number = 1) => ({ id: `run:build:${number}`, rootNodeId: `node:${number}:root`, status,
  startedAt: at(0), completedAt: status === 'failed' ? at(1) : null });
const cardOf = async (d: Dusk): Promise<InboxCard> => (await d.board())[TITLE];
const says = async (d: Dusk) => { const card = await cardOf(d); return card && [card.status, card.summary]; };
/** Waits until the thread's card is open and says this first. */
const opens = (d: Dusk, summary: string) => vi.waitFor(async () => expect(await says(d)).toEqual(['open', summary]), { timeout: 5000 });
/** What the alerts said. */
const alerted = () => vi.mocked(webpush.sendNotification).mock.calls.map(([, payload]) => (JSON.parse(String(payload)) as { body: string }).body);
/** Dusk while it follows the thread's first run. */
async function followed(t3: Machine) {
  t3.hold(atWork(), [TASK]);
  const d = await dusk(t3);
  await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build']), { timeout: 5000 });
  return d;
}

describe('The card of a run that failed', () => {
  it('says that the run stopped and why, and not the words of its task', async () => {
    const t3 = await anotherMachine();
    t3.hold(failed(CERTIFICATE), [TASK]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.reads).toContain('build'), { timeout: 5000 });
    await later();
    expect(await cardOf(d)).toMatchObject({ kind: 'failed_run', status: 'open', askMessageId: null, askCreatedAt: at(1), items: [],
      summary: `The run stopped: ${CERTIFICATE}`, body: `The run stopped: ${CERTIFICATE}`, title: expect.stringContaining('The run stopped') });
    expect((await cardOf(d)).metadata.failure).toEqual({ reason: CERTIFICATE });
  });

  it('says why from the first moment, also in its alert, when the thread itself tells it before T3\'s list does', async () => {
    const t3 = await anotherMachine();
    const d = await followed(t3);
    t3.live('build', 'turn-item.updated', step(CERTIFICATE));
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, `The run stopped: ${CERTIFICATE}`);
    // A row from before that, and then the one that says it too.
    t3.send(t3.updated(atWork({ title: TITLE }), 1));
    t3.hold(failed(CERTIFICATE));
    t3.send(t3.updated(t3.rows.get('build')!));
    await later();
    await d.sync.syncNow(true);
    expect(await says(d)).toEqual(['open', `The run stopped: ${CERTIFICATE}`]);
    expect(alerted()).toEqual([`The run stopped: ${CERTIFICATE}`]);
  });

  it.each(['failed', 'running'])('says why from the first moment too when that is known before Dusk follows the thread, and its run is %s then', async (status) => {
    const t3 = await anotherMachine();
    // T3's list says that it failed only a moment later.
    t3.hold(atWork(), [TASK]);
    t3.state.runs.set('build', [run(status)]);
    t3.state.wentWrong.set('build', [{ type: 'command_execution' }, step(CERTIFICATE), step('Your answer may not have reached the agent.', { node: 'question' })]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build']), { timeout: 5000 });
    if (status === 'running') t3.live('build', 'run.updated', run('failed'));
    await opens(d, `The run stopped: ${CERTIFICATE}`);
    t3.hold(failed(CERTIFICATE));
    t3.send(t3.updated(t3.rows.get('build')!));
    await later();
    await d.sync.syncNow(true);
    expect(await says(d)).toEqual(['open', `The run stopped: ${CERTIFICATE}`]);
    expect(alerted()).toEqual([`The run stopped: ${CERTIFICATE}`]);
  });

  it('says that T3 does not say why when it does not, also when a step before that went wrong', async () => {
    const t3 = await anotherMachine();
    const d = await followed(t3);
    t3.live('build', 'turn-item.updated', step('Your answer may not have reached the agent.', { node: 'question' }));
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, 'The run stopped');
    expect((await cardOf(d)).body).toBe('The run stopped. T3 does not say why.');
    t3.hold(failed(null, { title: TITLE }));
    t3.send(t3.updated(t3.rows.get('build')!));
    await later();
    expect(await cardOf(d)).toMatchObject({ status: 'open', summary: 'The run stopped', body: 'The run stopped. T3 does not say why.' });
  });

  it('never has the reason of the run before it, whichever T3 sends last', async () => {
    const t3 = await anotherMachine();
    t3.hold(failed(DISK), [TASK]);
    const d = await dusk(t3);
    await opens(d, `The run stopped: ${DISK}`);
    // A person has it go on, and that run fails too. The thread itself does not say why.
    const second = { latestRunId: 'run:build:2', latestRunStartedAt: at(3), latestUserMessageAt: at(3), latestUserAuthoredMessageAt: at(3), updatedAt: at(3) };
    const messages = [TASK, said('build-again', 'user', 'I made room. Try again.', 3)];
    t3.state.wentWrong.set('build', [step(DISK)]);
    t3.hold(atWork({ ...second, activeRunId: 'run:build:2' }), messages);
    t3.send(t3.updated(t3.rows.get('build')!));
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build']), { timeout: 5000 });
    const before = t3.state.sequence;
    t3.live('build', 'run.updated', { ...run('failed', 2), startedAt: at(3), completedAt: at(4) });
    await opens(d, 'The run stopped');
    // The thread says once more how its first run ended.
    t3.live('build', 'run.updated', run('failed'));
    await later();
    expect(await says(d)).toEqual(['open', 'The run stopped']);
    // T3's list says why a moment later, and a row from before that comes last.
    const ended = { ...second, latestRunCompletedAt: at(4), updatedAt: at(4) };
    t3.hold(failed(CERTIFICATE, ended), messages);
    t3.send(t3.updated(t3.rows.get('build')!));
    await opens(d, `The run stopped: ${CERTIFICATE}`);
    t3.send(t3.updated(failed(DISK), before));
    await later();
    expect(await says(d)).toEqual(['open', `The run stopped: ${CERTIFICATE}`]);
    // Tried again, the same run fails without a reason.
    t3.hold(failed(null, ended), messages);
    t3.drop();
    await opens(d, 'The run stopped');
  });

  it('says the new reason when T3 tries the same run again and it fails for another one', async () => {
    const t3 = await anotherMachine();
    t3.hold(failed(DISK), [TASK]);
    const d = await dusk(t3);
    await opens(d, `The run stopped: ${DISK}`);
    t3.hold(atWork());
    t3.send(t3.updated(t3.rows.get('build')!));
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build']), { timeout: 5000 });
    t3.live('build', 'turn-item.updated', step(CERTIFICATE));
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, `The run stopped: ${CERTIFICATE}`);
  });

  it('keeps the reason of the run when a step of it goes wrong after that, also after its end', async () => {
    const t3 = await anotherMachine();
    const d = await followed(t3);
    const lost = step('Your answer may not have reached the agent.', { node: 'question' });
    t3.live('build', 'turn-item.updated', step(CERTIFICATE));
    t3.live('build', 'turn-item.updated', lost);
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, `The run stopped: ${CERTIFICATE}`);
    t3.live('build', 'turn-item.updated', lost);
    t3.live('build', 'run.updated', run('failed'));
    await later();
    expect(await says(d)).toEqual(['open', `The run stopped: ${CERTIFICATE}`]);
  });

  it('forgets the reason when T3 tries the same run again and nothing says why that fails', async () => {
    const t3 = await anotherMachine();
    t3.hold(failed(DISK), [TASK]);
    const d = await dusk(t3);
    await opens(d, `The run stopped: ${DISK}`);
    // T3 still lists what went wrong the first time, and says that it is over with.
    t3.state.wentWrong.set('build', [{ ...step(DISK), status: 'cancelled' }]);
    t3.hold(atWork());
    t3.send(t3.updated(t3.rows.get('build')!));
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build']), { timeout: 5000 });
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, 'The run stopped');
  });

  it('forgets it too when T3 tries the run again while Dusk still follows the thread', async () => {
    const t3 = await anotherMachine();
    const d = await followed(t3);
    t3.live('build', 'turn-item.updated', step(DISK));
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, `The run stopped: ${DISK}`);
    t3.live('build', 'turn-item.updated', { ...step(DISK), status: 'cancelled' });
    t3.live('build', 'run.updated', run('running'));
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, 'The run stopped');
  });

  it('forgets it too when the connection broke after the thread told it and before the run was over', async () => {
    const t3 = await anotherMachine();
    const d = await followed(t3);
    t3.live('build', 'turn-item.updated', step(DISK));
    await later();
    t3.hold(failed(DISK));
    t3.drop();
    await opens(d, `The run stopped: ${DISK}`);
    t3.hold(atWork());
    t3.send(t3.updated(t3.rows.get('build')!));
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build', 'build']), { timeout: 5000 });
    t3.live('build', 'run.updated', run('failed'));
    await vi.waitFor(async () => expect(await says(d)).toEqual(['open', 'The run stopped']), { timeout: 5000 });
  });

  it('keeps the reason from T3\'s list when the thread replays the failed run without a step error', async () => {
    const t3 = await anotherMachine();
    const d = await followed(t3);
    t3.hold(failed(CERTIFICATE));
    t3.send(t3.updated(t3.rows.get('build')!));
    await opens(d, `The run stopped: ${CERTIFICATE}`);
    t3.live('build', 'run.updated', run('failed'));
    await later();
    expect(await says(d)).toEqual(['open', `The run stopped: ${CERTIFICATE}`]);
  });

  it('keeps the reason after a restart when an older T3 says it only in the thread itself', async () => {
    const t3 = await anotherMachine();
    const older = { lastError: undefined, lastErrorClass: undefined };
    t3.hold(atWork(older), [TASK]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build']), { timeout: 5000 });
    t3.live('build', 'turn-item.updated', step(DISK));
    t3.live('build', 'run.updated', run('failed'));
    await opens(d, `The run stopped: ${DISK}`);
    t3.hold(failed(null, older));
    t3.send(t3.updated(t3.rows.get('build')!));
    await later();
    await d.close();
    const next = await dusk(t3, d.dbPath);
    await next.sync.syncNow(true);
    await later();
    expect(await says(next)).toEqual(['open', `The run stopped: ${DISK}`]);
    // A later try of that run ends at another time, and nothing says why it failed.
    t3.hold(failed(null, { ...older, latestRunCompletedAt: at(6), updatedAt: at(6) }));
    t3.send(t3.updated(t3.rows.get('build')!));
    await opens(next, 'The run stopped');
  });

  it('keeps the reason beside a question on an older T3 when a later list row renames the thread', async () => {
    const t3 = await anotherMachine();
    const older = { lastError: undefined, lastErrorClass: undefined };
    const messages = [TASK, said('build-end', 'assistant', NEEDS('Choose the header'), 1)];
    t3.hold(atWork(older), messages);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(t3.state.subscribed).toEqual(['build']), { timeout: 5000 });
    t3.live('build', 'turn-item.updated', step(DISK));
    t3.live('build', 'run.updated', run('failed'));
    await vi.waitFor(async () => expect((await cardOf(d))?.metadata.failure).toEqual({ reason: DISK }), { timeout: 5000 });
    t3.hold(failed(null, { ...older, title: 'Build and upload', latestRunCompletedAt: at(2), updatedAt: at(2) }), messages);
    t3.send(t3.updated(t3.rows.get('build')!));
    await later();
    expect((await d.board())['Build and upload']?.metadata.failure).toEqual({ reason: DISK });
  });

  it('has the start of a long reason in the list and all of it inside, with its tokens hidden', async () => {
    const t3 = await anotherMachine();
    const token = 'ghp_' + 'a1B2c3D4e5'.repeat(4);
    const long = `The store refused the upload with ${token}. ${'It took a very long time. '.repeat(20)}`.trim();
    t3.hold(failed(`\n${long}\nat upload (build.ts:12)`), [TASK]);
    const d = await dusk(t3);
    await vi.waitFor(async () => expect((await cardOf(d))?.status).toBe('open'), { timeout: 5000 });
    const { summary, body } = await cardOf(d);
    expect(summary).toMatch(/^The run stopped: The store refused the upload with \[masked:token\]\. It took a very long time\..*…$/);
    expect(summary.length).toBeLessThanOrEqual(180);
    expect(body).toBe(`The run stopped: ${long.replace(token, '[masked:token]')}\nat upload (build.ts:12)`);
  });

  it('knows when a limit ends, and is not urgent when T3 has the agent go on by itself then', async () => {
    const t3 = await anotherMachine();
    const limit = 'You have used up your plan for now.';
    const row = (usageLimitResetAt: string, extra = {}) => failed(limit, { lastErrorClass: 'usage_limit', usageLimitResetAt, ...extra });
    t3.hold(row(at(0)), [TASK]);
    const d = await dusk(t3);
    await opens(d, `The run stopped: ${limit}`);
    const now = async () => { const { priority, metadata } = await cardOf(d); return [priority, metadata.failure]; };
    // The end of a limit that was over before the run stopped helps nobody.
    expect(await now()).toEqual(['urgent', { reason: limit }]);
    const until = at(300);
    const update = async (extra = {}) => { t3.send(t3.updated(row(until, extra))); await later(); return now(); };
    expect(await update()).toEqual(['urgent', { reason: limit, limitEndsAt: until }]);
    // T3 decides a moment later that it goes on. What it decided for an earlier run does not count.
    const goesOn = (runId: string) => update({ limitRecovery: { requestId: 'command-1', runId, resetAt: until, autoResume: true, snooze: false } });
    expect(await goesOn('run:build:0')).toEqual(['urgent', { reason: limit, limitEndsAt: until }]);
    expect(await goesOn('run:build:1')).toEqual(['normal', { reason: limit, limitEndsAt: until, goesOn: true }]);
    await d.sync.syncNow(true);
    expect(alerted()).toEqual([`The run stopped: ${limit}`]);
  });

  it.each([
    ['a question', NEEDS('Choose the header'), { kind: 'decision', summary: 'Choose the header' }],
    ['a report of its own', FAILED('Check the build'), { kind: 'failed_run', summary: 'Check the build' }],
  ])('has the reason beside the words of its agent when that ended with %s', async (_what, text, card) => {
    const t3 = await anotherMachine();
    t3.hold(failed(CERTIFICATE), [TASK, said('build-end', 'assistant', text, 1)]);
    const d = await dusk(t3);
    await vi.waitFor(async () => expect((await cardOf(d))?.askMessageId).toBe('build-end'), { timeout: 5000 });
    expect(await cardOf(d)).toMatchObject({ ...card, body: text, metadata: { failure: { reason: CERTIFICATE } } });
  });

  it.each([['a report', FAILED], ['a question', NEEDS]])('has the reason that T3 names now beside %s it kept, before it has read the thread again', async (_what, ends) => {
    const t3 = await anotherMachine();
    t3.hold(failed(CERTIFICATE), [TASK, said('build-end', 'assistant', ends('Check the build'), 1)]);
    const d = await dusk(t3);
    await vi.waitFor(async () => expect((await cardOf(d))?.askMessageId).toBe('build-end'), { timeout: 5000 });
    await d.close();
    t3.state.failReads = Infinity;
    t3.hold(failed(DISK));
    const next = await dusk(t3, d.dbPath);
    await vi.waitFor(async () => expect((await cardOf(next)).metadata.failure).toEqual({ reason: DISK }), { timeout: 5000 });
    expect(await cardOf(next)).toMatchObject({ status: 'open', askMessageId: 'build-end', summary: 'Check the build' });
  });

  it('forgets the reason once T3 tried the run again and that went well', async () => {
    const t3 = await anotherMachine();
    const messages = [TASK, said('build-end', 'assistant', NEEDS('Choose the header'), 1)];
    t3.hold(failed(CERTIFICATE), messages);
    const d = await dusk(t3);
    await vi.waitFor(async () => expect((await cardOf(d))?.metadata).toMatchObject({ runFailed: true, failure: { reason: CERTIFICATE } }), { timeout: 5000 });
    t3.hold(listed('build', TITLE), messages);
    t3.drop();
    await vi.waitFor(async () => expect((await cardOf(d)).metadata.runFailed).toBeUndefined(), { timeout: 5000 });
    expect((await cardOf(d)).metadata.failure).toBeUndefined();
    expect(await says(d)).toEqual(['open', 'Choose the header']);
  });

  it('has these words after an update too, while its machine is away, and neither alerts again nor comes back when it was done', async () => {
    const t3 = await anotherMachine();
    t3.hold(failed(CERTIFICATE), [TASK]);
    t3.hold(listed('site', 'Put the site online', { status: 'failed', lastError: DISK }), [said('site-start', 'user', 'Put it online.', 0)]);
    const d = await dusk(t3);
    await opens(d, `The run stopped: ${CERTIFICATE}`);
    await vi.waitFor(async () => expect((await d.board())['Put the site online']?.status).toBe('open'), { timeout: 5000 });
    await d.sync.syncNow(true);
    const { id } = await cardOf(d);
    const site = (await d.board())['Put the site online'].id;
    // What a machine brings as it connects makes one alert.
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    d.store.updateCardStatus(site, 'done', { resolutionNote: 'marked_done_in_inbox' });
    // An earlier version took the last words of the thread, which are the person's own here.
    d.store.db.exec(`UPDATE environment_asks SET content_json = json_remove(json_set(content_json, '$.summary', 'Run failed', '$.body', '${TASK.text}'), '$.failure')`);
    d.store.db.exec(`UPDATE cards SET title = '${TITLE}: Run failed', summary = 'Run failed', body = '${TASK.text}', metadata_json = json_remove(metadata_json, '$.failure')`);
    await d.close();
    t3.state.away = true;
    const next = await dusk(t3, d.dbPath);
    await next.sync.syncNow(true);
    expect(await cardOf(next)).toMatchObject({ id, status: 'open', summary: 'The run stopped', body: 'The run stopped' });
    await next.close();
    t3.state.away = false;
    const last = await dusk(t3, d.dbPath);
    await opens(last, `The run stopped: ${CERTIFICATE}`);
    await last.sync.syncNow(true);
    await later();
    expect([(await cardOf(last)).id, next.alerts, last.alerts]).toEqual([id, [], []]);
    expect(last.store.getCardById(site)).toMatchObject({ status: 'done', resolutionNote: 'marked_done_in_inbox' });
  });
});

describe('The card of a run that failed on this computer, whose history Dusk reads too', () => {
  const usual = { ...READER_BOUNDS };
  afterEach(() => { Object.assign(READER_BOUNDS, usual); });
  const reports = (number: number, minute: number, runId = `run:build:${number}`): Said =>
    ({ ...said(`build-end-${number}`, 'assistant', FAILED('Free some space on the disk'), minute), runId });
  /** Another agent has it go on, so nobody has dealt with what it said before. */
  const goOn = (minute: number) => ({ ...said(`build-go-${minute}`, 'user', 'Try again.', minute), createdBy: 'agent' });
  /** This computer: what T3 says over the link, and what the history reader finds. */
  async function here(row: Listed, messages: Said[]) {
    const [t3, history, dbPath] = [await anotherMachine(), ownHistory(), database()];
    t3.hold(row, messages);
    history.hold(row, messages);
    pair(dbPath, { local: t3 });
    const d = await dusk(null, dbPath, history.config);
    const read = async () => { await d.sync.syncNow(true); await d.environments.checkLocal(); };
    await read();
    return { t3, history, d, read };
  }
  const stored = (d: Dusk) => d.store.listCards().filter((card) => card.threadId);

  it('says why, with one alert, when its agent left no word that the reader could find', async () => {
    Object.assign(READER_BOUNDS, { askWaitMs: 300 });
    const { d, read } = await here(failed(CERTIFICATE), [TASK]);
    await opens(d, `The run stopped: ${CERTIFICATE}`);
    await read();
    expect(stored(d)).toHaveLength(1);
    expect(alerted()).toEqual([`The run stopped: ${CERTIFICATE}`]);
  });

  it.each([
    ['a question', NEEDS('Choose the header'), { kind: 'decision', summary: 'Choose the header', metadata: { runFailed: true } }],
    ['a report', FAILED('Check the build'), { kind: 'failed_run', summary: 'Check the build' }],
  ])('says why beside the words of its agent, as long as T3 calls it failed, on the card that the reader made of %s', async (_what, text, card) => {
    const messages = [TASK, said('build-end', 'assistant', text, 1)];
    const { t3, d } = await here(failed(CERTIFICATE), messages);
    await vi.waitFor(async () => expect((await cardOf(d)).metadata.failure).toEqual({ reason: CERTIFICATE }), { timeout: 5000 });
    expect(await cardOf(d)).toMatchObject({ ...card, askMessageId: 'build-end' });
    expect(stored(d).map(linkedSource)).toEqual([null]);
    // T3 tried the run again, and it went well.
    t3.hold(listed('build', TITLE), messages);
    t3.drop();
    await vi.waitFor(async () => expect((await cardOf(d)).metadata).not.toMatchObject({ failure: expect.anything() }), { timeout: 5000 });
    expect((await cardOf(d)).metadata.runFailed).toBeUndefined();
  });

  it('says why on a reader report card when the failure is held under an untied placeholder ask', async () => {
    const messages = [TASK, said('build-end', 'assistant', FAILED('Check the build'), 1)];
    const { history, d } = await here(failed(CERTIFICATE, { latestRunStartedAt: null }), messages);
    await vi.waitFor(async () => expect((await cardOf(d))?.metadata.failure).toEqual({ reason: CERTIFICATE }), { timeout: 5000 });
    expect(await cardOf(d)).toMatchObject({ kind: 'failed_run', askMessageId: 'build-end', summary: 'Check the build' });
    expect(stored(d).map(linkedSource)).toEqual([null]);
    // Also when a separate open closing ask for the same message has runFailed without a failure reason.
    d.store.db.prepare(
      `INSERT OR REPLACE INTO environment_asks (id, environment_id, native_thread_id, ask_id, kind, status, ask_at, created_at, updated_at, content_json)
       VALUES (?, ?, 'build', 'build-end', 'closing', 'open', ?, ?, ?, ?)`
    ).run('local/build/build-end', history.config.t3EnvironmentId, at(1), at(1), at(1), JSON.stringify({ runFailed: true }));
    expect((await cardOf(d))?.metadata).toMatchObject({ runFailed: true, failure: { reason: CERTIFICATE } });
  });

  it('has the time and an alert of each later run that fails in the same words, as long as it is open', async () => {
    const { history, d, read } = await here(failed(DISK), [TASK, reports(1, 1)]);
    const { id } = await cardOf(d);
    const now = async () => { await read(); const card = await cardOf(d); return [card.id, card.status, card.askMessageId, card.askCreatedAt, d.alerts.length]; };
    expect(await now()).toEqual([id, 'open', 'build-end-1', at(1), 1]);
    const messages = [TASK, reports(1, 1), goOn(3), reports(2, 4)];
    history.hold(failed(DISK, { updatedAt: at(4) }), messages);
    expect(await now()).toEqual([id, 'open', 'build-end-2', at(4), 2]);
    // The same run says it once more.
    history.hold(failed(DISK, { updatedAt: at(5) }), [...messages, reports(3, 5, 'run:build:2')]);
    expect(await now()).toEqual([id, 'open', 'build-end-3', at(4), 2]);
    // T3 takes the thread back to its first failure.
    history.hold(failed(DISK, { updatedAt: at(5) }), [TASK, reports(1, 1)]);
    expect(await now()).toEqual([id, 'open', 'build-end-1', at(4), 2]);
    messages.push(goOn(6), reports(4, 7));
    history.hold(failed(DISK, { updatedAt: at(7) }), messages);
    expect(await now()).toEqual([id, 'open', 'build-end-4', at(7), 3]);
    // The person puts it off while Dusk reads of the next failure.
    const file = d.store.upsertCard.bind(d.store);
    vi.spyOn(d.store, 'upsertCard').mockImplementationOnce((card) => {
      d.store.updateCardStatus(id, 'snoozed', { snoozedUntil: new Date(Date.now() + 86_400_000).toISOString() });
      return file(card);
    });
    messages.push(goOn(8), reports(5, 9));
    history.hold(failed(DISK, { updatedAt: at(9) }), messages);
    expect(await now()).toEqual([id, 'snoozed', 'build-end-5', at(7), 3]);
    // Done was for all that had failed by then.
    await d.call('POST', `/cards/${id}/status`, { status: 'done' });
    messages.push(goOn(10), reports(6, 11));
    history.hold(failed(DISK, { updatedAt: at(11) }), messages);
    expect(await now()).toEqual([id, 'done', 'build-end-5', at(7), 3]);
  });

  it('has no alert after an update for a later failure that it tells of already or a same-run repeat, and still alerts for a newer run', async () => {
    const { history, d, read } = await here(failed(DISK), [TASK, reports(1, 1)]);
    // The version before gave the later one the time of the first, with no runId stored.
    d.store.db.exec("UPDATE cards SET ask_message_id = 'build-end-2', metadata_json = json_remove(metadata_json, '$.runId')");
    history.hold(failed(DISK, { updatedAt: at(4) }), [TASK, reports(1, 1), goOn(3), reports(2, 4)]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-end-2', askCreatedAt: at(1), metadata: { runId: 'run:build:2' } });
    expect(d.alerts).toHaveLength(1);
    // An older card without runId does not alert again when the same run repeats its report in a newer message.
    d.store.db.exec("UPDATE cards SET metadata_json = json_remove(metadata_json, '$.runId')");
    history.hold(failed(DISK, { updatedAt: at(5) }), [TASK, reports(1, 1), goOn(3), reports(2, 4), reports(3, 5, 'run:build:2')]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-end-3', askCreatedAt: at(1), metadata: { runId: 'run:build:2' } });
    expect(d.alerts).toHaveLength(1);
    // An older card without runId still alerts when a different, later run fails in the same words.
    d.store.db.exec("UPDATE cards SET metadata_json = json_remove(metadata_json, '$.runId')");
    history.hold(failed(DISK, { updatedAt: at(7) }), [TASK, reports(1, 1), goOn(3), reports(2, 4), reports(3, 5, 'run:build:2'), goOn(6), reports(4, 7, 'run:build:3')]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-end-4', askCreatedAt: at(7), metadata: { runId: 'run:build:3' } });
    expect(d.alerts).toHaveLength(2);
    // Prefer the link's runId over any stale top-level runId when checking whether a later message is from the same run.
    d.store.db.exec("UPDATE cards SET metadata_json = json_set(metadata_json, '$.runId', 'run:build:1', '$.environment', json('{\"environmentId\":\"local\",\"environmentName\":\"Local\",\"environmentKind\":\"desktop\",\"threadId\":\"build\",\"askId\":\"build-end-4\",\"request\":false,\"runId\":\"run:build:3\"}'))");
    history.hold(failed(DISK, { updatedAt: at(8) }), [TASK, reports(1, 1), goOn(3), reports(2, 4), reports(3, 5, 'run:build:2'), goOn(6), reports(4, 7, 'run:build:3'), reports(5, 8, 'run:build:3')]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-end-5', askCreatedAt: at(7), metadata: { runId: 'run:build:3' } });
    expect(d.alerts).toHaveLength(2);
    // Keep reopenedAt when a later run fails on an open card that the person had reopened.
    d.store.db.exec("UPDATE cards SET reopened_at = '2026-12-24T10:02:00.000Z'");
    history.hold(failed(DISK, { updatedAt: at(10) }), [TASK, reports(1, 1), goOn(3), reports(2, 4), reports(3, 5, 'run:build:2'), goOn(6), reports(4, 7, 'run:build:3'), reports(5, 8, 'run:build:3'), goOn(9), reports(6, 10, 'run:build:4')]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-end-6', askCreatedAt: at(10), reopenedAt: '2026-12-24T10:02:00.000Z', metadata: { runId: 'run:build:4' } });
    expect(d.alerts).toHaveLength(3);
    // Do not alert a second time when the link already sent an alert for this failed run under t3-run:...
    const current = await cardOf(d);
    d.store.markPushSent(`t3-run:${history.config.t3EnvironmentId}:build:run:build:5`, current.id);
    history.hold(failed(DISK, { updatedAt: at(12) }), [TASK, reports(1, 1), goOn(3), reports(2, 4), reports(3, 5, 'run:build:2'), goOn(6), reports(4, 7, 'run:build:3'), reports(5, 8, 'run:build:3'), goOn(9), reports(6, 10, 'run:build:4'), goOn(11), reports(7, 12, 'run:build:5')]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-end-7', askCreatedAt: at(12), metadata: { runId: 'run:build:5' } });
    expect(d.alerts).toHaveLength(3);
    // Do not alert on a pre-upgrade card without runId when its message fell out of a truncated scan window.
    d.store.db.exec("UPDATE cards SET metadata_json = json_remove(metadata_json, '$.runId')");
    const latest = await cardOf(d);
    const truncated = d.store.upsertCard({
      ...latest,
      askMessageId: 'build-end-8',
      askCreatedAt: at(13),
      metadata: { ...latest.metadata, runId: 'run:build:5' },
      runMessages: { same: ['build-end-8'], truncated: true, window: ['build-end-8'] },
    });
    expect(truncated.isNew).toBe(false);
    expect(truncated.card).toMatchObject({ askMessageId: 'build-end-8', askCreatedAt: at(12), metadata: { runId: 'run:build:5' } });
  });

  it.each([
    ['the link', false],
    ['the history reader', true],
  ])('stays as the person opened it against a rule, when %s finds that a later run failed in the same words', async (_who, hasReader) => {
    const first = [failed(DISK), [TASK, reports(1, 1)]] as const;
    const second = [failed(DISK, { latestRunId: 'run:build:2', latestRunStartedAt: at(3), latestRunCompletedAt: at(4), updatedAt: at(4), latestVisibleMessage: reports(2, 4) }), [TASK, reports(1, 1), goOn(3), reports(2, 4)]] as const;
    const t3 = await anotherMachine();
    t3.hold(first[0], [...first[1]]);
    const { d, next } = hasReader
      ? await here(first[0], [...first[1]]).then(({ d, history, read }) => ({ d, next: () => { history.hold(second[0], [...second[1]]); return read(); } }))
      : { d: await dusk(t3), next: async () => { t3.hold(second[0], [...second[1]]); t3.drop(); } };
    await opens(d, 'Free some space on the disk');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    const { id } = await cardOf(d);
    await d.call('POST', '/rules', { ruleType: 'suppress', matchField: 'keyword', matchValue: 'space' });
    expect((await cardOf(d)).status).toBe('hidden');
    await d.call('POST', `/cards/${encodeURIComponent(id)}/status`, { status: 'open' });
    await next();
    await vi.waitFor(async () => expect((await cardOf(d)).askMessageId).toBe('build-end-2'), { timeout: 5000 });
    expect(await cardOf(d)).toMatchObject({ id, status: 'open', askCreatedAt: at(1) });
    expect(d.alerts).toHaveLength(1);
  });

  it('waits since its first time, with one alert, when it is a question that the agent asks again', async () => {
    const asks = (number: number, minute: number): Said =>
      ({ ...said(`build-ask-${number}`, 'assistant', NEEDS('Choose the header'), minute), runId: `run:build:${number}` });
    const { history, d, read } = await here(listed('build', TITLE), [TASK, asks(1, 1)]);
    history.hold(listed('build', TITLE, { updatedAt: at(3) }), [TASK, asks(1, 1), goOn(2), asks(2, 3)]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-ask-2', askCreatedAt: at(1) });
    expect(d.alerts).toHaveLength(1);
    // Even if the existing open card carried a runId from an earlier failure, a later question without one does not alert anew.
    d.store.db.exec("UPDATE cards SET metadata_json = json_set(metadata_json, '$.runId', 'run:build:1')");
    history.hold(listed('build', TITLE, { updatedAt: at(5) }), [TASK, asks(1, 1), goOn(2), asks(2, 3), goOn(4), asks(3, 5)]);
    await read();
    expect(await cardOf(d)).toMatchObject({ status: 'open', askMessageId: 'build-ask-3', askCreatedAt: at(1) });
    expect(d.alerts).toHaveLength(1);
  });

  it.each([
    ['failed', 'FAILED\nNeeds operator: none\nDefault: none', 'The run stopped'],
    ['ended with a question', 'NEEDS YOU', 'Reply requested'],
  ])('is one card, with what the person did, when a run %s without words and its thread gets another name', async (_how, text, words) => {
    const history = ownHistory();
    const messages = [TASK, said('build-end', 'assistant', text, 1)];
    history.hold(listed('build', TITLE), messages);
    const d = await dusk(null, database(), history.config);
    const now = async (title: string) => { await d.sync.syncNow(true); return stored(d).map((card) => [card.id, card.title, card.status]); };
    const [[id]] = await now(TITLE);
    expect(await now(TITLE)).toEqual([[id, `${TITLE}: ${words}`, 'open']]);
    // An earlier version took the name of the thread, which could also set another card kind.
    d.store.db.exec(`UPDATE cards SET fingerprint = 'of-an-earlier-version', kind = 'pr_review', summary = '${TITLE} needs your input'`);
    history.hold(listed('build', 'Publish the app'), messages);
    expect(await now('Publish the app')).toEqual([[id, `Publish the app: ${words}`, 'open']]);
    await d.call('POST', `/cards/${id}/status`, { status: 'done' });
    history.hold(listed('build', 'Publish it'), messages);
    expect(await now('Publish it')).toMatchObject([[id, expect.any(String), 'done']]);
  });

  it('does not adopt a done card of another kind on the same message when migrating an itemless ask', async () => {
    const history = ownHistory();
    const messages = [TASK, said('build-end', 'assistant', 'FAILED\nNeeds operator: none\nDefault: none', 1)];
    history.hold(listed('build', TITLE), messages);
    const d = await dusk(null, database(), history.config);
    d.store.upsertCard({
      fingerprint: 'other-kind-same-message', kind: 'outbound_draft', workspace: 'ws-alpha',
      priority: 'normal', basePriority: 'normal', score: 1, status: 'done',
      title: 'Draft message', summary: 'Draft message', body: 'Draft message',
      recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: true,
      items: [], threadId: 'build', threadTitle: TITLE, threadLink: null, sourceRef: null,
      sender: null, channel: null, buriedTurns: 0, askMessageId: 'build-end', askCreatedAt: at(1),
      snoozedUntil: null, resolvedAt: at(2), resolutionNote: 'manual_done', appliedRuleIds: [], metadata: {},
    });
    await d.sync.syncNow(true);
    const cards = stored(d);
    expect(cards.find((c) => c.kind === 'outbound_draft')?.status).toBe('done');
    expect(cards.find((c) => c.kind === 'failed_run')).toMatchObject({ status: 'open', summary: 'The run stopped' });
  });
});
