import { afterEach, describe, expect, it, vi } from 'vitest';
import * as reader from '../adapters/t3-history.js';
import { T3_CHANGE_MARK_TAG } from '../collectors/t3.js';
import { Store } from '../db.js';
import type { T3HostAdapter } from '../t3-host/adapter.js';
import { EnvironmentAggregator } from '../t3-host/aggregator.js';
import { EnvironmentAskStore } from '../t3-host/asks.js';
import { streamEvent, type ForCards } from '../t3-host/types.js';
import type { RuntimeConfig } from '../types.js';
import { at, cleanUp, DONE, FAILED, later, listed, NEEDS, said, type Listed, type Machine } from './fixtures/linked-machine.js';
import { atWork, here } from './fixtures/this-computer.js';

afterEach(cleanUp);

describe('What T3 says of a thread at work', () => {
  const RUN = 'run:pages:1';
  const pages = listed('pages', 'pages', { status: 'running', activeRunId: RUN, latestRunCompletedAt: null });
  const row = (extra: object = {}) => ({ type: 'thread.updated', thread: {
    ...pages, updatedAt: at(9), itemCount: 9, pullRequests: [pull(7, 'open'), pull(6, 'merged')], ...extra } });
  const run = (status: string) => ({ type: 'run.updated', threadId: 'pages', run: { id: RUN, status, startedAt: at(0) } });
  const writes = (text: string, extra: object = {}) =>
    ({ type: 'message.updated', threadId: 'pages', message: { ...said('pages-2', 'assistant', text, 2), runId: RUN, ...extra } });
  const step = { type: 'conversation.updated', threadId: 'pages' };
  const request = (status: string) =>
    ({ type: 'runtime-request.updated', threadId: 'pages', request: { id: 'request-1', kind: 'approval', status, createdAt: at(2) } });

  const read = (...messages: object[]) =>
    ({ type: 'projection', threadId: 'pages', projection: { runtimeRequests: [], runs: [run('running').run], messages } });
  const pull = (number: number, state: string, extra: object = {}) => ({ repository: 'northwind/shop', number, snapshot: { state, ...extra } });

  /** Whether each of these words may open or close a card, once T3 has sent its list and the thread's first messages. */
  function told(words: object[], cardOpen = false): ForCards[] {
    const store = new Store(':memory:');
    if (cardOpen) {
      store.upsertCard({ fingerprint: 'ask', kind: 'decision', workspace: 'work', priority: 'high', basePriority: 'high', score: 50,
        status: 'open', title: 'Sign in', summary: 'Sign in', body: 'Sign in', recommendedDefault: null, defaultDeadlinePkt: null,
        reversibleDefault: false, items: [], threadId: 'pages', threadTitle: 'pages', threadLink: null, sourceRef: null, sender: null,
        channel: null, buriedTurns: 0, askCreatedAt: at(0), snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {} });
    }
    const aggregate = new EnvironmentAggregator(
      { t3EnvironmentId: 'studio', workspaces: [] } as unknown as RuntimeConfig, new EnvironmentAskStore(store.db), store);
    aggregate.attach({ host: { id: 'studio', name: 'Studio', kind: 'desktop', activeRoute: 'local', linkOut: null, enabled: true, addedAt: at(0) },
      status: 'online' } as unknown as T3HostAdapter);
    const update = (word: object) => aggregate.update('studio', streamEvent.parse(word));
    update({ type: 'snapshot', threads: [{ ...pages, pullRequests: [pull(7, 'open'), pull(6, 'merged'), { odd: true }] }] });
    update(read({ ...said('pages-start', 'user', 'Please begin.', 0), runId: RUN }, { ...said('pages-1', 'assistant', 'I read the pages.', 1), runId: RUN }));
    return words.map(update);
  }

  it.each<[string, object[]]>([
    ['its agent writes', [writes('I found', { streaming: true }), writes('I found three mistakes.'), step]],
    ['its agent begins to ask', [writes('NEEDS YOU\nNeeds operator: Sign', { streaming: true })]],
    ['its run goes on and ends well', [run('waiting'), run('running'), run('completed'), row({ status: 'completed', activeRunId: null })]],
    ['its list row counts another step', [row(), row({ latestRunCompletedAt: null })]],
    ['its runs and messages come once more', [
      read(said('pages-start', 'user', 'Please begin.', 0), said('pages-1', 'assistant', 'I read the pages.', 1))]],
    ['a check of its pull request is over', [row({ pullRequests: [pull(6, 'merged'), pull(7, 'open', { checks: 'passed' })] })]],
    ['a plan has other models', [{ type: 'catalog', providers: [] }]],
    ['T3 drops a thread that was never here', [{ type: 'thread.removed', threadId: 'a-helper' }]],
  ])('is nothing for the cards when %s', (_what, words) => {
    expect(told(words)).toEqual(words.map(() => null));
  });

  it.each<[string, object[]]>([
    ['its agent needs somebody', [writes(NEEDS('Sign in')), step, run('completed')]],
    ['its agent is done', [writes(DONE)]],
    ['its agent failed', [writes(FAILED('Look at it'))]],
    ['its agent drafts a message, which goes on a card once it is sent', [
      writes('**Draft for Dana Reyes, Slack**\n\nThe pages are ready.'), step, run('completed')]],
    ['its agent answers one ask of several', [writes('[Re: 2] I take the blue one.')]],
    ['a person writes', [{ ...writes(''), message: { ...said('pages-3', 'user', 'Stop here.', 3), runId: null } }]],
    ['another agent writes', [{ ...writes(''), message: { ...said('pages-3', 'user', 'The build is ready.', 3), createdBy: 'agent' } }]],
    ['a person wrote, as the list says', [row({ latestUserAuthoredMessageAt: at(3) })]],
    ['its agent asks for a permission, and got it', [request('pending'), request('resolved')]],
    ['it waits for a permission, as the thread itself says', [{ type: 'projection', threadId: 'pages', projection: {
      runtimeRequests: [request('pending').request], runs: [run('running').run], messages: [] } }]],
    ['its run fails, and is over', [run('failed')]],
    ['a person stops its run', [run('interrupted')]],
    ['a person takes its run back', [run('rolled_back')]],
    ['a person takes a run before that back', [{ ...run(''), run: { id: 'run:pages:0', status: 'rolled_back', startedAt: at(-1) } }]],
    ['it failed, as the list says', [row({ status: 'failed', activeRunId: null })]],
    ['it has another name', [row({ title: 'The pages' })]],
    ['its pull request is merged', [row({ pullRequests: [pull(7, 'merged'), pull(6, 'merged')] })]],
    ['it is put to sleep, and wakes', [row({ snoozedUntil: at(90) }), row()]],
    ['it is closed', [{ type: 'thread.removed', threadId: 'pages' }]],
    ['another thread is here', [{ type: 'thread.updated', thread: listed('form', 'form') }]],
    ['the whole list comes', [{ type: 'snapshot', threads: [pages] }]],
    ['its agent waits for a sign-in', [{ ...step, forCards: 'certain' }]],
    ['its agent asks with the form of T3', [
      { type: 'question.updated', threadId: 'pages', item: { id: 'item-1', requestId: 'request-1', questions: null, status: 'waiting', answers: null } }]],
  ])('may be about a card when %s', (_what, words) => {
    expect(told(words)).toEqual(words.map(() => 'certain'));
  });

  it.each<[string, object]>([
    ['nobody can read what T3 says of it', { ...step, forCards: 'perhaps' }],
    ['nobody can read of which thread T3 speaks', { type: 'conversation.updated' }],
    ['T3 speaks of a thread that is not known here', { type: 'conversation.updated', threadId: 'form' }],
  ])('leaves it to the history reader whether it is about a card when %s', (_what, word) => {
    expect(told([word])).toEqual(['perhaps']);
  });

  // The agent can take back in plain words what it asked, and then goes on or ends.
  it.each<[string, object[]]>([
    ['its agent says anything', [writes('Please ignore my last question.'), step]],
    ['the list brings what its agent said', [row({ latestVisibleMessage: said('pages-2', 'assistant', 'Please ignore my last question.', 2) })]],
    ['T3 looked up what its agent said', [read(said('pages-2', 'assistant', 'Please ignore my last question.', 2))]],
    ['its run ends well, and another begins', [run('completed'), { ...run(''), run: { id: 'run:pages:2', status: 'running', startedAt: at(3) } }]],
  ])('may be about an open card, and only about one, when %s', (_what, words) => {
    expect(told(words, true)).toEqual(words.map(() => 'certain'));
    expect(told(words)).toEqual(words.map(() => null));
  });

  it('is nothing for an open card while its agent still writes or uses a tool', () => {
    expect(told([writes('Please ign', { streaming: true }), row(), run('running')], true)).toEqual([null, null, null]);
  });
});

describe('The history reader', () => {
  /** T3's log of its events, where it numbers every change of a thread and names the row. */
  const LOG = `CREATE TABLE effect_sql_migrations (migration_id INTEGER PRIMARY KEY);
    CREATE TABLE orchestration_v2_projection_metadata (projection_name TEXT PRIMARY KEY, last_sequence INTEGER);
    CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, aggregate_kind TEXT, stream_id TEXT, event_type TEXT,
      payload_json TEXT, application_event_version INTEGER);
    CREATE INDEX idx_orchestration_events_agent_stream_sequence ON orchestration_events(stream_id, sequence);
    INSERT INTO orchestration_events (aggregate_kind, stream_id, event_type, payload_json, application_event_version)
      SELECT 'thread', thread_id, 'message.updated', json_object('id', message_id), 2 FROM orchestration_v2_projection_messages;
    CREATE TRIGGER numbered AFTER INSERT ON orchestration_v2_projection_messages BEGIN
      INSERT INTO orchestration_events (aggregate_kind, stream_id, event_type, payload_json, application_event_version)
        VALUES ('thread', new.thread_id, 'message.updated', json_object('id', new.message_id), 2); END;`;

  /** Two agents at work, and Dusk that has just looked at T3's history. */
  async function justLooked() {
    const all = await here();
    const { d, history } = all;
    history.change(LOG);
    /** How often the reader starts for this. */
    const startsOf = async (work: () => unknown) => {
      const before = history.starts();
      await work();
      return history.starts() - before;
    };
    /** The time for a look has come. Returns how often the reader started for it. */
    const look = () => startsOf(() => d.sync.syncT3Fast());
    const asks = (id: string) => vi.waitFor(async () => expect((await d.board())[id]?.status).toBe('open'), { timeout: 3000 });
    const lookedAt = performance.now();
    await d.sync.syncT3Fast({ force: true });
    // As with a page open. The clock itself starts nothing in these tests.
    d.sync.lookEveryMs = 2_500;
    return { ...all, look, startsOf, asks, lookedAt };
  }
  /** So much time goes by for Dusk. */
  function passes(ms: number) {
    const [clock, date] = [performance.now.bind(performance), Date.now.bind(Date)];
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + ms);
    vi.spyOn(Date, 'now').mockImplementation(() => date() + ms);
  }

  it('waits while T3 says that its agents only work, and looks by itself after ten seconds for what it left out', async () => {
    const { t3, history, look, writes } = await justLooked();
    passes(5_000);
    writes('pages', 'I found three mistakes.');
    // A thread that an agent opened for itself.
    t3.send(t3.updated(listed('helper', 'helper', { createdBy: 'agent', status: 'running', activeRunId: 'run:helper:1' })));
    await later();
    expect(await look()).toBe(0);
    passes(4_000);
    const before = history.starts();
    expect(await look()).toBe(0);
    await vi.waitFor(() => expect(history.starts()).toBeGreaterThan(before), { timeout: 2000 });
    await later();
    expect(await look()).toBe(0);
  });

  it('does not look by itself once no page is open', async () => {
    const { history, d, look, writes } = await justLooked();
    passes(9_000);
    writes('pages', 'I found three mistakes.');
    await later();
    expect(await look()).toBe(0);
    const before = history.starts();
    d.sync.lookEveryMs = null;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(history.starts()).toBe(before);
  });

  it('looks at once when T3 says that an agent asks for something, and once for all that comes with it', async () => {
    const { t3, d, writes, asks, startsOf } = await justLooked();
    passes(5_000);
    d.sync.lookEveryMs = 500;
    const looks = vi.spyOn(d.sync, 'syncT3Fast');
    const { environmentChanged } = d.sync;
    const told: number[] = [];
    vi.spyOn(d.sync, 'environmentChanged').mockImplementation((certain) => {
      told.push(performance.now());
      environmentChanged.call(d.sync, certain);
    });
    expect(await startsOf(async () => {
      writes('pages', NEEDS('Sign in'));
      t3.live('pages', 'turn-item.updated', { type: 'assistant_message', status: 'completed' });
      t3.live('pages', 'run.updated', { id: 'run:pages:1', status: 'completed', startedAt: at(0), completedAt: at(3) });
      await vi.waitFor(() => expect(looks).toHaveBeenCalled(), { timeout: 2000 });
      await looks.mock.results[0].value;
      await asks('pages');
      await new Promise((resolve) => setTimeout(resolve, 600));
    })).toBe(3);
    expect(looks).toHaveBeenCalledOnce();
    // On a real T3 the end of the run comes up to 30 ms after the message.
    expect(d.sync['t3LookedAt'] - told[0]).toBeGreaterThan(125);
  });

  it('looks no more often for that than it would without the link', async () => {
    const { history, d, writes, lookedAt } = await justLooked();
    d.sync.lookEveryMs = 1_000;
    const looks = vi.spyOn(d.sync, 'syncT3Fast');
    const before = history.starts();
    writes('pages', NEEDS('Sign in'));
    await vi.waitFor(() => expect(history.starts()).toBeGreaterThan(before), { timeout: 3000, interval: 10 });
    expect(performance.now() - lookedAt).toBeGreaterThan(990);
    await looks.mock.results[0].value;
  });

  it('looks once for a word of T3, also when its own pace brings that look before', async () => {
    const { t3, history, d, look, writes } = await justLooked();
    t3.ends('form');
    d.sync.lookEveryMs = 600;
    writes('pages', NEEDS('Sign in'));
    await later();
    const looks = vi.spyOn(d.sync, 'syncT3Fast');
    expect(await look()).toBeGreaterThan(0);
    history.stores();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(looks).toHaveBeenCalledOnce();
  });

  it('reads everything at a sync when T3 said something that the mark of what changed may not show', async () => {
    const { t3, history, d, startsOf } = await justLooked();
    const sync = () => {
      history.stores();
      return startsOf(() => d.sync.syncNow(true, { cached: true }));
    };
    expect(await sync()).toBe(1);
    t3.live('pages', 'thread.flagged', {});
    await later();
    expect(await sync()).toBe(1);
    t3.live('pages', 'message.updated', said('pages-9', 'assistant', DONE, 9));
    await later();
    expect(await sync()).toBeGreaterThan(1);
    expect(await sync()).toBe(1);
  });

  it('reads nothing at a sync when T3 said something and wrote nothing', async () => {
    const { t3, d, startsOf } = await justLooked();
    passes(5_000);
    const sync = () => startsOf(() => d.sync.syncNow(true, { cached: true }));
    // By now T3 has written nothing for a while, so what is read here holds until it writes again.
    await sync();
    t3.live('pages', 'message.updated', said('pages-9', 'assistant', DONE, 9));
    await later();
    expect(await sync()).toBe(0);
  });

  it.each<[string, 'reads everything' | 'asks only what changed', (t3: Machine) => unknown]>([
    ['says that an agent waits for a sign-in', 'reads everything',
      (t3) => t3.live('pages', 'turn-item.updated', { type: 'secret_request', status: 'waiting' })],
    ['waits for a person itself in a thread that an agent opened', 'reads everything', (t3) => t3.send(t3.updated(listed('helper', 'helper', {
      createdBy: 'agent', status: 'waiting', pendingRuntimeRequest: { id: 'request-1', kind: 'user_input', createdAt: at(2) } })))],
    ['says what an agent asks with its form', 'reads everything', (t3) => t3.live('pages', 'turn-item.updated',
      { id: 'item-1', type: 'user_input_request', requestId: 'request-1', status: 'waiting', questions: [{ id: 'colour', question: 'Which colour?' }] })],
    ['lists a new thread in a way that cannot be read here', 'asks only what changed',
      (t3) => t3.send(t3.updated({ id: 'new', title: 7 } as unknown as Listed))],
    ['lists one it knows in such a way', 'asks only what changed',
      (t3) => t3.send(t3.updated({ ...t3.rows.get('pages')!, title: 7 } as unknown as Listed))],
    ['sends a message that cannot be read here', 'asks only what changed', (t3) => t3.live('pages', 'message.updated', { id: 'pages-9', text: 7 })],
    ['sends a step that cannot be read here', 'asks only what changed', (t3) => t3.live('pages', 'turn-item.updated', { type: 7 })],
    ['says something of a thread that has no meaning here', 'asks only what changed', (t3) => t3.live('pages', 'thread.flagged', {})],
    ['says it in a way that cannot be read here at all', 'asks only what changed', (t3) => t3.live('pages', 7 as unknown as string, {})],
  ])('looks at once when T3 %s, and %s', async (_what, does, says) => {
    const { t3, history, d } = await justLooked();
    passes(5_000);
    const looks = vi.spyOn(d.sync, 'syncT3Fast');
    history.stores();
    says(t3);
    await vi.waitFor(() => expect(looks).toHaveBeenCalled(), { timeout: 2000 });
    expect(await looks.mock.results[0].value).toMatchObject({ dbChanged: true, ran: does === 'reads everything' });
  });

  it('closes a card that asks to merge a pull request as soon as T3 says that it is merged', async () => {
    const { t3, history, d, writes, asks } = await justLooked();
    passes(5_000);
    d.sync.lookEveryMs = 250;
    const lists = (state: string) => {
      const row = { ...t3.rows.get('pages')!, pullRequests: [{ repository: 'northwind/shop', number: 7, snapshot: { state } }] };
      t3.hold(row);
      history.hold(row, t3.messages.get('pages')!);
      t3.send(t3.updated(row));
    };
    lists('open');
    writes('pages', NEEDS('Merge northwind/shop#7'));
    await asks('pages');
    lists('merged');
    await vi.waitFor(async () => expect((await d.board()).pages.status).toBe('done'), { timeout: 2000 });
  });

  it('looks at once when an agent with an open card says anything, for it may take back what it asked', async () => {
    const { d, writes, asks } = await justLooked();
    passes(5_000);
    d.sync.lookEveryMs = 250;
    writes('pages', NEEDS('Sign in'));
    await asks('pages');
    await later();
    const looks = vi.spyOn(d.sync, 'syncT3Fast');
    const waits = () => new Promise((resolve) => setTimeout(resolve, 400));
    writes('form', 'Please ignore my last question.');
    await waits();
    expect(looks).not.toHaveBeenCalled();
    writes('pages', 'Please ignore my last question.');
    await waits();
    expect(looks).toHaveBeenCalledOnce();
    await looks.mock.results[0].value;
  });

  it('finds an ask of a run that was over before T3 listed it, while T3 still looks up what its agent said', async () => {
    const { t3, history, d, look, asks } = await justLooked();
    passes(5_000);
    const looks = vi.spyOn(d.sync, 'syncT3Fast');
    const row = listed('quick', 'quick');
    const begin = said('quick-start', 'user', 'Please begin.', 0);
    t3.hold(row, [begin]);
    history.hold(row, [begin]);
    t3.send(t3.updated(row));
    await vi.waitFor(() => expect(looks).toHaveBeenCalled(), { timeout: 2000 });
    expect(await looks.mock.results[0].value).toMatchObject({ ran: true });
    history.hold(row, [begin, said('quick-1', 'assistant', NEEDS('Sign in'), 1)]);
    t3.state.readPieces = 2;
    t3.send(t3.updated({ ...row, latestRunId: 'run:quick:2', latestRunStartedAt: at(1), latestRunCompletedAt: at(2) }));
    await vi.waitFor(() => expect(t3.state.reads.filter((id) => id === 'quick')).toHaveLength(2));
    expect(await look()).toBeGreaterThan(0);
    await asks('quick');
  });

  it('reads at its next look what T3 stored while a sync asked what had changed', async () => {
    const { history, d, leaves, look } = await justLooked();
    await leaves();
    const read = vi.mocked(reader.runReader).getMockImplementation()!;
    vi.mocked(reader.runReader).mockImplementation(async (...asked) => {
      const answer = await read(...asked);
      if (asked[1].at(-1)!.includes(T3_CHANGE_MARK_TAG)) history.stores(5_000);
      return answer;
    });
    await d.sync.syncNow(true, { cached: true });
    expect(await look()).toBeGreaterThan(0);
  });

  it('does not look for each helper of an agent, whose number the link tells', async () => {
    const { t3, d, startsOf } = await justLooked();
    passes(5_000);
    const helpers = async () => (await d.call('GET', '/snapshot')).body.workstreams
      .find((one: { threadId: string }) => one.threadId === 'pages').runningWorkersCount;
    expect(await helpers()).toBe(0);
    expect(await startsOf(async () => {
      t3.send(t3.updated({ ...t3.rows.get('pages')!, runningSubagentCount: 3 }));
      await vi.waitFor(async () => expect(await helpers()).toBe(3));
      await d.sync.syncT3Fast();
      await new Promise((resolve) => setTimeout(resolve, 400));
    })).toBe(0);
  });

  it('goes by the clock while a page is open, and no word of T3 starts it when none is', async () => {
    const { d, page, history, writes } = await here(600_000);
    expect(d.sync.lookEveryMs).toBe(600_000);
    page.abort();
    await vi.waitFor(() => expect(d.sync.lookEveryMs).toBeNull());
    const before = history.starts();
    writes('pages', NEEDS('Sign in'));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(history.starts()).toBe(before);
  });

  it.each([
    ['keeps what it read then for the next sync', false],
    ['reads it again for the next sync when several questions in one start fail, for then nobody knows how old it was', true],
  ])('%s', async (_what, alone) => {
    const { history, d, writes, startsOf } = await justLooked();
    vi.spyOn(console, 'warn').mockReturnValue();
    if (alone) history.breaks('UNION ALL');
    passes(5_000);
    const looks = vi.spyOn(d.sync, 'syncT3Fast');
    writes('pages', DONE);
    await vi.waitFor(() => expect(looks).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(await looks.mock.results[0].value).toMatchObject({ ran: true });
    history.works();
    history.stores();
    expect(await startsOf(() => d.sync.syncNow(true, { cached: true }))).toBe(alone ? 2 : 1);
  });

  it.each<[string, (all: Awaited<ReturnType<typeof justLooked>>) => unknown]>([
    ['the last look failed', async ({ history, writes, look }) => {
      passes(11_000);
      writes('pages', 'I found three mistakes.');
      await later();
      history.breaks();
      expect(await look()).toBeGreaterThan(0);
      history.works();
    }],
    ['the reader was replaced', ({ history }) => history.replaces()],
    ['the link is away', async ({ leaves, history }) => { await leaves(); history.stores(); }],
    ['T3 writes and says nothing', ({ history }) => history.stores(5_000)],
    ['T3 writes and speaks only of its settings', async ({ t3, history }) => {
      history.stores();
      passes(2_000);
      t3.sendSettings({ type: 'providerStatuses', payload: { providers: [] } });
    }],
    ['T3 does not tell what a thread at work does', ({ t3, writes }) => { t3.ends('pages'); writes('form', 'I opened the form.'); }],
    ['T3 has not answered yet what the agent of an ended run said', ({ t3, history }) => {
      history.stores();
      t3.state.readPieces = 2;
      t3.send(t3.updated(listed('form', 'form')));
    }],
    ['an ask that T3 told of is not in its history', ({ t3, history }) => {
      t3.live('pages', 'message.updated', said('pages-9', 'assistant', NEEDS('Sign in'), 9));
      history.stores();
    }],
  ])('keeps its own pace while %s', async (_what, happens) => {
    const all = await justLooked();
    await happens(all);
    await later();
    expect(await all.look()).toBeGreaterThan(0);
  });

  it.each<[string, number, 'looks' | 'looks later' | 'does not look']>([
    ['the next time it is asked to', 2_000, 'looks'],
    ['by itself as soon as that is certain', 1_000, 'looks later'],
    ['but not when T3 speaks again before that', 1_000, 'does not look'],
  ])('looks when T3 has said nothing for two seconds of what it wrote, %s', async (_what, ms, does) => {
    const { history, look, writes, startsOf } = await justLooked();
    writes('pages', 'I found three mistakes.');
    await later();
    history.stores();
    expect(await look()).toBe(0);
    passes(ms);
    expect(await look() > 0).toBe(does === 'looks');
    if (does === 'looks') return;
    expect(await startsOf(async () => {
      if (does === 'does not look') writes('pages', 'I found four mistakes.');
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }) > 0).toBe(does === 'looks later');
  });

  it('has pages ask again for an open thread that the link does not hold, once for each time T3 writes', async () => {
    const { history, look, read, writes, events } = await justLooked();
    history.hold(...atWork('long-closed'));
    await read('long-closed');
    for (const times of [1, 2]) {
      writes('pages', `I read page ${times}.`);
      await later();
      expect(await look()).toBe(0);
      await read('long-closed');
      expect(await look()).toBe(0);
      expect(events.filter(({ threadIds }) => threadIds.includes('long-closed'))).toHaveLength(times);
    }
  });
});
