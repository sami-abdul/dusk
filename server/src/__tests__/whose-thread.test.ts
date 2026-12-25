import { afterEach, describe, expect, it, vi } from 'vitest';
import { findInactiveThreadIds } from '../collectors/t3.js';
import { threadOwner, type ThreadOrigin } from '../config.js';
import type { PushService } from '../services/push.js';
import { questionOf } from '../t3-host/questions.js';
import { RpcClient } from '../t3-host/rpc-client.js';
import type { RuntimeConfig } from '../types.js';
import { createHarness, minsAgo } from './fixtures/inbox-harness.js';
import { anotherMachine, at, cleanUp, cleanup, database, DONE, dusk, FAILED, later, listed, pair, said } from './fixtures/linked-machine.js';
import { row, standInT3, type StandIn } from './stand-in-t3.js';
import { ENTRY, SHELL, WATCH, type AgentStep } from './t3-contract.js';

/*
 * Which threads a person's inbox shows, and what of them. Theirs are the ones they opened, in T3 or with its
 * command, and the ones they wrote in. Of any other it shows only what T3 itself waits for a person in.
 */

afterEach(cleanUp);

const NEEDS = (ask: string) => `NEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;

type Fields = Record<string, unknown>;

/** Threads of this computer's own T3, in its tables, and the cards a sync makes of them. */
function thisComputer() {
  const inbox = createHarness();
  cleanup.push(inbox.cleanup);
  /** The threads whose cards alerted. */
  const alerted = new Set<string | null>();
  vi.spyOn((inbox.syncEngine as unknown as { push: PushService }).push, 'notifyForCard')
    .mockImplementation(async ({ threadId }) => Boolean(alerted.add(threadId)));
  let messages = 0;
  return {
    ...inbox,
    alerted,
    /** A thread with this in T3's record of it. A person opened it unless that says otherwise. */
    open: (id: string, record: Fields = {}) => inbox.seedThread(id, 60, id, { extraPayload: record }),
    /**
     * A message to the agent, from the person unless T3 noted somebody else. It answers nothing that the agent asked. Its
     * name is the thread's for the one it began with.
     */
    write: (thread: string, minutesAgo: number, record: Fields = {}, id = `written-${++messages}`) =>
      inbox.seedMessage(id, thread, 'user', 'How is it going?', minsAgo(minutesAgo), record),
    /** The agent's words. It took until `whole` to write them, or no time at all. */
    say: (thread: string, minutesAgo: number, text: string, whole = minutesAgo) =>
      inbox.seedMessage(`said-${++messages}`, thread, 'assistant', text, minsAgo(minutesAgo), { updatedAt: minsAgo(whole) }),
    /** T3 waits for a person in the thread: for an answer, or for a yes. */
    waits: (thread: string, what: 'answer' | 'approval', status = 'waiting', minutesAgo = 5) => inbox.seedTurnItem(
      `${what}:${thread}`, thread, what === 'answer' ? 'user_input_request' : 'approval_request', status, minsAgo(minutesAgo), what === 'answer'
        ? { requestId: `${what}:${thread}`, questions: [{ id: 'q', header: 'Size', question: 'Which size?', options: [{ label: 'Small' }] }] }
        : { requestId: `${what}:${thread}`, title: 'Delete the old lists', detail: 'rm -r lists' }),
    /** The open cards by thread, each with its first words, and the threads in the list. */
    async shows() {
      await inbox.syncEngine.syncNow(false);
      const { cards, workstreams } = inbox.syncEngine.buildSnapshot();
      return {
        cards: Object.fromEntries(cards.filter((one) => one.status === 'open').map((one) => [one.threadId, one.summary.split('\n')[0]])),
        threads: workstreams.map((one) => one.threadId).sort(),
      };
    },
  };
}

const command = { createdBy: 'agent', creationSource: 'mcp' };
/** What T3 0.1.17 and 0.1.18 were seen to record of a thread, for each way to open one: its name, its own fields and its messages. */
const WAYS: [what: string, owner: 'person' | 'agent' | null, id: string, thread: Fields, messages: Fields[]][] = [
  ['a person opens in T3', 'person', 'a1', { createdBy: 'user' }, [{ createdBy: 'user' }]],
  ['nobody wrote in yet', 'person', 'a2', { createdBy: 'user' }, []],
  ["is opened with T3's command", 'person', 'mcp:b1', command, [{ ...command, id: 'mcp:b1' }]],
  ['an agent opens', 'agent', 'mcp:c1', command, [{ ...command, id: 'mcp:c1', senderThreadId: 'a1' }]],
  ['an agent opens with another tool', 'agent', 'thread:mcp:c2:0', command, [{ ...command, senderThreadId: 'a1' }]],
  ['an agent opens and gives no work yet', 'agent', 'mcp:c3', command, []],
  ['an agent of another machine opens', 'agent', 'mcp:c4', { ...command, linkOrigin: { label: 'Laptop' } },
    [{ ...command, id: 'mcp:c4', linkedSender: { environmentId: 'laptop', threadId: 'a1', title: 'Plan the shop' } }]],
  ['an agent opened and the person wrote in', 'person', 'mcp:c5', command, [{ ...command, id: 'mcp:c5', senderThreadId: 'a1' }, { createdBy: 'user' }]],
  ['an agent opened and T3 made shorter by itself', 'agent', 'mcp:c6', command,
    [{ ...command, id: 'mcp:c6', senderThreadId: 'a1' }, { createdBy: 'user', idleCompaction: 'onReturn' }]],
  ["a person's scheduled task opens", 'agent', 'thread:project:d1:1', { createdBy: 'user' }, [{ createdBy: 'user', scheduledTaskId: 'task-1' }]],
  ["a person's scheduled task opened and they wrote in", 'person', 'thread:project:d1:2', { createdBy: 'user' },
    [{ createdBy: 'user', scheduledTaskId: 'task-1' }, { createdBy: 'user' }]],
  ["an agent's scheduled task opens", 'agent', 'thread:project:d2:1', command, [{ ...command, scheduledTaskId: 'task-2' }]],
  ['an agent forks', null, 'mcp:e1:fork', { ...command, lineage: { parentThreadId: 'a1', relationshipToParent: 'fork' } }, []],
  ['a person forks', null, 'e2', { createdBy: 'user', lineage: { parentThreadId: 'a1', relationshipToParent: 'fork' } }, [{ createdBy: 'user' }]],
  ['a subagent works in', null, 'thread:subagent:e3', { createdBy: 'agent', lineage: { parentThreadId: 'a1', relationshipToParent: 'subagent' } }, []],
  ['a delegated task runs in', null, 'thread:delegated-task:e4', { ...command, lineage: { parentThreadId: 'a1', relationshipToParent: 'subagent' } },
    [{ ...command, senderThreadId: 'a1' }]],
  ['a task delegated from another machine runs in', null, 'mcp:launch:e5', { ...command, delegatedFrom: { environmentId: 'laptop', threadId: 'a1', title: 'Plan the shop' } },
    [{ ...command, linkedSender: { environmentId: 'laptop', threadId: 'a1', title: 'Plan the shop' } }]],
  ['moved here from another machine', 'person', 'thread:import:f1', { ...command, linkOrigin: { label: 'Laptop' }, historyOrigin: 'v1_import' },
    [{ createdBy: 'user' }, { ...command, linkedSender: { environmentId: 'laptop', threadId: 'f2', title: 'Plan the shop' } }]],
  ['is about to move to another machine', 'person', 'f3', { createdBy: 'user', handoff: { state: 'departing' } }, [{ createdBy: 'user' }]],
  ['moved to another machine', null, 'f4', { createdBy: 'user', handoff: { state: 'departed' } }, [{ createdBy: 'user' }]],
];
/** The same as T3 says it over a connection: when the person wrote there last, and whether its command sent the first message. */
const overTheLink = (id: string, thread: Fields, messages: Fields[]): ThreadOrigin => {
  const first = messages.find((one) => one.id === id);
  const wrote = messages.some((one) => one.createdBy === 'user' && !one.scheduledTaskId && !one.idleCompaction);
  return { id, title: 'Count the chairs', ...thread, latestUserAuthoredMessageAt: wrote ? minsAgo(5) : null,
    byCommand: first && !first.senderThreadId && !first.linkedSender && !first.scheduledTaskId };
};

describe('Whose a thread is', () => {
  it.each(WAYS)('is one that %s: %s', async (_what, owner, id, thread, messages) => {
    const inbox = thisComputer();
    inbox.open(id, thread);
    messages.forEach((one, at) => inbox.write(id, 50 - at, one, one.id as string | undefined));
    const { nonUser, agents, settled } = await findInactiveThreadIds(inbox.config, [id], new Map());
    expect([threadOwner(inbox.config, overTheLink(id, thread, messages)), nonUser.has(id) ? null : agents.has(id) ? 'agent' : 'person', settled.size])
      .toEqual([owner, owner, 0]);
  });
});

describe("This computer's own T3", () => {
  /** A thread an agent opened from another one, with that one's first message in it. */
  const byAgent = (inbox: ReturnType<typeof thisComputer>, id: string) => {
    inbox.open(id, command);
    inbox.write(id, 60, { ...command, senderThreadId: 'plan' }, id);
  };

  it("has a card for each question and approval of T3's own, whoever opened the thread, until it is dealt with", async () => {
    const inbox = thisComputer();
    for (const [id, what] of [['mcp:question', 'answer'], ['mcp:approval', 'approval']] as const) {
      byAgent(inbox, id);
      inbox.waits(id, what);
    }
    // The run of a scheduled task, where nobody else would see it.
    inbox.open('thread:project:morning:1');
    inbox.write('thread:project:morning:1', 10, { scheduledTaskId: 'morning' });
    inbox.waits('thread:project:morning:1', 'answer');
    inbox.open('helper', { createdBy: 'agent', lineage: { parentThreadId: 'plan', relationshipToParent: 'subagent' } });
    inbox.waits('helper', 'answer');

    const all = ['mcp:approval', 'mcp:question', 'thread:project:morning:1'];
    const { cards, threads } = await inbox.shows();
    expect([Object.keys(cards).sort(), threads]).toEqual([all, all]);
    // Nothing takes them back at the next look.
    expect(Object.keys((await inbox.shows()).cards).sort()).toEqual(all);
    for (const id of all) inbox.waits(id, id === 'mcp:approval' ? 'approval' : 'answer', 'completed');
    expect(await inbox.shows()).toEqual({ cards: {}, threads: [] });
  });

  it("leaves an agent's report to the thread that opened its own, until the person wrote there", async () => {
    const inbox = thisComputer();
    byAgent(inbox, 'mcp:worker');
    inbox.say('mcp:worker', 50, NEEDS('Say how many'));
    inbox.write('mcp:worker', 45, { ...command, senderThreadId: 'plan' });
    inbox.say('mcp:worker', 40, NEEDS('Say which colour'));
    byAgent(inbox, 'mcp:broken');
    inbox.say('mcp:broken', 50, FAILED('Look at the lamps'));
    const nothing = { cards: {}, threads: [] };
    expect(await inbox.shows()).toEqual(nothing);

    // Nothing from before comes up as new. What the agent asks from then on is for the person.
    inbox.write('mcp:worker', 30);
    expect(await inbox.shows()).toEqual({ cards: {}, threads: ['mcp:worker'] });
    inbox.say('mcp:worker', 20, NEEDS('Say which size'));
    expect(await inbox.shows()).toEqual({ cards: { 'mcp:worker': 'Say which size' }, threads: ['mcp:worker'] });
  });

  it('has a card for an ask that is still the last word where the person wrote before it, and none for what came earlier', async () => {
    const inbox = thisComputer();
    byAgent(inbox, 'mcp:worker');
    inbox.say('mcp:worker', 55, NEEDS('Say how many'));
    inbox.write('mcp:worker', 50);
    inbox.say('mcp:worker', 45, NEEDS('Say which colour'));
    inbox.write('mcp:worker', 40, { ...command, senderThreadId: 'plan' });
    inbox.say('mcp:worker', 35, NEEDS('Say which size'));
    expect(await inbox.shows()).toEqual({ cards: { 'mcp:worker': 'Say which size' }, threads: ['mcp:worker'] });
    expect(inbox.store.listCards('done')).toEqual([]);
  });

  it('has a card for an ask that the agent was still writing when the person first wrote there', async () => {
    const inbox = thisComputer();
    byAgent(inbox, 'mcp:worker');
    inbox.say('mcp:worker', 55, NEEDS('Say how many'), 45);
    inbox.write('mcp:worker', 50);
    expect(await inbox.shows()).toEqual({ cards: { 'mcp:worker': 'Say how many' }, threads: ['mcp:worker'] });
  });

  it('has none for an ask from before the person wrote where T3 does not say who opened the thread', async () => {
    const inbox = thisComputer();
    inbox.open('unsaid', { createdBy: undefined });
    inbox.say('unsaid', 55, NEEDS('Say how many'));
    inbox.write('unsaid', 50);
    expect(await inbox.shows()).toEqual({ cards: {}, threads: ['unsaid'] });
  });

  it("counts an answer from here as the person's own word, which T3 notes as an agent's", async () => {
    const inbox = thisComputer();
    byAgent(inbox, 'mcp:worker');
    inbox.say('mcp:worker', 50, NEEDS('Say how many'));
    inbox.waits('mcp:worker', 'answer', 'completed');
    inbox.write('mcp:worker', 30, command, 'async-answer:answer:mcp:worker');
    expect(await inbox.shows()).toEqual({ cards: {}, threads: [] });
    inbox.store.noteAnsweredThread('mcp:worker', minsAgo(30));
    // Hundreds of answers elsewhere since do not push it out, and after one more here it is among the last again.
    for (const [many, minutesAgo] of [[300, 25], [600, 24]]) {
      for (let n = 0; n < many; n++) inbox.store.noteAnsweredThread(`other-${n}`, minsAgo(minutesAgo));
      expect(await inbox.shows()).toEqual({ cards: {}, threads: ['mcp:worker'] });
      inbox.store.noteAnsweredThread('mcp:worker', minsAgo(23));
    }

    // It counts from their first answer on.
    inbox.say('mcp:worker', 26, NEEDS('Say which size'));
    const asked = { cards: { 'mcp:worker': 'Say which size' }, threads: ['mcp:worker'] };
    expect(await inbox.shows()).toEqual(asked);
    // It alerts, and nothing takes it back at the next look, also when T3's list is not a new one.
    await inbox.syncEngine.syncNow();
    await vi.waitFor(() => expect([...inbox.alerted]).toEqual(['mcp:worker']));
    expect(await inbox.shows()).toEqual(asked);
    const { agents } = await findInactiveThreadIds(inbox.config, ['mcp:worker'], inbox.store.answeredThreads());
    expect([...agents]).toEqual([]);
  });

  it("shows all of a thread that was opened with T3's command", async () => {
    const inbox = thisComputer();
    for (const id of ['mcp:asks', 'mcp:fails', 'mcp:waits', 'mcp:done']) {
      inbox.open(id, command);
      inbox.write(id, 60, command, id);
    }
    inbox.say('mcp:asks', 50, NEEDS('Say how many'));
    inbox.say('mcp:fails', 50, FAILED('Look at the lamps'));
    inbox.waits('mcp:waits', 'answer');
    inbox.say('mcp:done', 50, 'Twelve.\n\nDONE\nNeeds operator: none\nDefault: none');
    const { cards, threads } = await inbox.shows();
    expect([Object.keys(cards).sort(), threads]).toEqual([['mcp:asks', 'mcp:fails', 'mcp:waits'], ['mcp:asks', 'mcp:done', 'mcp:fails', 'mcp:waits']]);
  });

  it("has a card for what T3 asks in an agent's thread after the person settled it from here", async () => {
    const inbox = thisComputer();
    byAgent(inbox, 'mcp:worker');
    inbox.waits('mcp:worker', 'answer');
    expect(Object.keys((await inbox.shows()).cards)).toEqual(['mcp:worker']);
    inbox.syncEngine.settleThread('mcp:worker');
    expect((await inbox.shows()).cards).toEqual({});
    inbox.waits('mcp:worker', 'answer', 'completed');
    inbox.waits('mcp:worker', 'approval', 'waiting', -1);
    expect(Object.keys((await inbox.shows()).cards)).toEqual(['mcp:worker']);
  });

  it('gives up the cards of a thread that moved to another machine', async () => {
    const inbox = thisComputer();
    inbox.open('moves');
    inbox.write('moves', 50);
    inbox.say('moves', 40, NEEDS('Say how many'));
    expect(Object.keys((await inbox.shows()).cards)).toEqual(['moves']);
    inbox.open('moves', { handoff: { state: 'departed', environmentId: 'studio', label: 'Studio' } });
    expect(await inbox.shows()).toEqual({ cards: {}, threads: [] });
  });
});

describe('A linked T3', () => {
  /** An inbox connected to a T3 where a person has one thread, "Plan the shop", that asks for nothing. */
  async function linked() {
    const t3 = await standInT3('studio', cleanup);
    t3.state.shell = { title: 'Plan the shop', latestVisibleMessage: null };
    t3.state.lastMessage = { ...row.latestVisibleMessage, text: DONE };
    const dbPath = database();
    // This T3 begins at the first of January. It was connected before that, and a phone signed up, so each new ask alerts.
    const before = '2025-12-31T00:00:00.000Z';
    pair(dbPath, { local: { id: t3.id, name: 'Studio', origin: t3.origin, session: t3.auth } }, before);
    const { feed, call, answer, store, alerts, asks, environments } = await dusk(null, dbPath);
    store.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(before);
    const shows = async () => {
      const { cards, threads } = await feed();
      return {
        cards: Object.fromEntries(cards.map((one) => [one.threadTitle, one.summary.split('\n')[0]])),
        threads: threads.map((one) => one.title).sort(),
      };
    };
    /** Waits until the inbox shows just this, and looks once more when everything has settled. */
    const shown = async (wanted: Awaited<ReturnType<typeof shows>>) => {
      await vi.waitFor(async () => expect(await shows()).toEqual(wanted), { timeout: 5000 });
      await later();
      expect(await shows()).toEqual(wanted);
    };
    await shown({ cards: {}, threads: ['Plan the shop'] });
    /** Presses the first choice of the question that a thread's card shows, as the page does. */
    const press = async (title: string) => {
      const card = (await feed()).cards.find(({ threadTitle }) => threadTitle === title)!;
      const { requestId, mark } = questionOf(card)!;
      return (await call('POST', `/cards/${encodeURIComponent(card.id)}/answer`, { requestId, mark, answers: { answer: { picks: [0], own: null } } })).status;
    };
    return {
      t3, answer, press, store, shown,
      /** Every ask of T3's, open or with why it closed. */
      closed: asks,
      /** The threads that setup counts. */
      counted: () => environments.threadLists().flatMap(({ threads }) => threads.map(({ title }) => title)).sort(),
      /** The threads whose asks alerted the phone, in order. */
      alerted: () => alerts.map((card) => card.split('/')[1]),
      asked: () => t3.state.calls.filter((tag) => tag === ENTRY).length,
    };
  }
  const asks = (ask: string): AgentStep[] => [{ say: NEEDS(ask) }];
  const SIZE = 'Which size?';
  const question = (then: AgentStep[]): AgentStep[] => [{ ask: { question: SIZE, options: ['Small', 'Large'], then } }];
  /** A row of T3's list for a thread that an agent opened and that did only one turn. */
  const ofAgent = (id: string, more: Fields): Fields => ({ ...row, id, title: 'Count the chairs', createdBy: 'agent', creationSource: 'mcp',
    latestRunId: `run:${id}`, latestVisibleMessage: null, pendingRuntimeRequest: null, ...more });

  it("shows all of the threads its command opened, and of an agent's only what T3 itself waits for", async () => {
    const { t3, shown, asked, counted } = await linked();
    for (const [whose, from] of [['My', undefined], ['Their', row.id]] as const) {
      t3.open(`${whose} chairs`, asks('Say how many'), from);
      t3.open(`${whose} tables`, [{ say: 'I have begun.' }, { fail: 'The tool stopped.' }], from);
      t3.open(`${whose} lamps`, question([]), from);
      t3.open(`${whose} stools`, [{ say: 'Twelve.' }], from);
    }
    const all = {
      cards: { 'My chairs': 'Say how many', 'My tables': 'The run stopped: The tool stopped.', 'My lamps': SIZE, 'Their lamps': SIZE },
      threads: ['My chairs', 'My lamps', 'My stools', 'My tables', 'Plan the shop', 'Their lamps'],
    };
    await shown(all);
    expect(counted()).toEqual(['My chairs', 'My lamps', 'My stools', 'My tables', 'Plan the shop']);
    // T3 is asked once who opened a thread. That never changes, so a new connection asks for none of them again.
    expect(asked()).toBe(8);
    t3.drop();
    await vi.waitFor(() => expect(t3.state.sockets).toBe(2), { timeout: 5000 });
    await shown(all);
    expect(asked()).toBe(8);
  }, 20_000);

  it('keeps to itself what a scheduled task asks and drafts there on its own, also once the person put away the card of an approval', async () => {
    const t3 = await anotherMachine();
    const asked = [
      ['page', 'Should I publish the page now?'],
      ['logo', `**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, here is the logo.\n\n${NEEDS('Choose the logo')}`],
    ].map(([name, text]) => {
      const [id, first, now] = [`thread:project:${name}:1`, `run:${name}:1`, `run:${name}:2`];
      const approval = { id: `approve-${name}`, kind: 'permission', status: 'pending', createdAt: at(2) };
      t3.state.runs.set(id, [{ id: first, status: 'completed', startedAt: at(0), completedAt: at(1) }, { id: now, status: 'waiting', startedAt: at(2) }]);
      t3.hold({ ...listed(id, name, { status: 'waiting', activeRunId: now, latestRunId: now, latestRunStartedAt: at(2), latestUserAuthoredMessageAt: null }),
        pendingRuntimeRequest: approval }, [
        { ...said(`${name}-begins`, 'user', 'Look at it every morning.', 0), scheduledTaskId: 'morning', runId: first },
        { ...said(`${name}-asks`, 'assistant', text, 1), runId: first },
        { ...said(`${name}-goes-on`, 'user', 'The command in the background has ended.', 2), createdBy: 'agent', runId: now },
      ], [approval]);
      return id;
    });
    t3.state.slowToTell = true;
    const { cards, feed, call, store, environments } = await dusk(t3);
    const follows = (times: number) => vi.waitFor(() => expect(t3.state.subscribed).toHaveLength(times), { timeout: 5000 });
    await follows(2);
    expect(await cards()).toEqual(asked.toSorted());
    // Setup counts what waits for the person there, but not the threads, and waits for nothing that T3 has yet to say of them.
    expect(environments.threadLists()).toMatchObject([{ threads: [], waiting: 2, unread: 0 }]);
    t3.state.slowToTell = false;
    t3.drop();
    await follows(4);
    await later();
    for (const { id } of (await feed()).cards) await call('POST', `/cards/${encodeURIComponent(id)}/status`, { status: 'done' });
    await later();
    expect([await cards(), store.listComms()]).toEqual([[], []]);
  }, 20_000);

  it("leaves an agent's report to the thread that opened its own, until the person wrote there", async () => {
    const { t3, shown, store, alerted } = await linked();
    const worker = t3.open('Count the chairs', asks('Say how many'), row.id);
    t3.script(worker, asks('Say which colour'));
    t3.send(worker, 'All of them.', row.id);
    await shown({ cards: {}, threads: ['Plan the shop'] });

    // Nothing from before comes up as new. What the agent asks from then on is for the person.
    const threads = ['Count the chairs', 'Plan the shop'];
    t3.script(worker, [{ say: 'I look again.' }]);
    t3.write(worker, 'The stools too.');
    await shown({ cards: {}, threads });
    expect([alerted(), store.listCards('done')]).toEqual([[], []]);
    t3.script(worker, asks('Say which size'));
    t3.send(worker, 'And their size.', row.id);
    await shown({ cards: { 'Count the chairs': 'Say which size' }, threads });
    expect(alerted()).toEqual([worker]);
  }, 20_000);

  it.each(['in T3', 'from here'])("counts an answer to T3's question as the person's own word, given %s", async (where) => {
    const { t3, shown, press } = await linked();
    const worker = t3.open('Count the chairs', question(asks('Say which colour')), row.id);
    const threads = ['Count the chairs', 'Plan the shop'];
    await shown({ cards: { 'Count the chairs': SIZE }, threads });
    if (where === 'in T3') t3.answer(worker, 'Small');
    else expect(await press('Count the chairs')).toBe(200);
    await shown({ cards: { 'Count the chairs': 'Say which colour' }, threads });
  }, 20_000);

  it('takes a question back when T3 waits no more and nobody answered, and then its thread', async () => {
    const { t3, shown, alerted } = await linked();
    // Before that turn the agent had reported to the one that opened its thread. That is for nobody here, now as then.
    const threadId = t3.open('Count the chairs', asks('Say how many'), row.id);
    t3.script(threadId, question([]));
    const run = `run:${t3.send(threadId, 'All of them.', row.id)}`;
    const threads = ['Count the chairs', 'Plan the shop'];
    await shown({ cards: { 'Count the chairs': SIZE }, threads });
    const request = { id: `question:${run}`, kind: 'user_input', createdAt: row.updatedAt, status: 'cancelled' };
    t3.update(WATCH, { threadId, kind: 'event', event: { type: 'runtime-request.updated', payload: request } });
    await shown({ cards: {}, threads });
    t3.update(SHELL, { kind: 'thread.updated', thread: ofAgent(threadId, { status: 'interrupted', latestRunId: run }) });
    await shown({ cards: {}, threads: ['Plan the shop'] });
    expect(alerted()).toEqual([threadId]);
  }, 20_000);

  it("says how a question in an agent's thread ended when T3's list was first to leave it out", async () => {
    const { t3, shown, closed } = await linked();
    const threadId = t3.open('Count the chairs', question([]), row.id);
    await shown({ cards: { 'Count the chairs': SIZE }, threads: ['Count the chairs', 'Plan the shop'] });
    const request = { id: `question:run:${threadId}`, kind: 'user_input', createdAt: row.updatedAt, status: 'cancelled' };
    t3.update(SHELL, { kind: 'thread.updated', thread: ofAgent(threadId, { status: 'interrupted' }) });
    t3.update(WATCH, { threadId, kind: 'event', event: { type: 'runtime-request.updated', payload: request } });
    await shown({ cards: {}, threads: ['Plan the shop'] });
    expect(closed()).toEqual({ [`${threadId}/${request.id}`]: 't3_request_cancelled' });
  }, 20_000);

  it.each([['its thread', false], ['only its list', true]])("has the card of a sign-in in an agent's thread, and says how it ended when %s says that it is over", async (_, listOnly) => {
    const t3 = await anotherMachine();
    t3.wants(listed('chairs', 'Count the chairs', { createdBy: 'agent', creationSource: 'mcp', latestUserAuthoredMessageAt: null }),
      { label: 'Northwind packages', reason: 'The list of chairs is there.' }, [{ ...said('task', 'user', 'Count them.', 0), createdBy: 'agent', senderThreadId: 'lead' }]);
    const { asks, board, threads } = await dusk(t3);
    await vi.waitFor(async () => expect((await board())['Count the chairs']).toMatchObject({
      status: 'open', summary: 'Sign-in: Northwind packages', metadata: { t3SignIn: { words: { reason: 'The list of chairs is there.' } } } }), { timeout: 5000 });
    t3.wantsNoMore('chairs', 'saved', { listOnly });
    await vi.waitFor(async () => expect([asks(), await threads()]).toEqual([{ 'chairs/turn-item:asked:chairs': 'saved_in_t3' }, []]), { timeout: 5000 });
  }, 20_000);

  it.each([['resolved', 't3_request_completed'], ['cancelled', 't3_request_cancelled']])(
    "has the card of an approval that was %s in an agent's thread once more when T3 waits for it anew", async (status, note) => {
      const { t3, shown, closed } = await linked();
      const threadId = t3.open('Count the chairs', [], row.id);
      const request = { id: 'delete', kind: 'permission', createdAt: row.updatedAt };
      const asked = { cards: { 'Count the chairs': 'Wants more access' }, threads: ['Count the chairs', 'Plan the shop'] };
      const waits = () => t3.update(SHELL, { kind: 'thread.updated', thread: ofAgent(threadId, { status: 'waiting', activeRunId: `run:${threadId}`, pendingRuntimeRequest: request }) });
      waits();
      await shown(asked);
      t3.update(WATCH, { threadId, kind: 'event', event: { type: 'runtime-request.updated', payload: { ...request, status } } });
      t3.update(SHELL, { kind: 'thread.updated', thread: ofAgent(threadId, { status: 'running', activeRunId: `run:${threadId}` }) });
      await shown({ cards: {}, threads: ['Plan the shop'] });
      expect(closed()).toEqual({ [`${threadId}/delete`]: note });
      // The agent needs a yes to its next step, which T3 asks for under the name of the first.
      waits();
      await shown(asked);
    }, 20_000);

  it("closes a question of T3's own with its thread, and says why", async () => {
    const { t3, shown, closed } = await linked();
    const mine = t3.open('My lamps', question([]));
    const theirs = t3.open('Their lamps', question([]), row.id);
    await shown({ cards: { 'My lamps': SIZE, 'Their lamps': SIZE }, threads: ['My lamps', 'Plan the shop', 'Their lamps'] });
    for (const threadId of [mine, theirs]) t3.update(SHELL, { kind: 'thread.removed', threadId });
    await shown({ cards: {}, threads: ['Plan the shop'] });
    expect(closed()).toEqual({ [`${mine}/question:run:${mine}`]: 'archived_or_deleted', [`${theirs}/question:run:${theirs}`]: 't3_request_completed' });
  }, 20_000);

  it("sends an answer to a thread its command opened, and to an agent's that the person wrote in", async () => {
    const { t3, shown, answer } = await linked();
    const mine = t3.open('Count the chairs', asks('Say how many'));
    const theirs = t3.open('Count the tables', [{ say: 'I have begun.' }], row.id);
    t3.script(theirs, asks('Say how many'));
    t3.write(theirs, 'Ask me when you are unsure.');
    const threads = ['Count the chairs', 'Count the tables', 'Plan the shop'];
    await shown({ cards: { 'Count the chairs': 'Say how many', 'Count the tables': 'Say how many' }, threads });
    for (const threadId of [mine, theirs]) expect(await answer(threadId, 'Twelve')).toEqual([200, undefined]);
    expect(t3.state.sent.map(({ threadId, text }) => [threadId, text])).toEqual([[mine, 'Twelve'], [theirs, 'Twelve']]);
    await shown({ cards: {}, threads });
  }, 20_000);

  it('gives up a thread that moved to another machine', async () => {
    const { t3, shown } = await linked();
    const moves = { ...row, id: 'moves', title: 'Count the chairs', latestVisibleMessage: { ...row.latestVisibleMessage, id: 'how-many', text: NEEDS('Say how many') } };
    t3.update(SHELL, { kind: 'thread.updated', thread: moves });
    await shown({ cards: { 'Count the chairs': 'Say how many' }, threads: ['Count the chairs', 'Plan the shop'] });
    t3.update(SHELL, { kind: 'thread.updated', thread: { ...moves, latestVisibleMessage: null, handoff: { state: 'departed', environmentId: 'attic', label: 'Attic' } } });
    await shown({ cards: {}, threads: ['Plan the shop'] });
  }, 20_000);

  it('asks again who opened a thread that T3 is still preparing', async () => {
    const { t3, shown, asked } = await linked();
    t3.state.preparesMs = 300;
    t3.open('Count the chairs', asks('Say how many'));
    await vi.waitFor(() => expect(asked()).toBe(1));
    await shown({ cards: { 'Count the chairs': 'Say how many' }, threads: ['Count the chairs', 'Plan the shop'] });
    expect(asked()).toBe(2);
  }, 20_000);

  /** A connection to this T3 by itself, and the threads it brought. `take` gets each of them first. */
  function connect(t3: StandIn, take: (threadId: string) => void = () => undefined) {
    const seen = new Set<string>();
    const config = { excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [] } as unknown as RuntimeConfig;
    const client = new RpcClient({ environmentId: t3.id, target: { origin: t3.origin, kind: 'local' }, session: t3.auth, heartbeatMs: 100,
      owner: (thread) => threadOwner(config, thread), openers: new Map(), onChange: vi.fn(),
      onEvent: (event) => {
        const threads = event.type === 'snapshot' ? event.threads : event.type === 'thread.updated' ? [event.thread] : [];
        for (const { id } of threads) { take(id); seen.add(id); }
      } });
    cleanup.push(() => client.stop());
    client.start();
    return { seen, asked: () => t3.state.calls.filter((tag) => tag === ENTRY).length };
  }

  it('asks again who opened a thread when T3 could not look, and holds up none of the others', async () => {
    const t3 = await standInT3('studio', cleanup);
    const opened = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((title, i) => t3.open(title, asks('Say how many'), i % 2 ? row.id : undefined));
    t3.state.failSteps = 4;
    const { seen, asked } = connect(t3);
    await vi.waitFor(() => expect([...seen].sort()).toEqual([row.id, opened[0], opened[2], opened[4]].sort()), { timeout: 5000 });
    await later();
    expect(asked()).toBe(4 + opened.length);
  }, 20_000);

  it('leaves a thread alone when T3 refuses three times to say who opened it, until something happens there', async () => {
    const t3 = await standInT3('studio', cleanup);
    const opened = t3.open('Count the chairs', asks('Say how many'));
    t3.state.failSteps = Infinity;
    const { seen, asked } = connect(t3);
    // Its other threads go on all the while. That is no reason to ask again before the next heartbeat.
    for (let i = 0; t3.state.pings < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(asked()).toBeLessThanOrEqual(t3.state.pings + 1);
      if (t3.state.pings) t3.update(SHELL, { kind: 'thread.updated', thread: { ...row, title: `Plan shop ${i}` } });
    }
    expect([[...seen], asked()]).toEqual([[row.id], 3]);
    t3.state.failSteps = 0;
    t3.send(opened, 'All of them.', row.id);
    await vi.waitFor(() => expect([...seen]).toEqual([row.id, opened]), { timeout: 5000 });
    expect(asked()).toBe(4);
  }, 20_000);

  it('goes on asking who opened a thread as long as T3 does not answer', async () => {
    const t3 = await standInT3('studio', cleanup);
    const opened = t3.open('Count the chairs', asks('Say how many'));
    t3.state.afterStep = () => false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    cleanup.push(() => void vi.useRealTimers());
    const { seen, asked } = connect(t3);
    await vi.waitFor(() => {
      vi.advanceTimersByTime(8000);
      expect(asked()).toBeGreaterThan(4);
    }, { timeout: 5000 });
    t3.state.afterStep = null;
    await vi.waitFor(() => expect([...seen]).toEqual([row.id, opened]), { timeout: 5000 });
  }, 20_000);

  it('takes a thread that went on while T3 still said that nobody had written there', async () => {
    const t3 = await standInT3('studio', cleanup);
    const thread = { ...row, id: 'mcp:early', title: 'Count the chairs', createdBy: 'agent', creationSource: 'mcp', latestRunId: 'run-1' };
    t3.add({ ...thread, status: 'preparing' });
    t3.state.afterStep = () => {
      t3.state.afterStep = null;
      t3.update(SHELL, { kind: 'thread.updated', thread: { ...thread, latestVisibleMessage:
        { id: 'mcp:early', role: 'user', text: 'Count the chairs', createdBy: 'agent', creationSource: 'mcp', updatedAt: row.updatedAt } } });
    };
    const { seen, asked } = connect(t3);
    await vi.waitFor(() => expect([...seen]).toEqual([row.id, 'mcp:early']), { timeout: 5000 });
    expect(asked()).toBe(2);
  }, 20_000);

  it('connects again when the inbox cannot take a thread that T3 has just said the opener of', async () => {
    const t3 = await standInT3('studio', cleanup);
    const opened = t3.open('Count the chairs', asks('Say how many'));
    let full = true;
    const { seen, asked } = connect(t3, (threadId) => {
      if (threadId !== opened || !full) return;
      full = false;
      throw new Error('database or disk is full');
    });
    await vi.waitFor(() => expect([...seen]).toEqual([row.id, opened]), { timeout: 5000 });
    expect([t3.state.sockets, asked()]).toEqual([2, 1]);
  }, 20_000);
});
