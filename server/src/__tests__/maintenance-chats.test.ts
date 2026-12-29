import crypto from 'node:crypto';
import { maintenanceChatSchema, maintenancePreviousSchema } from '@dusk/shared/schemas';
import type { InboxCard, MaintenanceAnswer, MaintenanceChat, MaintenancePrevious, MaintenanceSay } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../db.js';
import { MaintenanceAgent, type MaintenanceDeps } from '../maintenance/agent.js';
import type { Reading } from '../maintenance/question.js';
import { accountsBench } from './fakes/bench.js';

/* Several chats with the maintenance agent: each keeps its words, its questions and what is under way in it. */

interface Asked {
  cards: { id: string; title: string }[];
  before: { person: string }[];
  person_writes: string;
}
const NOTHING: Reading = { say: '', changes: [], look: [], options: [], agent: '', opens: [] };
let bench: Awaited<ReturnType<typeof accountsBench>>;
let plan: (asked: Asked, signal: AbortSignal) => Partial<Reading> | Promise<Partial<Reading>>;

beforeEach(async () => {
  plan = () => ({ say: 'Fine.' });
  bench = await accountsBench({
    readMaintenance: async (prompt, signal) => ({ data: { ...NOTHING, ...(await plan(JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as Asked, signal)) } }),
  });
});
afterEach(() => bench.close());

async function call(method: 'GET' | 'POST', url: string, payload?: object) {
  const res = await bench.app.inject({ method, url: `/api/maintenance${url}`, ...(payload && { payload }) });
  return { status: res.statusCode, body: res.json() as unknown };
}
const chat = async (): Promise<MaintenanceChat> => maintenanceChatSchema.parse((await call('GET', '')).body);
const list = async (): Promise<MaintenancePrevious['chats']> => maintenancePreviousSchema.parse((await call('GET', '/chats')).body).chats;
const on = (what: 'new' | 'open' | 'delete' | 'bring-back', id: string) => call('POST', `/${what}`, { chat: id });
/** Begins a new chat, and gives back the ID of the one before. */
const another = async () => {
  const { id } = await chat();
  await on('new', id);
  return id;
};
async function say(text: string, more: Partial<MaintenanceSay> = {}) {
  const id = more.id ?? crypto.randomUUID();
  return { ...(await call('POST', '/say', { chat: (await chat()).id, id, text, about: null, timeZone: 'UTC', ...more })), id };
}
/** What became of words, in whichever chat they stand. */
const answerTo = async (id: string): Promise<MaintenanceAnswer> => {
  const { messages, elsewhere } = maintenanceChatSchema.parse((await call('GET', `?asked=${id}`)).body);
  return elsewhere?.[0]?.answer ?? messages.find((one): one is MaintenanceAnswer => one.from === 'agent' && one.to === id)!;
};
const done = (id: string) => vi.waitFor(async () => {
  const answer = await answerTo(id);
  expect(answer.state).not.toMatch(/waits|reading/);
  return answer;
}, { timeout: 5_000 });
async function tell(text: string, more: Partial<MaintenanceSay> = {}) {
  const { status, id, body } = await say(text, more);
  expect([status, body]).toMatchObject([200, {}]);
  return done(id);
}
function card(title: string): InboxCard {
  bench.store.upsertCard({
    fingerprint: `made-${title}`, kind: 'decision', workspace: 'work', title, summary: title, body: title, items: [], metadata: {},
    priority: 'normal', basePriority: 'normal', score: 55, status: 'open', recommendedDefault: null, defaultDeadlinePkt: null, reversibleDefault: false,
    channel: null, buriedTurns: 0, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [],
    askCreatedAt: new Date().toISOString(), sender: null, threadId: null, threadTitle: null, threadLink: null, sourceRef: null,
  } as unknown as Parameters<typeof bench.store.upsertCard>[0]);
  return bench.store.listCards().find((one) => one.title === title)!;
}
const open = (kind: string) => bench.store.listCards('open').filter(({ title }) => title.startsWith(kind)).length;

describe('two chats that both ask', () => {
  let invoices: { id: string; asked: MaintenanceAnswer };
  let reports: { id: string; asked: MaintenanceAnswer };

  beforeEach(async () => {
    for (let n = 1; n <= 30; n += 1) for (const kind of ['Invoice', 'Report']) card(`${kind} ${n}`);
    plan = ({ cards, person_writes: words }) => ({
      changes: [{ do: 'close', ids: cards.filter(({ title }) => title.startsWith(words.split(' ')[1])).map(({ id }) => id), to: '', text: '', at: '', because: words }],
    });
    const first = await tell('Close Invoice cards');
    invoices = { id: await another(), asked: first };
    const second = await tell('Close Report cards');
    reports = { id: (await chat()).id, asked: second };
  });

  it('keep both questions, and each takes back what it is told', async () => {
    expect(await list()).toMatchObject([{ id: invoices.id, text: 'Close Invoice cards', state: 'asks' }]);
    expect((await chat()).messages.at(-1)).toMatchObject({ id: reports.asked.id, question: { open: true } });
    // Other words in this chat close its own question and no other.
    plan = () => ({ say: 'Fine.' });
    await tell('Leave them.');
    expect((await chat()).messages[1]).toMatchObject({ question: { open: false } });
    expect(await list()).toMatchObject([{ id: invoices.id, state: 'asks' }]);
  });

  it.each(['pressed', 'typed'])('do with a yes that was %s in one of them what that one asked for, whichever is open', async (how) => {
    const yes = ({ id, asked }: typeof invoices) => ({ chat: id, saw: asked.id, ...(how === 'pressed' && { picks: { answer: asked.id, option: 'yes' } }) });
    expect((await tell('Yes', yes(invoices))).done).toHaveLength(30);
    expect([open('Invoice'), open('Report')]).toEqual([0, 30]);
    // The open chat is still the other one, and still asks.
    expect(await chat()).toMatchObject({ id: reports.id, messages: [{}, { question: { open: true } }] });
    expect(await list()).toMatchObject([{ id: invoices.id, state: null }]);

    await bench.restart();
    await on('open', invoices.id);
    expect((await tell('Yes', yes(reports))).done).toHaveLength(30);
    expect([(await chat()).id, open('Report')]).toEqual([invoices.id, 0]);
  });

  it('take no yes that was meant for the other one', async () => {
    const wrong = { chat: reports.id, saw: invoices.asked.id };
    expect(await say('Yes', { ...wrong, picks: { answer: invoices.asked.id, option: 'yes' } })).toMatchObject({ status: 409, body: { error: expect.stringContaining('in another chat') } });
    // A page from before the update names no question with a typed yes.
    for (const more of [wrong, { chat: reports.id }]) expect(await say('yes', more)).toMatchObject({ status: 409, body: { error: expect.stringContaining('did not show the question') } });
    await on('delete', invoices.id);
    expect(await say('Yes', { chat: invoices.id, saw: invoices.asked.id, picks: { answer: invoices.asked.id, option: 'yes' } })).toMatchObject({ status: 410, body: { error: expect.stringContaining('was deleted') } });
    expect([open('Invoice'), open('Report')]).toEqual([30, 30]);
  });
});

describe('two questions that wait in one chat', () => {
  /** Both are asked before the first one is answered. */
  const both = async () => {
    for (let n = 1; n <= 30; n += 1) card(`Invoice ${n}`);
    const go: Record<string, () => void> = {};
    plan = ({ cards, person_writes: words }) => {
      if (words !== 'Which ones?' && words !== 'Close all') return { say: 'Fine.' };
      return new Promise((resolve) => {
        go[words] = () => resolve(words === 'Which ones?'
          ? { say: 'Those of last week?', options: [{ label: 'Yes', hint: '' }, { label: 'No', hint: '' }] }
          : { changes: [{ do: 'close', ids: cards.map(({ id }) => id), to: '', text: '', at: '', because: words }] });
      });
    };
    const [first, second] = [await say('Which ones?'), await say('Close all')];
    for (const [{ id }, words] of [[first, 'Which ones?'], [second, 'Close all']] as const) {
      await vi.waitFor(() => expect(go[words]).toBeDefined());
      go[words]();
      await done(id);
    }
    const asked = [await answerTo(first.id), await answerTo(second.id)];
    expect(asked).toMatchObject([{ question: { open: true } }, { question: { open: true }, text: expect.stringContaining('30 changes') }]);
    return asked;
  };

  it('take a yes that was typed under the first one for that one, and close no card', async () => {
    const [first, batch] = await both();
    expect((await tell('yes', { saw: first.id })).text).toBe('Fine.');
    expect(open('Invoice')).toBe(30);
    expect(await answerTo(batch.to)).toMatchObject({ question: { picked: null } });
  });

  it('take a no that was typed under the newest one for that one', async () => {
    const [, batch] = await both();
    expect((await tell('no', { saw: batch.id })).text).toBe('Nothing was changed.');
    expect(await answerTo(batch.to)).toMatchObject({ question: { open: false, picked: 'no' } });
  });
});

it('begins a new chat without a word lost, keeps no empty one, and opens the one before as it was', async () => {
  const invoice = card('Pay the invoice');
  plan = ({ cards: [{ id }], person_writes: because }) => ({ changes: [{ do: 'close', ids: [id], to: '', text: '', at: '', because }] });
  const first = await tell('Close the invoice');
  const before = await chat();
  expect([before.previous, await list()]).toEqual([false, []]);
  await another();
  const empty = await chat();
  expect(empty).toMatchObject({ messages: [], previous: true });
  // A second press, or one on another device that still shows the chat before.
  await on('new', empty.id);
  await on('new', before.id);
  expect((await chat()).id).toBe(empty.id);
  expect(await list()).toEqual([{ id: before.id, text: 'Close the invoice', at: expect.any(String), state: null }]);

  const { body } = await on('open', before.id);
  expect(body).toMatchObject({ id: before.id, messages: before.messages, previous: false });
  expect((body as MaintenanceChat).revision).toBeGreaterThan(empty.revision);
  await call('POST', '/undo', { answer: first.id, changes: [first.done[0].id] });
  expect(bench.store.getCardById(invoice.id)!.status).toBe('open');
});

it('lists the chat first that something was said in last, by its first words in one line', async () => {
  await tell(`Close the\n\ninvoice ${'and the reports '.repeat(30)}`);
  const first = await another();
  await tell('What waits for me?');
  const second = await another();
  expect((await list()).map(({ id }) => id)).toEqual([second, first]);
  expect((await list())[1].text).toMatch(/^Close the invoice and the reports .{1,130}…$/);
  await tell('And now?', { chat: first });
  expect((await list()).map(({ id }) => id)).toEqual([first, second]);
});

it('tells the plan what was said in the same chat alone', async () => {
  await tell('Dana answers for the shop');
  const first = await another();
  const before: string[][] = [];
  plan = (asked) => { before.push(asked.before.map(({ person }) => person)); return { say: 'Fine.' }; };
  await tell('What waits for me?');
  await tell('And who answers for it?', { chat: first });
  expect(before).toEqual([[], ['Dana answers for the shop']]);
});

it('goes on in its own chat with what is under way, one after the other, also after a restart', async () => {
  const ends: Record<string, () => void> = {};
  const began: string[] = [];
  plan = ({ person_writes: words }) => {
    began.push(words);
    return new Promise((resolve) => { ends[words] = () => resolve({ say: `${words}: done.` }); });
  };
  const one = await say('One');
  const first = await another();
  const two = await say('Two');
  expect([(await answerTo(one.id)).state, (await answerTo(two.id)).state]).toEqual(['reading', 'waits']);
  expect(await list()).toMatchObject([{ id: first, state: 'works' }]);

  await bench.restart();
  await bench.app.ready();
  await vi.waitFor(() => expect(began).toEqual(['One', 'One']));
  ends.One();
  expect((await done(one.id)).text).toBe('One: done.');
  await vi.waitFor(() => expect(began).toEqual(['One', 'One', 'Two']));
  ends.Two();
  expect((await done(two.id)).text).toBe('Two: done.');
  expect(await chat()).toMatchObject({ messages: [{ text: 'Two' }, { text: 'Two: done.' }] });
  await on('open', first);
  expect(await chat()).toMatchObject({ messages: [{ text: 'One' }, { text: 'One: done.' }] });
});

describe('a deleted chat', () => {
  it('is gone at once with what is under way in it, and comes back with Undo', async () => {
    let stopped = false;
    plan = (_asked, signal) => new Promise(() => signal.addEventListener('abort', () => { stopped = true; }));
    const { id } = await say('Close the invoice');
    const waits = await say('And the report');
    const first = await another();
    await on('delete', first);
    expect([stopped, await list(), (await chat()).previous]).toEqual([true, [], false]);
    expect(await on('open', first)).toMatchObject({ status: 410 });
    expect(await on('bring-back', first)).toMatchObject({ status: 200, body: { previous: true } });
    expect(await list()).toMatchObject([{ id: first, text: 'Close the invoice', state: null }]);
    expect([(await answerTo(id)).state, (await answerTo(waits.id)).state]).toEqual(['stopped', 'stopped']);
  });

  it('keeps no word once Dusk stopped in between, and takes none that comes later', async () => {
    plan = () => ({ say: 'The secret plan is fine.' });
    const { id } = await say('Tell me about the secret plan');
    await done(id);
    const first = await another();
    await on('delete', first);
    await bench.restart();
    const rows = bench.store.db.prepare('SELECT * FROM maintenance_messages').all();
    expect([rows.length, JSON.stringify(rows)]).toEqual([1, expect.not.stringContaining('secret')]);
    expect(await on('bring-back', first)).toMatchObject({ status: 410 });
    // Words that a page sends once more, and new ones that were written there.
    expect(await say('Tell me about the secret plan', { id, chat: first })).toMatchObject({ status: 200, body: { messages: [], previous: false } });
    expect(await say('Go on', { chat: first })).toMatchObject({ status: 410 });
    expect(await list()).toEqual([]);
  });

  it('makes room for an empty one when it was the open one', async () => {
    await tell('Close the invoice');
    const { id } = await chat();
    expect((await on('delete', id)).body).toMatchObject({ id: expect.not.stringMatching(id), messages: [], previous: false });
  });

  it('takes no words that come late, also when none had reached it before it was deleted', async () => {
    await tell('Close the invoice');
    const never = crypto.randomUUID();
    expect(await on('delete', never)).toMatchObject({ status: 200 });
    await bench.restart();
    expect(await say('Move it to Lumen', { chat: never })).toMatchObject({ status: 410 });
    expect(await list()).toEqual([]);
    expect(await on('bring-back', never)).toMatchObject({ status: 200 });
    expect(await say('Move it to Lumen', { chat: never })).toMatchObject({ status: 200 });
    expect(await list()).toMatchObject([{ id: never, text: 'Move it to Lumen' }]);
  });

  it('stays deleted when even the IDs of its messages are forgotten', async () => {
    const { id } = await say('Close the invoice');
    await done(id);
    const first = await another();
    await on('delete', first);
    const month = new Date(Date.now() - 31 * 86_400_000).toISOString();
    bench.store.db.prepare('UPDATE maintenance_messages SET deleted_at = ?, said_at = ?').run(month, month);
    // One start takes the words, the next one the IDs.
    await bench.restart();
    await bench.restart();
    expect(bench.store.db.prepare('SELECT COUNT(*) AS n FROM maintenance_messages').get()).toEqual({ n: 0 });
    expect(await say('Close the invoice', { id, chat: first })).toMatchObject({ status: 410 });
    expect(await on('bring-back', first)).toMatchObject({ status: 410 });
    expect(await list()).toEqual([]);
  });

  it.each([
    ['the agent started', { title: 'Close NOR-1' }, { state: 'ready', done: [] }],
    ['no agent started', { refused: 'T3 is away.' }, { state: 'stopped', done: [{ text: 'No agent started', why: 'T3 is away.' }] }],
  ])('says after Undo that %s, when that was under way as it was deleted', async (_what, outcome, says) => {
    const store = new Store(':memory:');
    let started: (got: typeof outcome) => void = () => undefined;
    const agent = new MaintenanceAgent({
      store, hands: [], ask: async () => ({ data: { ...NOTHING, agent: 'Close NOR-1' } }), plan: () => ({ state: 'ready', name: null, provider: null, model: null, line: null }), hidden: () => [], examples: () => [],
      start: () => new Promise((resolve) => { started = resolve as typeof started; }), started: () => [], forget: () => undefined, changed: () => undefined, told: () => undefined, log: () => undefined,
    } as unknown as MaintenanceDeps);
    const { id } = agent.chat();
    const last = () => agent.chat().messages.at(-1) as MaintenanceAnswer;
    const say = (text: string, more = {}) => agent.say({ chat: id, id: crypto.randomUUID(), text, about: null, timeZone: 'UTC', ...more });
    say('Close it');
    await vi.waitFor(() => expect(last().question?.open).toBe(true));
    say('Yes', { picks: { answer: last().id, option: 'yes' }, saw: last().id });
    await vi.waitFor(() => expect(last().state).toBe('reading'));
    await new Promise((resolve) => setImmediate(resolve));
    agent.delete(id);
    started(outcome);
    await new Promise((resolve) => setImmediate(resolve));
    agent.bringBack(id);
    agent.open(id);
    expect(last()).toMatchObject(says);
    agent.close();
    store.close();
  });

  it('forgets its words by itself when nobody takes it back', () => {
    vi.useFakeTimers();
    const store = new Store(':memory:');
    try {
      const UNDO_ENDS = 60_000;
      const forgotten: string[] = [];
      const deps = {
        store, hands: [], ask: () => new Promise(() => undefined), plan: () => ({ state: 'ready', name: null, provider: null, model: null, line: null }), hidden: () => [], examples: () => [],
        start: async () => ({ refused: '' }), started: () => [], forget: (ids: string[]) => forgotten.push(...ids), changed: () => undefined, told: () => undefined, log: () => undefined,
      } as unknown as MaintenanceDeps;
      const agent = new MaintenanceAgent(deps);
      const words = () => (store.db.prepare('SELECT COUNT(words_json) AS n FROM maintenance_messages').get() as { n: number }).n;
      const { id } = agent.chat();
      const said = agent.say({ chat: id, id: crypto.randomUUID(), text: 'One', about: null, timeZone: 'UTC' }) as MaintenanceChat;
      agent.delete(id);
      vi.advanceTimersByTime(30_000);
      agent.bringBack(id);
      agent.delete(id);
      // The time counts from the last press.
      vi.advanceTimersByTime(45_000);
      expect([words(), forgotten]).toEqual([1, []]);
      vi.advanceTimersByTime(15_000);
      expect([words(), forgotten]).toEqual([0, [said.messages[1].id]]);

      // With a store that takes no writes neither the time nor a stop breaks anything. The next start takes the words.
      for (const wait of [UNDO_ENDS, 0]) {
        const next = agent.chat().id;
        agent.say({ chat: next, id: crypto.randomUUID(), text: 'Two', about: null, timeZone: 'UTC' });
        agent.delete(next);
        store.db.exec('PRAGMA query_only = ON');
        vi.advanceTimersByTime(wait);
        if (!wait) agent.close();
        store.db.exec('PRAGMA query_only = OFF');
      }
      expect([words(), forgotten.length]).toEqual([2, 1]);
      new MaintenanceAgent(deps).start();
      expect([words(), forgotten.length]).toEqual([0, 3]);
    } finally {
      store.close();
      vi.useRealTimers();
    }
  });
});

it('keeps the talk from before the update as the open chat, and what an older version writes after a move back', async () => {
  const answer = await tell('Close the invoice');
  const { id, messages } = await chat();
  // The store as the version before left it. That one took no words away as it stopped.
  vi.spyOn(MaintenanceAgent.prototype, 'close').mockImplementationOnce(() => undefined);
  bench.store.db.exec(`
    CREATE TABLE before_update AS SELECT id, place, words_json, answer_json, work_json, said_at FROM maintenance_messages;
    DROP TABLE maintenance_messages;
    CREATE TABLE maintenance_messages (id TEXT PRIMARY KEY, place INTEGER NOT NULL, words_json TEXT, answer_json TEXT, work_json TEXT, said_at TEXT NOT NULL);
    INSERT INTO maintenance_messages SELECT * FROM before_update;
    DROP TABLE before_update;
  `);
  bench.store.db.prepare('INSERT INTO maintenance_messages (id, place, said_at) VALUES (?, 0, ?)').run('emptied', new Date().toISOString());
  await bench.restart();
  expect(await chat()).toMatchObject({ id, messages, previous: false });
  await another();
  await tell('What waits for me?');
  expect(await list()).toMatchObject([{ id, text: 'Close the invoice' }]);

  // It reads all rows with words, knows no chat, and adds rows of its own.
  const older = bench.store.db.prepare('SELECT words_json, answer_json, work_json FROM maintenance_messages WHERE words_json IS NOT NULL ORDER BY place').all();
  expect(older).toHaveLength(2);
  const now = (await chat()).id;
  bench.store.db.prepare('INSERT INTO maintenance_messages (id, place, words_json, answer_json, work_json, said_at) SELECT ?, 9, ?, ?, work_json, said_at FROM maintenance_messages WHERE place = 1')
    .run('later', JSON.stringify({ ...messages[0], id: 'later', text: 'Written there' }), JSON.stringify({ ...answer, id: 'later-answer', to: 'later' }));
  await bench.restart();
  expect(await chat()).toMatchObject({ id: now, messages: [{ text: 'What waits for me?' }, {}, { text: 'Written there' }, {}] });
});

it('says what became of words that come once more, when another chat is open by then', async () => {
  const { id } = await say('Close the invoice');
  await done(id);
  const first = await another();
  const { body } = await say('Close the invoice', { id, chat: first });
  expect(body).toMatchObject({ messages: [], elsewhere: [{ chat: first, answer: { to: id, state: 'ready' } }] });
});
