import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as history from '../adapters/t3-history.js';
import { createApp } from '../index.js';
import { createHarness } from './fixtures/inbox-harness.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-12-24',
  collectLinearTrackers: vi.fn(async () => ({ items: [], error: null })),
  collectPlaneTrackers: vi.fn(async () => ({ items: [], error: null })),
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() {
      return null;
    }
    wouldNotify() {
      return false;
    }
    async notifyForCard() {
      return false;
    }
  },
}));

const VENUE = 'Which venue for Friday, the mill or the barn?';
const MENU = 'Which menu for the dinner, fish or pasta?';
const LABEL = 'Which label colour, red or blue?';
const THREE = [VENUE, MENU, LABEL];

const block = (state: string, ask = 'none', byDefault = 'none') => `${state}\nNeeds operator: ${ask}\nDefault: ${byDefault}`;
const draft = (contact: string, body: string, ask = `Send the WhatsApp draft to ${contact}`) =>
  `**Draft for ${contact}, WhatsApp**\n\n${body}\n\n${block('NEEDS YOU', ask, 'Hold it')}`;

let t3: ReturnType<typeof createHarness>;
let server: Awaited<ReturnType<typeof createApp>>;
let last: number;
let run: string;
/** The message that holds each question. */
let asked: Map<string, string>;

/** The next moment: after all that happened before it, and before all that happens after it. */
async function now(): Promise<string> {
  last = Math.max(last + 1, Date.now());
  while (Date.now() <= last) await new Promise((resolve) => { setTimeout(resolve, 1); });
  return new Date(last).toISOString();
}

/** Says something in T3. A message to the agent starts a run, and what the agent says belongs to one, as T3 names it. */
async function say(role: 'user' | 'assistant', text: string, { by = role === 'user' ? 'user' : 'agent', at = '', runId = '' } = {}) {
  const id = `m-${t3.projection.prepare('SELECT count(*) AS n FROM orchestration_v2_projection_messages').get()!.n}`;
  if (role === 'user') run = `run-${id}`;
  t3.seedMessage(id, 'th-1', role, text, at || await now(), { createdBy: by, runId: runId || run });
  changed();
  return id;
}

/** The reader notices a change of the database by the time of its file. */
function changed() {
  const { mtimeMs } = fs.statSync(t3.file('statev2.sqlite'));
  fs.utimesSync(t3.file('statev2.sqlite'), new Date(mtimeMs + 5000), new Date(mtimeMs + 5000));
}

const agent = {
  /** Asks this in a turn of its own. */
  async asks(ask: string, { byDefault = 'none', text = `Here is where it stands.\n\n${block('NEEDS YOU', ask, byDefault)}`, at = '' } = {}) {
    await say('user', 'Go on.', { by: 'agent', at });
    asked.set(ask, await say('assistant', text, { at }));
  },
  done: (words = 'All set.', opts = {}) => say('assistant', `${words}\n\n${block('DONE')}`, opts),
};

const sync = () => server.sync.syncNow(false);
const post = (url: string, payload: Record<string, unknown> = {}) => server.app.inject({ method: 'POST', url, payload });
const cards = () => (['open', 'snoozed', 'done', 'hidden'] as const).flatMap((status) => server.store.listCards(status));
const cardOf = (ask: string) => cards().find((card) => card.askMessageId === asked.get(ask))!;
const url = (ask: string, what: string) => `/api/cards/${encodeURIComponent(cardOf(ask).id)}/${what}`;
/** The questions whose card is open, in the order they were asked. */
const open = () => [...asked.keys()].filter((ask) => cardOf(ask)?.status === 'open');
const answer = async (ask: string, message: string, extra = {}) => {
  const res = await post(url(ask, 'reply'), { message, ...extra });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
};

/**
 * Starts the server, the second time on the same database, and reads T3 twice as a running one does. `rule`
 * is when this inbox first ran with the rule of today, which is before all that is said here unless a test
 * says otherwise.
 */
async function start({ rule = '2026-01-01T00:00:00.000Z' } = {}) {
  server = await createApp({ dbPath: t3.file('dusk.sqlite'), disableTimer: true, configOverride: t3.config, uploadsDir: t3.dir });
  if (rule && !server.store.getMeta('done_rule_from')) server.store.setMeta('done_rule_from', rule);
  // An answer lands in the thread as T3 writes it, and starts a run of its own.
  vi.spyOn(server.environments, 'localReply').mockImplementation(async (_threadId, text) => {
    const messageId = await say('user', text);
    return { ok: true, stdout: JSON.stringify({ messageId }), stderr: '' };
  });
  await sync();
  await sync();
}

async function restart(meanwhile: () => Promise<unknown> = async () => {}) {
  await server.app.close();
  await meanwhile();
  await start();
}

beforeEach(async () => {
  last = Date.now() - 60_000;
  asked = new Map();
  t3 = createHarness();
  t3.seedThread('th-1');
  await say('user', 'Plan the Friday evening.');
});

afterEach(async () => {
  await server.app.close();
  t3.cleanup();
  vi.restoreAllMocks();
});

describe('a DONE closes only the card it answers', { timeout: 60_000 }, () => {
  it.each([['', async () => {}], [', also when the server starts again in between', () => restart()]])(
    'keeps the third card when two were answered in a row%s', async (_when, between) => {
      for (const ask of THREE) await agent.asks(ask);
      await start();
      expect(open()).toEqual(THREE);
      await answer(VENUE, 'The mill.');
      const first = run;
      await answer(MENU, 'Fish.');
      const second = run;
      await agent.done('The mill is booked.', { runId: first });
      await sync();
      expect(open()).toEqual([LABEL]);
      await between();
      await agent.done('Fish it is.', { runId: second });
      await sync();
      expect(open()).toEqual([LABEL]);
      await answer(LABEL, 'Red.');
      expect(open()).toEqual([]);
    });

  it.each(['in Comms', 'on their cards'])('keeps the third draft when two were confirmed in a row %s', async (where) => {
    const people = ['Dana Reyes', 'Luis Ortega', 'Mia Chen'];
    for (const name of people) await agent.asks(name, { text: draft(name, `Hi ${name.split(' ')[0]}, the venue is booked for Friday.`) });
    await start();
    const waiting = () => server.store.listComms().filter((c) => c.direction === 'outbound_draft' && c.state === 'pending_review');
    expect(waiting()).toHaveLength(3);
    const runs = [];
    for (const name of people.slice(0, 2)) {
      const id = String(cardOf(name).metadata.draftId);
      const confirm = (extra = {}) => (where === 'in Comms'
        ? post(`/api/comms/${encodeURIComponent(id)}/action`, { action: 'approved_sent', ...extra })
        : post(url(name, 'reply'), { message: 'Confirmed sent.', confirmSent: true, ...extra }));
      let res = await confirm();
      // The agent wrote another draft after this one, so the server asks before it says that this one was sent.
      if (res.statusCode === 409) res = await confirm({ sendAnyway: res.json().laterActivity.messageId });
      expect(res.statusCode, res.body).toBe(200);
      runs.push(run);
    }
    await agent.done('Noted.', { runId: runs[0] });
    await restart();
    await agent.done('Noted.', { runId: runs[1] });
    await sync();
    expect(open()).toEqual(['Mia Chen']);
    expect(waiting().map((c) => c.contact)).toEqual(['Mia Chen']);
  });

  it('keeps it when more came than a sync reads at once while the server was off', async () => {
    for (const ask of THREE) await agent.asks(ask);
    await start();
    await answer(VENUE, 'The mill.');
    await restart(async () => {
      await agent.done('The mill is booked.');
      for (let i = 0; i < 40; i += 1) {
        await say('user', `Export ${i} is ready.`, { by: 'agent' });
        await agent.done();
      }
    });
    expect(open()).toEqual([MENU, LABEL]);
  });

  /** Lets the next reads of messages older than a sync reads at first fail, or none. Returns the threads that such reads were for. */
  const olderReads = (failing = 0) => {
    const threads: string[] = [];
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    vi.mocked(history.runReader).mockImplementation(async (config, args, ms) => {
      const query = String(args.at(-1));
      if (!/rn > \d+ AND rn <=/.test(query)) return read(config, args, ms);
      threads.push(...query.match(/th-\d+/g)!);
      return failing-- > 0 ? { code: null, stdout: '', stderr: '', failure: 'timeout' } : read(config, args, ms);
    });
    return threads;
  };

  it.each([[''], [', also when the older messages cannot be read at first']])(
    'finds a question from while the server was off, after which more came than a sync reads at once%s', async (fails) => {
      await agent.asks(VENUE);
      await start();
      await restart(async () => {
        await agent.asks(MENU);
        for (let i = 0; i < 40; i += 1) {
          await say('user', `Export ${i} is ready.`, { by: 'agent' });
          await agent.done();
        }
        if (fails) olderReads(1);
      });
      expect(open()).toEqual([VENUE, MENU]);
    });

  it('keeps every card and every agent at work whatever start of the reader runs out of time, and goes on once there is time', async () => {
    for (const ask of THREE) await agent.asks(ask);
    t3.seedThread('th-2');
    t3.seedRun('run-2', 'th-2', 'running', new Date(last).toISOString(), null);
    t3.projection.prepare("INSERT INTO orchestration_v2_projection_subagents VALUES ('th-2', 'helper', '{}', 'running', ?)").run(new Date(last).toISOString());
    await start();
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    /** Reads what the agent said while `late` starts run out of time. Returns how many starts there were. */
    const syncWhile = async (late: (start: number) => boolean) => {
      let starts = 0;
      vi.mocked(history.runReader).mockImplementation(async (...asked) =>
        (late(starts++) ? { code: null, stdout: '', stderr: '', failure: 'timeout' } : read(...asked)));
      await say('assistant', 'Still at it.');
      await sync();
      expect(open()).toEqual(THREE);
      expect(server.store.listWorkstreams().find(({ threadId }) => threadId === 'th-2')).toMatchObject({ status: 'running', runningWorkersCount: 1 });
      expect(server.store.getCardById('auto-health:t3:history-reader')?.status).not.toBe('open');
      return starts;
    };
    const usual = await syncWhile(() => false);
    expect(usual).toBeGreaterThan(3);
    let reads = 0;
    for (let first = 0; first < usual; first += 1) {
      for (let second = first; second < usual; second += 1) {
        await syncWhile((start) => start === first || start === second);
        // Never five in a row.
        if ((reads += 1) % 4 === 0) await syncWhile(() => false);
      }
    }
    // A computer that leaves no time for any of them gets no more to do: what changed, the requests, and whether this T3 numbers its changes.
    expect(await syncWhile(() => true)).toBe(3);
    vi.mocked(history.runReader).mockImplementation(read);
    await agent.asks('Which hall?');
    await sync();
    expect(open()).toEqual([...THREE, 'Which hall?']);
  });

  it('goes on without a question that never ends after five reads, and says so when nothing can be read without it', async () => {
    for (const ask of THREE) await agent.asks(ask);
    await start();
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    /** From now on the reader runs out of time with whatever holds `part`. */
    const neverEnds = (part: string) => vi.mocked(history.runReader).mockImplementation(async (...asked) =>
      (asked[1].at(-1)!.includes(part) ? { code: null, stdout: '', stderr: '', failure: 'timeout' } : read(...asked)));
    const alarm = () => server.store.getCardById('auto-health:t3:history-reader')?.status;
    neverEnds('projection_subagents');
    await agent.asks('Which hall?');
    for (let n = 0; n < 5; n += 1) {
      await sync();
      expect(open()).toEqual(THREE);
    }
    await sync();
    expect([open(), alarm()]).toEqual([[...THREE, 'Which hall?'], undefined]);
    // The list of threads.
    neverEnds('AS total_threads');
    await agent.asks('Which band?');
    await sync();
    expect([open(), alarm()]).toEqual([[...THREE, 'Which hall?'], 'open']);
    vi.mocked(history.runReader).mockImplementation(read);
    await sync();
    expect([open(), alarm()]).toEqual([[...THREE, 'Which hall?', 'Which band?'], 'done']);
    // It takes five again.
    neverEnds('AS total_threads');
    for (let n = 0; n < 5; n += 1) {
      await sync();
      expect(alarm()).toBe('done');
    }
    await sync();
    expect([open(), alarm()]).toEqual([[...THREE, 'Which hall?', 'Which band?'], 'open']);
  });

  it('keeps a question that is due while T3 does not say who wrote what, and reads on once it does', async () => {
    const clock = Date.now;
    const due = new Date(clock() + 3_600_000).toLocaleTimeString('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit' });
    await agent.asks(VENUE, { byDefault: `take the mill at ${due} PKT` });
    await start();
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + 2 * 3_600_000);
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    let failing = 0;
    vi.mocked(history.runReader).mockImplementation(async (config, args, ms) => {
      if (!/turn_items/.test(String(args.at(-1)))) return read(config, args, ms);
      failing += 1;
      return { code: 1, stdout: '', stderr: 'database is locked', failure: null };
    });
    await say('user', 'How many seats does the mill have?');
    await agent.done('It has 80 seats.');
    await sync();
    expect(failing).toBeGreaterThan(0);
    expect(open()).toEqual([VENUE]);
    vi.mocked(history.runReader).mockImplementation(read);
    changed();
    await sync();
    expect(open()).toEqual([VENUE]);
    await say('user', 'Write the report about the harbour.', { by: 'agent' });
    await agent.done();
    await sync();
    expect(open()).toEqual([]);
  });

  it('closes a question with the yes typed in T3, however much the agent wrote after it before', async () => {
    await agent.asks(VENUE);
    for (let i = 0; i < 70; i += 1) await say('assistant', `Room ${i} is swept.`);
    await start();
    expect(open()).toEqual([VENUE]);
    await restart(async () => {
      await say('user', 'Yes, please.');
      await agent.done();
    });
    expect(open()).toEqual([]);
  });

  it('keeps the card of a failure when the agent worked on for long on something else that the person asked for', async () => {
    await agent.asks(VENUE);
    await say('user', 'Go on.', { by: 'agent' });
    asked.set('failure', await say('assistant', `The import stopped.\n\n${block('FAILED')}`));
    await start();
    await say('user', 'Take the mill as the venue.');
    await agent.done();
    await say('user', 'Write the report about the harbour.');
    for (let i = 0; i < 70; i += 1) await say('assistant', `Page ${i} is written.`);
    await sync();
    await agent.done();
    await sync();
    expect(open()).toEqual(['failure']);
    await say('user', 'Try the import again.', { by: 'agent' });
    await agent.done();
    await sync();
    expect(open()).toEqual([]);
  });

  it('reads the older messages of a long thread once, however many questions wait in another', async () => {
    for (let i = 0; i < 12; i += 1) await agent.asks(`Which colour for sign ${i + 1}, red or blue?`);
    t3.seedThread('th-2');
    const long = async (words: string, count = 1) => {
      for (let i = 0; i < count; i += 1) {
        const runId = `run-long-${i}-${last}`;
        for (const [role, text] of [['user', words], ['assistant', `${words}\n\n${block('DONE')}`]] as const) {
          t3.seedMessage(`long-${last + 1}`, 'th-2', role, text, await now(), { createdBy: 'agent', runId });
        }
      }
      t3.seedMessage('long-ask', 'th-2', 'assistant', `Ready.\n\n${block('NEEDS YOU', VENUE)}`, new Date(last - 50).toISOString(), { createdBy: 'agent' });
      changed();
    };
    await long('The export is ready.', 40);
    const threads = olderReads();
    await start();
    expect(threads).toContain('th-2');
    threads.length = 0;
    await long('The logo is ready.');
    await sync();
    expect(threads).not.toContain('th-2');
  });

  it('shows a question that is asked again after its answer in T3, also when the limit had put its card aside', async () => {
    const many = Array.from({ length: 9 }, (_, i) => `Which colour for sign ${i + 1}, red or blue?`);
    for (const ask of [...many, VENUE]) await agent.asks(ask);
    await start();
    await agent.asks(MENU, { byDefault: 'take the fish at 18:00 PKT' });
    await sync();
    expect(cardOf(VENUE)).toMatchObject({ status: 'done', resolutionNote: 'capped_by_per_thread_limit' });
    await say('user', 'Take the mill as the venue.');
    await agent.asks(VENUE);
    await sync();
    await answer(MENU, 'Fish.');
    await sync();
    expect(open()).toEqual([...many, VENUE]);
  });

  it('shows the questions beyond ten once there is room, and none is lost', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `Which colour for sign ${i + 1}, red or blue?`);
    for (const ask of many) await agent.asks(ask);
    await start();
    const shown = open();
    expect(shown).toHaveLength(10);
    for (const ask of shown.slice(0, 2)) await answer(ask, 'Red.');
    await agent.done();
    await sync();
    expect(open()).toEqual(many.filter((ask) => !shown.slice(0, 2).includes(ask)));
  });

  it('brings nothing back with the update, and follows the new rule from then on', async () => {
    for (const ask of [VENUE, MENU]) await agent.asks(ask);
    await say('user', 'Take the mill.');
    await agent.done();
    await agent.asks(LABEL);
    await start({ rule: '' });
    expect(open()).toEqual([LABEL]);
    await agent.asks(VENUE);
    await agent.asks(MENU);
    await sync();
    await answer(MENU, 'Fish.');
    await agent.done();
    await restart();
    expect(open()).toEqual([VENUE, LABEL]);
  });
});

describe('a card opened again by hand', { timeout: 60_000 }, () => {
  const PR = 'Please review and merge org/repo#4.';
  const setStatus = async (ask: string, status: string) => {
    expect((await post(url(ask, 'status'), { status })).statusCode).toBe(200);
  };
  const hideCardsWith = async (matchValue: string) => {
    expect((await post('/api/rules', { ruleType: 'suppress', matchField: 'keyword', matchValue })).statusCode).toBe(200);
  };
  const settle = async () => {
    t3.projection.prepare("UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.settledOverride', 'settled', '$.settledAt', ?)")
      .run(await now());
    changed();
  };
  /** The agent asks this, the server finds it, `closes` closes its card, and `opens` opens it again. */
  const reopened = async (ask: string, closes: () => Promise<unknown>, opens = () => setStatus(ask, 'open')) => {
    await agent.asks(ask);
    await start();
    await closes();
    await sync();
    expect(open()).not.toContain(ask);
    await opens();
    await sync();
    await restart();
    expect(open()).toContain(ask);
  };

  it.each<[string, string, () => Promise<unknown>]>([
    ['marked done', VENUE, () => setStatus(VENUE, 'done')],
    ['answered on the card', VENUE, () => answer(VENUE, 'The mill.')],
    ['answered in T3', VENUE, () => say('user', 'Take the mill.')],
    ['answered in T3, and the agent said DONE', VENUE, async () => { await say('user', 'Take the mill.'); await agent.done(); }],
    ['closed by a DONE that says nothing is left', VENUE, async () => { await say('user', "What's left?"); await agent.done('Nothing.'); }],
    ['hidden by a rule', VENUE, () => hideCardsWith('venue')],
    ['settled in T3', VENUE, settle],
    ['closed because its pull request is merged', PR, async () => {
      t3.seedThread('th-1', 20, 'Alpha th-1', { extraPayload: { pullRequests: [{ repository: 'org/repo', number: 4, snapshot: { state: 'MERGED' } }] } });
      changed();
    }],
    ['replaced by a newer one like it', VENUE, () => agent.asks(`Still need you to say: ${VENUE}`)],
  ])('stays open though it was %s, until it is answered', async (_what, ask, closes) => {
    await reopened(ask, closes);
    await answer(ask, 'The barn.');
    await sync();
    await restart();
    expect(open()).not.toContain(ask);
  });

  it('stays open also when the agent asks the same again, as the rule that hid it still holds', async () => {
    await reopened(VENUE, () => hideCardsWith('venue'));
    await agent.asks(VENUE);
    await sync();
    await restart();
    expect(open()).toEqual([VENUE]);
  });

  it('stays open though its questions were all answered one by one, and takes other answers', async () => {
    const TWO = `1. ${VENUE} 2. ${MENU}`;
    const decide = async (choices: { index: number; text: string }[]) => {
      const { answeredDecisions } = cardOf(TWO).metadata as { answeredDecisions?: { revisions: Record<string, string> } };
      const res = await post(url(TWO, 'decide'), {
        decisions: choices.map(({ index, text }) => ({
          index, choice: 'override', overrideText: text, expectedPriorAnsweredAt: answeredDecisions?.revisions[index] ?? null,
        })),
      });
      expect(res.statusCode, res.body).toBe(200);
    };
    await reopened(TWO, () => decide([{ index: 0, text: 'The mill.' }, { index: 1, text: 'Fish.' }]));
    await decide([{ index: 0, text: 'The barn.' }]);
    await sync();
    expect(open()).toEqual([]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['its draft was put away in Comms', () => post(`/api/comms/${encodeURIComponent(String(cardOf('Dana Reyes').metadata.draftId))}/action`, { action: 'archive' })],
    ['the agent said DONE to words about it', async () => { await say('user', 'I sent it to Dana Reyes.'); await agent.done(); }],
    ['the agent wrote a newer one', () => agent.asks('newer', {
      text: draft('Dana Reyes', 'Hi Dana, the venue is booked for Friday and Saturday.', 'Use this draft instead of the older one'),
    })],
  ])('keeps its draft in Comms though %s', async (_what, closes) => {
    asked.set('Dana Reyes', '');
    const state = () => server.store.getCommsById(String(cardOf('Dana Reyes').metadata.draftId))!.state;
    await agent.asks('Dana Reyes', { text: draft('Dana Reyes', 'Hi Dana, the venue is booked for Friday.') });
    await start();
    await closes();
    await sync();
    expect([cardOf('Dana Reyes').status, state()]).toEqual(['done', 'archived']);
    await setStatus('Dana Reyes', 'open');
    await sync();
    await restart();
    expect([cardOf('Dana Reyes').status, state()]).toEqual(['open', 'pending_review']);
    const confirm = (extra = {}) => post(url('Dana Reyes', 'reply'), { message: 'Confirmed sent.', confirmSent: true, ...extra });
    let res = await confirm();
    if (res.statusCode === 409) res = await confirm({ sendAnyway: res.json().laterActivity.messageId });
    expect(res.statusCode, res.body).toBe(200);
    await sync();
    expect([cardOf('Dana Reyes').status, state()]).toEqual(['done', 'approved']);
  });

  it('closes with the answer that is typed in T3 after that, also when it holds a draft', async () => {
    await agent.asks('Dana Reyes', { text: draft('Dana Reyes', 'Hi Dana, the venue is booked for Friday.') });
    await start();
    await setStatus('Dana Reyes', 'done');
    await setStatus('Dana Reyes', 'open');
    await say('user', 'I sent it to Dana Reyes.');
    await agent.done();
    // A sync that was reading when the person opened it knows nothing of that, so a card with a draft waits for a few minutes.
    const clock = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + 6 * 60_000);
    await sync();
    expect(open()).toEqual([]);
  });

  it('keeps the time a card was hidden at when a rule touches it later', async () => {
    await agent.asks(VENUE);
    await start();
    await setStatus(VENUE, 'hidden');
    const { resolvedAt } = cardOf(VENUE);
    expect(Date.parse(resolvedAt!)).toBeGreaterThan(Date.parse(cardOf(VENUE).askCreatedAt));
    expect(server.store.cardMarks().get('th-1')).toMatchObject([{ at: resolvedAt, open: false }]);
  });

  it('stays open when it is opened while a sync reads', async () => {
    await agent.asks(VENUE);
    await start();
    await say('user', 'Take the mill.');
    await agent.done();
    await sync();
    expect(open()).toEqual([]);
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    let opens = 0;
    vi.mocked(history.runReader).mockImplementation(async (config, args, ms) => {
      const run = await read(config, args, ms);
      if (/msg_updated_at/.test(String(args.at(-1))) && opens++ === 0) await setStatus(VENUE, 'open');
      return run;
    });
    await say('user', 'Go on.', { by: 'agent' });
    await agent.done();
    await sync();
    expect(opens).toBeGreaterThan(0);
    expect(open()).toEqual([VENUE]);
    await sync();
    expect(open()).toEqual([VENUE]);
  });

  it('is not left out when its thread has more than ten open questions', async () => {
    const many = Array.from({ length: 12 }, (_, i) => `Which colour for sign ${i + 1}, red or blue?`);
    await reopened(VENUE, async () => {
      await say('user', 'Take the mill.');
      await agent.done();
      for (const ask of many) await agent.asks(ask);
    });
    // The limit holds for the others.
    expect(open()).toHaveLength(10);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['with others', () => post('/api/cards/batch-status', { ids: [cardOf(VENUE).id], status: 'open' })],
    ['with Undo', () => post('/api/cards/batch-restore', { entries: [{ id: cardOf(VENUE).id, status: 'open' }] })],
  ])('stays open when it is opened %s', async (_how, opens) => {
    await reopened(VENUE, async () => { await say('user', 'Take the mill.'); await agent.done(); }, async () => { await opens(); });
  });
});

describe('a card that the person deals with while a sync reads', { timeout: 120_000 }, () => {
  it.each<[string, (ask: string) => Promise<unknown>]>([
    ['Done', (ask) => post(url(ask, 'status'), { status: 'done' })],
    ['Hide', (ask) => post(url(ask, 'status'), { status: 'hidden' })],
    ['Snooze', (ask) => post(url(ask, 'status'), { status: 'snoozed', snoozedUntil: new Date(Date.now() + 3_600_000).toISOString() })],
    ['an answer', (ask) => answer(ask, 'Red, please.', { markDone: true })],
    ['a choice', (ask) => post(url(ask, 'decide'), { decisions: [{ index: 0, choice: 'override', overrideText: 'Red, please.' }] })],
    ['its default', (ask) => post(url(ask, 'take-default'))],
  ])('stays away after %s, at whatever point of the sync', async (_what, deals) => {
    await start();
    const read = vi.mocked(history.runReader).getMockImplementation()!;
    // A sync looks at T3 several times. In each round the person acts during another of these looks.
    let at = 0;
    for (let reached = true; reached; at++) {
      const ask = `Which colour for sign ${at + 1}, red or blue?`;
      await agent.asks(ask, { byDefault: 'Red' });
      await sync();
      expect(open()).toEqual([ask]);
      await say('user', 'Go on.', { by: 'agent' });
      await say('assistant', 'I look at the signs.');
      let looks = 0;
      let dealt: Promise<unknown> | undefined;
      const act = async () => {
        dealt = deals(ask);
        await vi.waitFor(() => expect(open()).toEqual([]), { timeout: 2000 }).catch(() => undefined);
      };
      vi.mocked(history.runReader).mockImplementation(async (config, args, ms) => {
        const found = await read(config, args, ms);
        if (looks++ === at && !dealt) await act();
        return found;
      });
      await sync();
      reached = Boolean(dealt);
      const first = open();
      if (!reached) await act();
      await dealt;
      vi.mocked(history.runReader).mockImplementation(read);
      await sync();
      expect([reached ? first : [], open()]).toEqual([[], []]);
    }
    expect(at).toBeGreaterThan(3);
  });
});
