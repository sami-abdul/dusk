import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CommsPerson } from '@dusk/shared';
import { asCollectedText, beforeCut } from '@dusk/shared/long-text';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as adapter from '../adapters/t3-history.js';
import { extractDraftBlocks } from '../collectors/t3.js';
import { asksAbout, draftNames, holdsDraft } from '../collectors/thread-drafts.js';
import { Store } from '../db.js';
import { emptyEvidence, markOf, noteMessage } from '../t3-host/asks.js';
import { LinkedDrafts } from '../t3-host/linked-drafts.js';
import { EnvironmentStore } from '../t3-host/store.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import {
  anotherMachine, at, cleanUp, database, DONE, dusk, listed, ownHistory, pair, said,
  type Listed, type Machine, type Said,
} from './fixtures/linked-machine.js';

const { READER_BOUNDS } = adapter;
const usual = { ...READER_BOUNDS };
afterEach(async () => {
  Object.assign(READER_BOUNDS, usual);
  await cleanUp();
});

type Dusk = Awaited<ReturnType<typeof dusk>>;
type Says = [role: Said['role'], text: string, writesOn?: boolean];

const draft = (who: string, words: string, channel = 'WhatsApp') => `**Draft for ${who}, ${channel}**\n\n${words}`;
const ASKS = (ask: string) => `NEEDS YOU\nNeeds operator: ${ask}\nDefault: wait`;
/** A thread as T3 holds it. A person begins it, and then everybody says something, a minute apart. */
const thread = (id: string, title: string, ...says: Says[]): [Listed, Said[]] => {
  const all: Says[] = [['user', 'Please begin.'], ...says];
  const person = at(all.findLastIndex(([role]) => role === 'user'));
  return [
    listed(id, title, { updatedAt: at(says.length), latestUserMessageAt: person, latestUserAuthoredMessageAt: person }),
    all.map(([role, text, streaming = false], minute) => ({ ...said(`${id}-${minute}`, role, text, minute), streaming })),
  ];
};
const HELLO = draft('Dana Reyes', 'Hi Dana, the new header is live.');
/** Two contexts: the threads whose title has this in it, and all others. */
const contexts = (pattern: string) => ({ workspaces: [
  { id: 'northwind', label: 'Northwind', threadTitlePatterns: [pattern], commsFilePatterns: [], trackerSources: [] },
  { id: 'other', label: 'Other', threadTitlePatterns: ['.*'], commsFilePatterns: [], trackerSources: [] },
] });

/** The drafts that wait in Comms, as the page has them, the oldest first. */
const waiting = async (d: Dusk) => ((await d.call('GET', '/snapshot')).body.comms as CommsItem[])
  .filter((item) => item.direction === 'outbound_draft' && item.state === 'pending_review')
  .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
const words = async (d: Dusk) => (await waiting(d)).map((item) => `${item.contact}: ${item.fullText}`);
/** Waits until those are the drafts that wait. */
const shows = (d: Dusk, ...drafts: string[]) =>
  vi.waitFor(async () => expect(await words(d)).toEqual(drafts), { timeout: 5000 });
const cards = (d: Dusk) => d.store.listCards('open').filter((card) => card.threadId);
/** Dusk sent a note about a draft as the third message of its thread. `told`: the person heard that T3 has it. */
const note = (d: Dusk, { id, threadId }: CommsItem, change: string | null, { told = true } = {}) => {
  const messageId = threadId!.replace(/^@.*\//, '') + '-2';
  const record = d.store.recordDispatchedReply(threadId!, null, 'words', at(2), messageId, null, null, messageId, { draftId: id, change });
  if (told) d.store.finishDraftNote(record, messageId);
};
/** Has Dusk read the history now, when it can, and then check its reader, which it does again once a read failed. */
const check = async (d: Dusk) => {
  await d.sync.syncNow();
  await d.environments.checkLocal();
};
/** This computer, whose T3 Dusk is paired with. Nothing here reads its history, unless `config` says what does. */
const here = async (t3: Machine, config: Partial<RuntimeConfig> = {}, dbPath = database()) => {
  const d = await dusk(t3, dbPath, { t3EnvironmentId: t3.id, ...config });
  await check(d);
  return d;
};

const asking = (what: string, ask: string) => `${what}\n\n${ASKS(ask)}`;
/** Both ways of reading the thread. Neither goes back 600 messages. */
const ways: [string, (first: Says) => Promise<{ d: Dusk; goesOn: (...says: Says[]) => Promise<void> }>][] = [
  ['the history reader', async (first) => {
    const history = ownHistory();
    history.hold(...thread('header', 'Header', first));
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow();
    return { d, goesOn: async (...says) => {
      history.hold(...thread('header', 'Header', first, ...says));
      await d.sync.syncNow();
    } };
  }],
  ['T3\'s own connection', async (first) => {
    const studio = await anotherMachine();
    studio.hold(...thread('header', 'Header', first));
    const d = await dusk(studio);
    return { d, goesOn: async (...says) => {
      studio.hold(...thread('header', 'Header', first, ...says));
      studio.send(studio.updated(studio.rows.get('header')!));
    } };
  }],
];

describe('A draft in a thread', () => {
  const threads = [
    thread('says-nothing', 'Header', ['assistant', HELLO]),
    thread('asks', 'Footer', ['assistant', `The footer is ready.\n\n${draft('Omar Lindt', 'Hi Omar, the footer is ready.', 'email')}\n\n${ASKS('Send it')}`]),
    thread('two-people', 'Two people', ['assistant', `${HELLO}\n\n${draft('Omar Lindt', 'Hi Omar, the same for you.')}`]),
    thread('answered', 'Answered', ['assistant', draft('Dana Reyes', 'Hi Dana, an old one.')], ['user', 'I wrote to them myself.']),
    // The person sent a picture and no words.
    thread('pictured', 'Pictured', ['assistant', draft('Dana Reyes', 'Hi Dana, another old one.')], ['user', '']),
    thread('finished', 'Finished', ['assistant', draft('Dana Reyes', 'Hi Dana, one more old one.')], ['assistant', DONE]),
    thread('better', 'Better', ['assistant', draft('Dana Reyes', 'Hi Dana, a first try.')],
      ['assistant', `Use this one instead.\n\n${draft('Dana Reyes', 'Hi Dana, a better try.')}`]),
    // Nothing asks about the first try any more.
    thread('better-now', 'Better now', ['assistant', `${draft('Dana Reyes', 'Hi Dana, a first try.')}\n\n${ASKS('Send the first')}`],
      ['assistant', `Use this one instead.\n\n${draft('Dana Reyes', 'Hi Dana, a better one.')}`]),
    thread('two-things', 'Two things', ['assistant', `${draft('Dana Reyes', 'Hi Dana, about the photo.')}\n\n${ASKS('Send the photo')}`],
      ['assistant', `${draft('Dana Reyes', 'Hi Dana, about the price.')}\n\n${ASKS('Send the price')}`]),
    (([row, messages]) => [{ ...row, updatedAt: new Date(Date.now() - 30 * 86_400_000).toISOString() }, messages] as [Listed, Said[]])(
      thread('old', 'Old', ['assistant', draft('Dana Reyes', 'Hi Dana, from last month.')])),
  ];
  const WAIT = ['better', 'better-now', 'says-nothing', 'asks', 'two-people', 'two-people', 'two-things', 'two-things'].sort();

  it('waits in Comms alike, whether the history reader read the thread or T3\'s own connection', async () => {
    const history = ownHistory();
    const studio = await anotherMachine();
    for (const one of threads) { history.hold(...one); studio.hold(...one); }
    const read = await dusk(null, database(), { ...history.config, ...contexts('er$') });
    await read.sync.syncNow();
    const linked = await here(studio, contexts('er$'));
    await vi.waitFor(async () => expect(await waiting(linked)).toHaveLength(WAIT.length), { timeout: 5000 });

    const byTheReader = await waiting(read);
    expect(byTheReader.map((item) => item.threadId).sort()).toEqual(WAIT);
    expect(byTheReader.find((item) => item.threadId === 'asks')).toMatchObject({
      contact: 'Omar Lindt', channel: 'Email', fullText: 'Hi Omar, the footer is ready.', sourceMessageId: 'asks-1', workspace: 'northwind' });
    expect(await waiting(linked)).toEqual(byTheReader);

    // A card comes only with a question, and knows the draft in its message.
    const facts = (d: Dusk) => Object.fromEntries(cards(d).map(({ threadId, kind, metadata: m }) =>
      [threadId, [kind, m.draftId, m.draftContact, m.draftChannel, m.draftBody]]));
    expect(Object.keys(facts(read)).sort()).toEqual(['asks', 'two-things']);
    const asks = byTheReader.find((item) => item.threadId === 'asks')!;
    expect(facts(read).asks).toEqual(['outbound_draft', asks.id, 'Omar Lindt', 'Email', 'Hi Omar, the footer is ready.']);
    expect(facts(linked)).toEqual(facts(read));
  });

  it('waits the same on another machine, under its own name for the thread', async () => {
    const studio = await anotherMachine();
    for (const one of threads) studio.hold(...one);
    const d = await dusk(studio);
    await vi.waitFor(async () => expect((await waiting(d)).map((item) => item.threadId).sort()).toEqual(WAIT.map((id) => `@studio/${id}`)), { timeout: 5000 });
    const [asks] = (await waiting(d)).filter((item) => item.threadId === '@studio/asks');
    expect(asks).toMatchObject({ contact: 'Omar Lindt', channel: 'Email', threadLink: 't3-thread://v2/studio/asks' });
    expect(cards(d).map((card) => card.threadId).sort()).toEqual(['@studio/asks', '@studio/two-things']);
    expect(cards(d).find((card) => card.threadId === '@studio/asks')?.metadata).toMatchObject({ draftId: asks.id });
  });

  it('is one of its own on every machine, also when two threads and their words are the same', async () => {
    const [studio, laptop] = [await anotherMachine(), await anotherMachine('laptop', 'Laptop')];
    for (const machine of [studio, laptop]) machine.hold(...thread('header', 'Header', ['assistant', HELLO]));
    const dbPath = database();
    pair(dbPath, { local: laptop });
    const d = await dusk(studio, dbPath);
    await vi.waitFor(async () => expect((await waiting(d)).map((item) => item.threadId).sort()).toEqual(['@laptop/header', '@studio/header']), { timeout: 5000 });
    expect(new Set((await waiting(d)).map((item) => item.id)).size).toBe(2);
  });

  it('shows once its message is finished, and not when its run waits in the queue or was taken back', async () => {
    const studio = await anotherMachine();
    const [row, messages] = thread('header', 'Header');
    const running = { ...row, status: 'running', activeRunId: 'run-1' };
    studio.hold(running, messages);
    const d = await dusk(studio);
    await vi.waitFor(() => expect(studio.state.subscribed).toEqual(['header']), { timeout: 5000 });
    const says = (id: string, text: string, minute: number, more: object = {}) =>
      studio.live('header', 'message.updated', { ...said(id, 'assistant', text, minute), runId: 'run-1', ...more });
    /** Everything sent before it is through once this shows. */
    const through = async (title: string) => {
      studio.hold({ ...running, title }, messages);
      studio.send(studio.updated(studio.rows.get('header')!));
      await d.shows(title);
    };

    says('m1', HELLO, 1, { streaming: true });
    await through('Half a message');
    expect(await words(d)).toEqual([]);
    says('m1', `${HELLO}\n\nMore on that later.`, 1);
    await shows(d, 'Dana Reyes: Hi Dana, the new header is live.\n\nMore on that later.');

    says('m2', draft('Omar Lindt', 'Hi Omar, the header is live.'), 2, { runId: 'run-2' });
    await shows(d, 'Dana Reyes: Hi Dana, the new header is live.\n\nMore on that later.', 'Omar Lindt: Hi Omar, the header is live.');
    studio.live('header', 'run.updated', { id: 'run-3', status: 'rolled_back', userMessageId: 'u3', startedAt: at(3) });
    says('m3', draft('Lee Park', 'Hi Lee, the header is live.'), 3, { runId: 'run-3' });
    await through('Taken back');
    expect(await words(d)).toHaveLength(2);
  });

  it('moves to the context its thread belongs to when the contexts change', async () => {
    const studio = await anotherMachine();
    studio.hold(...thread('header', 'Northwind header', ['assistant', HELLO]));
    const d = await dusk(studio, database(), contexts('Southwind'));
    await shows(d, 'Dana Reyes: Hi Dana, the new header is live.');
    const [before] = await waiting(d);
    expect(before.workspace).toBe('other');
    await d.close();
    const next = await dusk(studio, d.dbPath, contexts('Northwind'));
    await vi.waitFor(async () => expect(await waiting(next)).toMatchObject([{ id: before.id, workspace: 'northwind' }]), { timeout: 5000 });
  });
});

describe('A draft in a thread that an agent opened', () => {
  const ID = 'thread:mcp:worker:0';
  /** The thread as T3 holds it. The agent of another one begins it, and then everybody says something. */
  const byAgent = (title: string, ...says: Says[]): [Listed, Said[]] => {
    const [row, [first, ...rest]] = thread(ID, title, ...says);
    const wrote = says.findLastIndex(([role]) => role === 'user') + 1;
    return [{ ...row, createdBy: 'agent', creationSource: 'mcp', latestUserAuthoredMessageAt: wrote ? at(wrote) : null },
      [{ ...first, createdBy: 'agent', senderThreadId: 'lead' }, ...rest]];
  };
  const TO_OMAR = draft('Omar Lindt', 'Hi Omar, the header is live.');

  it('is for the person from their first word there on, whether the history reader read the thread or T3\'s own connection', async () => {
    const history = ownHistory();
    const studio = await anotherMachine();
    const [read, linked] = [await dusk(null, database(), history.config), await dusk(studio)];
    const holds = async ([row, messages]: [Listed, Said[]], ...requests: object[]) => {
      history.hold(row, messages);
      await read.sync.syncNow();
      studio.hold({ ...row, pendingRuntimeRequest: requests[0] ?? null }, messages, requests);
      studio.send(studio.updated(studio.rows.get(ID)!));
      await linked.shows(row.title);
    };

    // T3 waits for a yes there, which is for a person, whosever the thread is.
    const approval = { id: 'approval', kind: 'permission', status: 'pending', createdAt: at(1) };
    await holds(byAgent('T3 waits', ['assistant', HELLO]), approval);
    await vi.waitFor(() => expect(studio.state.subscribed).toEqual([ID]), { timeout: 5000 });
    await holds(byAgent('T3 still waits', ['assistant', HELLO]), approval);
    expect([await words(read), await words(linked)]).toEqual([[], []]);

    await holds(byAgent('Header', ['assistant', HELLO], ['user', 'Omar needs one too.'], ['assistant', TO_OMAR]));
    for (const d of [read, linked]) await shows(d, 'Omar Lindt: Hi Omar, the header is live.');
  });

  it('is not for the person from before that, also while what they wrote waits in T3\'s queue', async () => {
    const studio = await anotherMachine();
    const [row, messages] = byAgent('Header', ['assistant', HELLO], ['user', 'Omar needs one too.']);
    const running = { ...row, status: 'running', activeRunId: 'run-1', latestRunId: 'run-1' };
    const [first, before, wrote] = messages;
    studio.state.runs.set(ID, [{ id: 'run-1', status: 'running', startedAt: at(0) }, { id: 'run-2', status: 'queued', startedAt: null, userMessageId: wrote.id }]);
    studio.hold(running, [{ ...first, runId: 'run-1' }, { ...before, runId: 'run-1' }, { ...wrote, runId: 'run-2' }]);
    const d = await dusk(studio);
    await vi.waitFor(() => expect(studio.state.subscribed).toEqual([ID]), { timeout: 5000 });
    studio.send(studio.updated({ ...running, title: 'Still the header' }));
    await d.shows('Still the header');
    expect(await words(d)).toEqual([]);
    studio.live(ID, 'message.updated', { ...said('next', 'assistant', TO_OMAR, 3), runId: 'run-1' });
    await shows(d, 'Omar Lindt: Hi Omar, the header is live.');
  });
});

describe('Two drafts for one person in one message', () => {
  const WHICH = ASKS('Which one shall I send?');
  const OPTIONS = ['Hi Dana, shall we meet on Monday?', 'Hi Dana, does Monday suit you?'];
  const options = thread('options', 'Options',
    ['assistant', `${draft('Dana Reyes', 'Hi Dana, an older one.')}\n\n${WHICH}`],
    ['assistant', `Two ways to say it.\n\n${OPTIONS.map((one) => draft('Dana Reyes', one)).join('\n\n')}\n\n${WHICH}`]);
  /** The drafts that wait, in the order of the page. */
  const listed = async (d: Dusk) => ((await d.call('GET', '/snapshot')).body.comms as CommsItem[]).filter((item) => item.state === 'pending_review');
  const start = async (way: 'link' | 'reader') => {
    const history = ownHistory();
    const studio = await anotherMachine();
    for (const t3 of [history, studio]) t3.hold(...options);
    const d = await here(studio, way === 'reader' ? history.config : {});
    // The reader's drafts can be there before the connection, over which a note goes out.
    await vi.waitFor(async () => {
      expect((await d.feed()).environments[0].status).toBe('online');
      expect(await listed(d)).toHaveLength(2);
    }, { timeout: 5000 });
    return { d, studio };
  };

  for (const way of ['link', 'reader'] as const) {
    it(`wait side by side as they were written, on one card, in a thread that the ${way} read`, async () => {
      const { d, studio } = await start(way);
      const both = await listed(d);
      expect(both.map((item) => item.fullText)).toEqual(OPTIONS);
      const ids = both.map((item) => item.id);
      const [person] = (await d.call('GET', '/snapshot')).body.people as CommsPerson[];
      expect(person.conversations.map(({ itemId }) => itemId)).toEqual(ids);
      const [card] = cards(d);
      expect(card.metadata).toMatchObject({ draftIds: ids, draftId: ids[0], draftBody: OPTIONS[0] });

      // The card asks about both, so it stays as long as one of them waits.
      expect(await d.call('POST', `/comms/${ids[1]}/action`, { action: 'approved_sent' })).toMatchObject({ status: 200 });
      expect(studio.state.answers).toHaveLength(1);
      expect((await listed(d)).map((item) => item.fullText)).toEqual([OPTIONS[0]]);
      expect(cards(d).map((one) => one.id)).toEqual([card.id]);
      await d.call('POST', `/comms/${ids[0]}/action`, { action: 'archive' });
      expect([await listed(d), cards(d)]).toEqual([[], []]);
    });
  }

  it('are not confirmed by the button of the whole card, which names none of them', async () => {
    const { d, studio } = await start('link');
    const [card] = cards(d);
    expect(await d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Confirmed sent.', confirmSent: true })).toMatchObject({
      status: 409, body: { error: 'This card has more than one draft. Confirm each of them by itself.', dispatchFailedBeforeDelivery: true } });
    expect(studio.state.answers).toEqual([]);
  });

  it('close and come back with their card', async () => {
    const { d } = await start('link');
    const [card] = cards(d);
    for (const [status, left] of [['done', 0], ['open', 2]] as const) {
      expect(await d.call('POST', `/cards/${encodeURIComponent(card.id)}/status`, { status })).toMatchObject({ status: 200 });
      expect(await listed(d)).toHaveLength(left);
    }
  });

  it('are both done once the agent is, after an answer to their card', async () => {
    const { d, studio } = await start('link');
    const [card] = cards(d);
    expect(await d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Neither, I will call them.' })).toMatchObject({ status: 200 });
    expect(await listed(d)).toHaveLength(2);
    const [row, messages] = options;
    studio.hold(row, [...messages, said('options-3', 'user', studio.state.answers[0], 3), said('options-4', 'assistant', DONE, 4)]);
    studio.send(studio.updated(studio.rows.get('options')!));
    await vi.waitFor(async () => expect(await listed(d)).toEqual([]), { timeout: 5000 });
  });
});

describe('A card with two drafts', () => {
  const [PHOTOS, PRICES] = ['photo', 'price'].map((what) => ({ Dana: `Hi Dana, about the ${what}.`, Omar: `Hi Omar, about the ${what}.` }));
  const drafts = ({ Dana, Omar }: { Dana?: string; Omar?: string }) =>
    [Dana && draft('Dana Reyes', Dana), Omar && draft('Omar Lindt', Omar)].filter(Boolean).join('\n\n');
  const INSTEAD = `Use these instead.\n\n${drafts(PRICES)}`;
  for (const [way, start] of ways) {
    it.each([
      ['closes once a newer message replaces both', 'Send both', [INSTEAD], 'done'],
      ['closes once newer messages replace one after the other', 'Send both',
        [{ Dana: PRICES.Dana }, { Omar: PRICES.Omar }].map((one) => `Use this one instead.\n\n${drafts(one)}`), 'done'],
      ['closes once one is put away and a newer message replaces the other', 'Send both', [`Use this one instead.\n\n${drafts({ Omar: PRICES.Omar })}`], 'done'],
      ['closes when it asks about each of them, and a newer message replaces both', '1. Send it to Dana 2. Send it to Omar', [INSTEAD], 'done'],
      ['stays when it asks for something else as well', '1. Send both 2. Pick a photo', [INSTEAD], 'open'],
    ])(`%s, as ${way} sees it`, async (what, ask, newer, status) => {
      const { d, goesOn } = await start(['assistant', asking(drafts(PHOTOS), ask)]);
      const left: { Dana?: string; Omar?: string } = { ...PHOTOS };
      const wait = () => vi.waitFor(async () => expect((await waiting(d)).map((item) => item.fullText).sort()).toEqual(Object.values(left).sort()), { timeout: 5000 });
      await wait();
      const [card] = cards(d);
      if (what.includes('put away')) {
        const danas = (await waiting(d)).find((item) => item.contact === 'Dana Reyes')!;
        expect(await d.call('POST', `/comms/${danas.id}/action`, { action: 'archive' })).toMatchObject({ status: 200 });
        delete left.Dana;
      }
      for (const [n, text] of newer.entries()) {
        expect(d.store.getCardById(card.id)?.status).toBe('open');
        await goesOn(...newer.slice(0, n + 1).map((one): Says => ['assistant', one]));
        for (const who of ['Dana', 'Omar'] as const) if (text.includes(PRICES[who])) left[who] = PRICES[who];
        await wait();
      }
      expect(d.store.getCardById(card.id)?.status).toBe(status);
    });
  }
});

describe('The drafts of a very long message', () => {
  const HOLE = '...[truncated]...';
  const plan = (who: string, count: number) => Array.from({ length: count }, (_, n) => `${who}, this is point ${n + 1} of the plan.`).join('\n');
  const [DANAS, OMARS, MIRAS] = [plan('Dana', 50), 'Hi Omar, the same for you.', plan('Mira', 380)];
  /** What is left of it without its middle begins in Dana's draft and goes on in Mira's. All of Omar's and Mira's name are gone. */
  const LONG = [
    'The report of the week. '.repeat(395), draft('Dana Reyes', DANAS), draft('Omar Lindt', OMARS), draft('Mira Vale', MIRAS), ASKS('Send all three'),
  ].join('\n\n');
  const read = (text: string) => extractDraftBlocks(text).map((d) => [d.contact, d.body]);

  it('hold no words of anybody else when its middle is missing', () => {
    expect(read(LONG)).toEqual([['Dana Reyes', DANAS], ['Omar Lindt', OMARS], ['Mira Vale', MIRAS]]);
    const [[who, words], ...others] = read(asCollectedText(LONG));
    const start = beforeCut(words)!;
    expect([who, words, others]).toEqual(['Dana Reyes', `${DANAS.slice(0, start.length)}\n${HOLE}`, []]);
    expect(start.length).toBeGreaterThan(300);
  });

  const [NAME, HI] = ['**Draft for Dana Reyes, WhatsApp**', 'Hi Dana, see the **Draft for the header**.'];
  it.each([
    ['right under it', `${NAME}\n${draft('Omar Lindt', OMARS)}`, []],
    ['some lines under it', `${NAME}\n\n\n${draft('Omar Lindt', OMARS)}`, []],
    ['in a list', `1. ${NAME}\n\n${HI}\n\n2. ${draft('Omar Lindt', OMARS)}`, [['Dana Reyes', HI]]],
    ['behind other words', `For Dana: ${NAME}\n\n${HI}\nAnd for Omar: ${draft('Omar Lindt', OMARS)}`, [['Dana Reyes', HI]]],
  ])('hold nothing of the next one, whose name stands %s', (_where, text, own) =>
    expect(read(text)).toEqual([...own, ['Omar Lindt', OMARS]]));

  it.each([
    ['right under a name', `**Draft for Dana Reyes, WhatsApp**\n\n${HOLE}\nThe end for Mira.\n\n${ASKS('Send both')}`, [['Dana Reyes', HOLE]]],
    ['before the lines that close it', `${HELLO}\n${HOLE}\n${ASKS('Send it')}`, [['Dana Reyes', `Hi Dana, the new header is live.\n${HOLE}`]]],
    ['before another draft', `${HELLO}\n${HOLE}\nThe end for Mira.\n\n${draft('Omar Lindt', OMARS)}`,
      [['Dana Reyes', `Hi Dana, the new header is live.\n${HOLE}`], ['Omar Lindt', OMARS]]],
    ['before all of them', `The report.\n${HOLE}\nThe end for Mira.\n\n${draft('Omar Lindt', OMARS)}`, [['Omar Lindt', OMARS]]],
  ])('end where the text does, with a hole %s', (_where, text, drafts) => expect(read(text)).toEqual(drafts));

  const ALL = [`Dana Reyes: ${DANAS}`, `Mira Vale: ${MIRAS}`, `Omar Lindt: ${OMARS}`];
  /** The query that reads such a message once more. */
  const AGAIN = 'substr(text, instr(text';
  const coverage = async (d: Dusk) => (await d.call('GET', '/snapshot')).body.t3Coverage;
  /** This computer, whose history the reader reads or not, with a thread that says this. */
  const start = async (way: 'link' | 'reader', ...says: Says[]) => {
    const history = ownHistory();
    const studio = await anotherMachine();
    for (const t3 of [history, studio]) t3.hold(...thread('plan', 'Plan', ...says));
    if (way === 'reader') history.breaks(AGAIN);
    const d = await here(studio, way === 'reader' ? history.config : {});
    await vi.waitFor(async () => expect((await d.feed()).environments[0].status).toBe('online'), { timeout: 5000 });
    return { d, history, studio, works: async () => { history.works(); await check(d); } };
  };

  for (const way of ['link', 'reader'] as const) {
    it(`wait with all their words, on one card, in a thread that the ${way} read`, async () => {
      const { d, studio, works } = await start(way, ['assistant', LONG]);
      await works();
      await vi.waitFor(async () => expect((await words(d)).sort()).toEqual(ALL), { timeout: 5000 });
      const ids = ['Dana Reyes', 'Omar Lindt', 'Mira Vale'].map((who) => d.store.threadDrafts('plan').find((one) => one.contact === who)!.id);
      expect(cards(d).map((card) => card.metadata)).toMatchObject([{ draftIds: ids, draftId: ids[0], draftBody: DANAS }]);
      expect((await coverage(d))?.draftsUnread).toBeUndefined();
      for (const id of ids) expect(await d.call('POST', `/comms/${id}/action`, { action: 'approved_sent' })).toMatchObject({ status: 200 });
      expect(studio.state.answers).toHaveLength(3);
      expect([await words(d), cards(d)]).toEqual([[], []]);
    });
  }

  it('can be confirmed on its card however long the one that it has is', async () => {
    const longest = 'Hi Dana, again.\n'.repeat(6_250).trim();
    const { d, studio, works } = await start('reader', ['assistant', asking(draft('Dana Reyes', longest), 'Send it')]);
    await works();
    const [{ id, metadata }] = cards(d);
    expect(metadata.draftBody).toBe(longest);
    // The page sends the words along, so that nobody confirms others than they read.
    const press = (words: unknown) => d.call('POST', `/cards/${encodeURIComponent(id)}/reply`,
      { message: 'Confirmed sent.', confirmSent: true, expectedDraftId: metadata.draftId, expectedDraftBody: words });
    expect(await press(longest.replace('again', 'once'))).toMatchObject({ status: 409 });
    expect(await press(metadata.draftBody)).toMatchObject({ status: 200 });
    expect(studio.state.answers).toHaveLength(1);
    expect([await words(d), cards(d)]).toEqual([[], []]);
  });

  it('are all that is kept of its middle when it asks nothing, and each can be confirmed or changed', async () => {
    const quiet = LONG.slice(0, LONG.indexOf('NEEDS YOU'));
    const { text, drafts } = markOf(said('plan-1', 'assistant', quiet, 1));
    expect([text, drafts!.map((d) => d.body)]).toEqual([asCollectedText(quiet), [DANAS, OMARS, MIRAS]]);
    const { d, studio } = await start('link', ['assistant', quiet]);
    await vi.waitFor(async () => expect((await words(d)).sort()).toEqual(ALL), { timeout: 5000 });
    const idOf = (who: string) => d.store.threadDrafts('plan').find((one) => one.contact === who)!.id;
    expect(await d.call('POST', `/comms/${idOf('Omar Lindt')}/action`, { action: 'approved_sent' })).toMatchObject({ status: 200 });
    expect(await d.call('POST', `/comms/${idOf('Mira Vale')}/action`, { action: 'request_revision', revisionNote: 'Say Tuesday' })).toMatchObject({ status: 200 });
    expect(studio.state.answers).toHaveLength(2);
  });

  it('show how far they are known, and are neither confirmed nor changed, until the reader reads the message whole', async () => {
    const { d, studio, works } = await start('reader', ['assistant', LONG]);
    const [[, beginning]] = read(asCollectedText(LONG));
    expect(await words(d)).toEqual([`Dana Reyes: ${beginning}`]);
    expect(await coverage(d)).toMatchObject({ incomplete: true, draftsUnread: 1 });
    const [{ id, preview }] = await waiting(d);
    expect(preview).toBe(DANAS.slice(0, 220));
    const [card] = cards(d);
    const no = { status: 409, body: { error: expect.stringMatching(/^Only the beginning of this draft is here/), dispatchFailedBeforeDelivery: true } };
    expect(await d.call('POST', `/comms/${id}/action`, { action: 'approved_sent' })).toMatchObject(no);
    expect(await d.call('POST', `/comms/${id}/action`, { action: 'request_revision', revisionNote: 'Say Tuesday' })).toMatchObject(no);
    expect(await d.call('POST', `/cards/${encodeURIComponent(card.id)}/reply`, { message: 'Confirmed sent.', confirmSent: true })).toMatchObject(no);
    expect(studio.state.answers).toEqual([]);

    await works();
    expect((await words(d)).sort()).toEqual(ALL);
    expect((await waiting(d)).find((one) => one.contact === 'Dana Reyes')).toMatchObject({ id, fullText: DANAS });
    expect(cards(d)).toMatchObject([{ id: card.id, metadata: { draftId: id, draftBody: DANAS } }]);
    expect((await coverage(d))?.draftsUnread).toBeUndefined();
  });

  it('are read again only once their message changes', async () => {
    const { d, history, works } = await start('reader', ['assistant', LONG]);
    await works();
    expect((await words(d)).sort()).toEqual(ALL);
    history.breaks(AGAIN);
    history.hold(...thread('plan', 'Plan', ['assistant', LONG], ['assistant', 'Still at it.']));
    await check(d);
    expect((await words(d)).sort()).toEqual(ALL);
    history.hold(...thread('plan', 'Plan', ['assistant', LONG.replace(OMARS, 'Hi Omar, another one for you.')]));
    await check(d);
    expect(await coverage(d)).toMatchObject({ draftsUnread: 1 });
    await works();
    expect((await words(d)).sort()).toEqual(ALL.with(2, 'Omar Lindt: Hi Omar, another one for you.'));
  });

  /** Like that message, with one more draft for Omar at its end, which shows also without its middle. */
  const TWICE = LONG.replace(ASKS('Send all three'), `${draft('Omar Lindt', 'Hi Omar, and one more thing.')}\n\n${ASKS('Send all four')}`);
  const FOUR = [ALL[0], ALL[1], 'Omar Lindt: Hi Omar, and one more thing.', ALL[2]];
  it.each<[string, Says[], Says[], string[], number?]>([
    ['another one for the same person in their message', [['assistant', TWICE]], [], FOUR],
    ['that when a person wrote while their agent was still at it', [['assistant', TWICE], ['user', 'Please add the prices.']], [], FOUR, 5],
    ['a newer one for the same person about something else', [['assistant', LONG]], [['assistant', draft('Omar Lindt', 'Hi Omar, about the photo.')]],
      [ALL[0], ALL[1], 'Omar Lindt: Hi Omar, about the photo.', ALL[2]]],
  ])('wait beside %s, also when their message cannot be read whole after a restart', async (_what, says, more, all, finished = 1) => {
    const history = ownHistory();
    const hold = (...now: Says[]) => {
      const [row, messages] = thread('plan', 'Plan', ...now);
      history.hold(row, messages.map((one) => (one.id === 'plan-1' ? { ...one, updatedAt: at(finished) } : one)));
    };
    hold(...says);
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow();
    expect((await words(d)).sort()).toEqual(more.length ? ALL : all);
    await d.close();

    hold(...says, ...more);
    history.breaks(AGAIN);
    const next = await dusk(null, d.dbPath, history.config);
    await next.sync.syncNow();
    expect(await coverage(next)).toMatchObject({ draftsUnread: 1 });
    expect((await words(next)).sort()).toEqual(all);
    history.works();
    await next.sync.syncNow();
    expect((await words(next)).sort()).toEqual(all);
  });

  it('keep their card beside a newer draft as long as others may be in the part that is missing', async () => {
    const one = [draft('Dana Reyes', plan('Dana', 700)), ASKS('Send it')].join('\n\n');
    const { d, works } = await start('reader', ['assistant', one], ['assistant', `Use this one instead.\n\n${HELLO}`]);
    expect(await words(d)).toEqual(['Dana Reyes: Hi Dana, the new header is live.']);
    expect(cards(d)).toHaveLength(1);
    await works();
    expect(await words(d)).toEqual(['Dana Reyes: Hi Dana, the new header is live.']);
    expect(cards(d)).toEqual([]);
  });

  it('are found, each once, also when the reader masks the ID of every message like that of the others', async () => {
    const history = ownHistory();
    const reader = vi.mocked(adapter.runReader);
    const read = reader.getMockImplementation()!;
    reader.mockImplementation(async (...asked) => {
      const answer = await read(...asked);
      return { ...answer, stdout: answer.stdout.replace(/"plan-\d+"/g, '"[masked:high-entropy]"') };
    });
    const better = `${draft('Mira Vale', 'Mira, the plan is off.')}\n\n${ASKS('Send all three')}`;
    history.hold(...thread('plan', 'Plan', ['assistant', LONG], ['assistant', LONG.replaceAll('Omar', 'Lee')], ['assistant', better]));
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow();
    expect((await coverage(d))?.draftsUnread).toBeUndefined();
    // The newest for each of them, since every message asks the same.
    expect((await words(d)).sort()).toEqual([ALL[0], 'Lee Lindt: Hi Lee, the same for you.', 'Mira Vale: Mira, the plan is off.', ALL[2]]);
  });

  it('keep their name and the most that was ever read of them', () => {
    const [[whole], [longer], [shorter]] = [LONG, asCollectedText(LONG), `${LONG.slice(0, 9_700)}\n${HOLE}`].map((text) => extractDraftBlocks(text));
    for (const [first, then, most] of [[whole, longer, whole], [longer, whole, whole], [shorter, longer, longer], [longer, shorter, longer]]) {
      const [{ id, words: fullText }] = draftNames('plan')('one', [first]);
      const row = { id, sourceMessageId: 'one', contact: 'Dana Reyes', channel: 'WhatsApp', fullText, state: 'pending_review' as const };
      expect(draftNames('plan', () => [row])('one', [then])).toEqual([{ id, words: most.body, isClosed: false }]);
      // Another message or another person is another draft.
      expect(draftNames('plan', () => [row])('two', [then])[0].id).not.toBe(id);
      expect(draftNames('plan', () => [row])('one', [{ ...then, contact: 'Mira Vale' }])[0].id).not.toBe(id);
    }
  });

  it('lose the words of somebody else that an older version took for theirs, and go when they had none of their own', () => {
    const dbPath = database();
    const older = new Store(dbPath);
    const HI_DANA = 'Hi Dana, this is point 1.';
    const OMARS_OWN = draft('Omar Lindt', OMARS);
    for (const [id, stored] of [`${HI_DANA}\n${HOLE}\nMira, this is point 380 of the plan.`, `${HI_DANA}\n\n2. ${OMARS_OWN}`, OMARS_OWN].entries()) {
      older.upsertCommsItem({ id: `draft_${id}`, workspace: 'other', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review',
        sourceMessageId: 'one', contact: 'Dana Reyes', subject: '', preview: stored, fullText: stored, sourceFile: null,
        threadId: 'plan', threadLink: null, createdAt: at(1), updatedAt: at(1) });
    }
    older.db.close();
    const now = new Store(dbPath);
    onTestFinished(() => now.db.close());
    expect([0, 1, 2].map((id) => now.getCommsById(`draft_${id}`))).toMatchObject([
      { state: 'pending_review', fullText: `${HI_DANA}\n${HOLE}`, preview: HI_DANA },
      { state: 'pending_review', fullText: HI_DANA, preview: HI_DANA },
      { state: 'archived' },
    ]);
  });
});

describe('The thread of a draft', () => {
  it('is listed once in the panel about the person, whichever way it was read', async () => {
    const history = ownHistory();
    const studio = await anotherMachine();
    for (const one of [thread('header', 'Header', ['assistant', HELLO]),
      thread('photo', 'The photo for Dana Reyes', ['assistant', draft('Dana Reyes', 'Hi Dana, here is the photo.')])]) {
      studio.hold(...one);
      history.hold(...one);
    }
    for (const start of [() => dusk(studio), () => here(studio), () => here(studio, history.config)]) {
      const d = await start();
      await vi.waitFor(async () => expect(await words(d)).toHaveLength(2), { timeout: 5000 });
      await vi.waitFor(async () => {
        const { body } = await d.call('GET', `/comms/people/${encodeURIComponent((await waiting(d))[0].id)}/about`);
        expect(body.work.map(({ kind, title }: { kind: string; title: string }) => [kind, title]).sort())
          .toEqual([['thread', 'Header'], ['thread', 'The photo for Dana Reyes']]);
      }, { timeout: 5000 });
      await d.close();
    }
  });

  it('takes no note once its title is one that the settings leave out', async () => {
    const studio = await anotherMachine();
    const [row, messages] = thread('header', 'Header', ['assistant', HELLO]);
    studio.hold(row, messages);
    const d = await dusk(studio, database(), { excludeThreadTitlePatterns: ['^private'] });
    await shows(d, 'Dana Reyes: Hi Dana, the new header is live.');
    const [{ id }] = await waiting(d);
    studio.hold({ ...row, title: 'Private: header' }, messages);
    studio.send(studio.updated(studio.rows.get('header')!));
    await vi.waitFor(async () => expect(await d.threads()).toEqual([]), { timeout: 5000 });
    for (const press of [{ action: 'approved_sent' }, { action: 'request_revision', revisionNote: 'Say Tuesday' }]) {
      expect(await d.call('POST', `/comms/${id}/action`, press)).toMatchObject({ status: 403, body: { error: 'Thread is excluded by policy' } });
    }
    expect(studio.state.answers).toEqual([]);
  });
});

describe('One draft', () => {
  // The threads change hands at every check that finds the reader another way than before.
  beforeEach(() => { READER_BOUNDS.handOverMs = 0; });
  const link = (address: string) => draft('Dana Reyes', `Hi Dana, here it is: ${address}\n\nShall we talk on Monday?`);
  const LINK = 'https://files.example.com/share/header-photo?key=8f3a1c5e7b9d2046';

  for (const first of ['works', 'breaks'] as const) {
    it(`stays one row with its whole link while the reader, which masks it, stops and comes back, when it ${first} at first`, async () => {
      const history = ownHistory();
      const studio = await anotherMachine();
      const [row, masked] = thread('photo', 'Photo', ['assistant', `${link('[masked:url]')}\n\n${ASKS('Send it')}`]);
      const [, whole] = thread('photo', 'Photo', ['assistant', `${link(LINK)}\n\n${ASKS('Send it')}`]);
      history.hold(row, masked);
      studio.hold(row, whole);
      history[first]();
      const d = await here(studio, history.config);
      await shows(d, `Dana Reyes: Hi Dana, here it is: ${first === 'works' ? '[masked:url]' : LINK}\n\nShall we talk on Monday?`);
      const [before] = await waiting(d);
      for (const turn of first === 'works' ? ['breaks', 'works', 'breaks'] as const : ['works', 'breaks', 'works'] as const) {
        history[turn]();
        await check(d);
        await shows(d, `Dana Reyes: Hi Dana, here it is: ${LINK}\n\nShall we talk on Monday?`);
        expect((await waiting(d)).map((item) => item.id)).toEqual([before.id]);
        // Its card finds it by its ID, whichever way that was read.
        expect(cards(d).map((card) => card.metadata.draftId)).toEqual([before.id]);
      }
    });
  }

  for (const off of [false, true]) {
    it(`keeps its row when the machine turns out to be this computer${off ? ' while it is turned off' : ''}`, async () => {
      const studio = await anotherMachine();
      studio.hold(...thread('header', 'Header', ['assistant', `${HELLO}\n\n${ASKS('Send it')}`]));
      const first = await dusk(studio);
      await shows(first, 'Dana Reyes: Hi Dana, the new header is live.');
      const [before] = await waiting(first);
      expect(before.threadId).toBe('@studio/header');
      if (off) await first.call('PATCH', '/environments/studio', { enabled: false });
      await first.close();
      const next = await dusk(null, first.dbPath, { t3EnvironmentId: 'studio' });
      await check(next);
      if (off) await next.call('PATCH', '/environments/studio', { enabled: true });
      await next.shows('Header');
      await check(next);
      expect(await waiting(next)).toMatchObject([{ id: before.id, threadId: 'header', fullText: 'Hi Dana, the new header is live.' }]);
      expect(cards(next).map((card) => [card.threadId, card.metadata.draftId])).toEqual([['header', before.id]]);
    });
  }

  it('is the same with its whole link when the reader brings it masked, after this computer was taken out meanwhile', async () => {
    const history = ownHistory();
    const studio = await anotherMachine();
    const [row, masked] = thread('photo', 'Photo', ['assistant', link('[masked:url]')]);
    const [, whole] = thread('photo', 'Photo', ['assistant', link(LINK)]);
    history.hold(row, masked);
    studio.hold(row, whole);
    history.breaks();
    const d = await here(studio, history.config);
    await shows(d, `Dana Reyes: Hi Dana, here it is: ${LINK}\n\nShall we talk on Monday?`);
    const before = await waiting(d);
    expect((await d.call('DELETE', '/environments/studio')).status).toBe(200);
    expect(await words(d)).toEqual([]);
    history.works();
    await check(d);
    expect(await waiting(d)).toEqual(before);
  });

  /** This computer, whose link read the draft first. Now the reader reads it, and masks its link. The message asks this. */
  const nowMasked = async (question: string) => {
    const history = ownHistory();
    const studio = await anotherMachine();
    const first = (address: string): Says => ['assistant', `${link(address)}\n\n${ASKS(question)}`];
    studio.hold(...thread('photo', 'Photo', first(LINK)));
    history.hold(...thread('photo', 'Photo', first('[masked:url]')));
    history.breaks();
    const d = await here(studio, history.config);
    await shows(d, `Dana Reyes: Hi Dana, here it is: ${LINK}\n\nShall we talk on Monday?`);
    history.works();
    await check(d);
    const [card] = cards(d);
    expect(card).toMatchObject({ sourceRef: 't3:photo', metadata: { draftId: (await waiting(d))[0].id } });
    return { d, studio, card,
      goesOn: (...says: Says[]) => history.hold(...thread('photo', 'Photo', first('[masked:url]'), ...says)),
      answer: (index: number, overrideText: string) => d.call('POST', `/cards/${encodeURIComponent(card.id)}/decide`,
        { decisions: [{ index, choice: 'override', overrideText, expectedAsk: card.items[index].ask }] }) };
  };

  it('takes an answer to what else its message asks while the reader masks its link', async () => {
    const { studio, answer } = await nowMasked('1. Send it 2. Pick a photo');
    expect(await answer(1, 'The red one')).toMatchObject({ status: 200, body: { ok: true } });
    expect(studio.state.answers).toEqual([expect.stringContaining('The red one')]);
  });

  it('takes no answer to its question once a new version came, though the reader masks its link', async () => {
    const { d, studio, goesOn, answer } = await nowMasked('Send it');
    note(d, (await waiting(d))[0], 'Say Tuesday');
    goesOn(['user', 'Revise it: say Tuesday'], ['assistant', draft('Dana Reyes', 'Hi Dana, shall we talk on Tuesday?')]);
    expect(await answer(0, 'Not this week.')).toMatchObject({ status: 409,
      body: { error: 'This question changed or was closed meanwhile. Look at it again before you send.' } });
    expect(studio.state.answers).toEqual([]);
  });

  it('comes with the next look at its thread when it could not be stored at first', async () => {
    const studio = await anotherMachine();
    const [row, messages] = thread('header', 'Header', ['assistant', HELLO]);
    studio.hold(row, messages);
    const stores = vi.spyOn(Store.prototype, 'upsertCommsItem').mockImplementationOnce(() => { throw new Error('database is locked'); });
    const d = await dusk(studio);
    await vi.waitFor(() => expect(stores).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(await words(d)).toEqual([]);
    await check(d);
    await shows(d, 'Dana Reyes: Hi Dana, the new header is live.');
  });
});

const DANA = { contact: 'Dana Reyes', channel: 'WhatsApp' };
/** Short names, one that is also a word, and a channel of three letters. */
const WILL = { contact: 'Will van Ek', channel: 'SMS' };
const TEAM = { contact: 'The team', channel: 'the group chat' };
it.each([
  [true, 'Send it', DANA], [true, 'Approve the draft', DANA], [true, 'Is the text to Dana all right?', DANA], [true, 'OK for whatsapp?', DANA],
  [true, 'Is this fine for Will?', WILL], [true, 'Does Mr Ek get this one?', WILL], [true, 'Shall it go by SMS?', WILL],
  [false, 'Send me the logo', DANA], [false, 'Pick the menu for the evening', DANA], [false, 'Which photo should the header have?', DANA],
  [false, 'Which version of Node should the server run?', DANA], [false, 'What will the header say?', WILL],
  [false, 'Which van should the movers take?', WILL], [false, 'The logo or the photo?', TEAM],
])('says %s when asked whether a question is about a draft: %s (%o)', (about, question, draft) => {
  expect(asksAbout([draft])(question)).toBe(about);
});

describe('A draft that waits far back in its thread', () => {
  const PHOTO = draft('Dana Reyes', 'Hi Dana, about the photo.');
  const PRICE = draft('Dana Reyes', 'Hi Dana, about the price.');
  const NEWER = 'Dana Reyes: Hi Dana, about the price.';
  const BOTH = ['Dana Reyes: Hi Dana, about the photo.', NEWER];
  const long: Says[] = Array.from({ length: 600 }, (_, step) => ['assistant', `Still at it, step ${step}.`]);
  for (const [way, start] of ways) {
    it.each([
      ['stays beside a newer one that asks something else', asking(PHOTO, 'Send the photo'), [['assistant', asking(PRICE, 'Send the price')]], BOTH],
      ['stays beside a newer one when neither asks', PHOTO, [['assistant', PRICE]], BOTH],
      ['goes when the newer one asks the same', asking(PHOTO, 'Send it'), [['assistant', asking(PRICE, 'Send it')]], [NEWER]],
      ['goes when the agent says to use the newer one instead', PHOTO, [['assistant', `Use this one instead.\n\n${PRICE}`]], [NEWER]],
      ['goes with the first new one after the person wrote', PHOTO, [['user', 'Rather the price.'], ['assistant', PRICE]], [NEWER]],
      ['goes once the agent was done', PHOTO, [['assistant', DONE], ['assistant', PRICE]], [NEWER]],
    ] as [string, string, Says[], string[]][])(`%s, as ${way} sees it`, async (_what, first, says, left) => {
      const { d, goesOn } = await start(['assistant', first]);
      await shows(d, BOTH[0]);
      await goesOn(...long, ...says);
      await shows(d, ...left);
    });

    it(`goes with its card when the agent was asked to change it long ago, as ${way} sees it`, async () => {
      const { d, goesOn } = await start(['assistant', asking(PHOTO, 'Send it')]);
      await shows(d, BOTH[0]);
      note(d, (await waiting(d))[0], 'About the price');
      await goesOn(['user', 'Revise it: about the price'], ...long, ['assistant', PRICE]);
      await shows(d, NEWER);
      expect(cards(d)).toEqual([]);
    });

    it(`stays beside a newer one while the agent writes on in its message, as ${way} sees it`, async () => {
      const first: Says = ['assistant', PHOTO];
      const { d, goesOn } = await start(first);
      await shows(d, BOTH[0]);
      first[2] = true;
      await goesOn(['assistant', PRICE]);
      await shows(d, ...BOTH);
    });

    it(`stays beside a newer one when nobody knows that T3 got the request to change it, as ${way} sees it`, async () => {
      const { d, goesOn } = await start(['assistant', PHOTO]);
      await shows(d, BOTH[0]);
      note(d, (await waiting(d))[0], 'About the price', { told: false });
      await goesOn(...long, ['assistant', PRICE]);
      await shows(d, ...BOTH);
    });

    it(`goes once the agent is done with what the person asked for after a note about another one, as ${way} sees it`, async () => {
      const says: Says[] = [['user', 'The one for Dana is sent.'], ['user', 'Now the footer, please.'],
        ['assistant', draft('Omar Lindt', 'Hi Omar, the footer is ready.')]];
      const { d, goesOn } = await start(['assistant', PHOTO]);
      await shows(d, BOTH[0]);
      note(d, (await waiting(d))[0], null);
      await goesOn(...says);
      await shows(d, BOTH[0], 'Omar Lindt: Hi Omar, the footer is ready.');
      await goesOn(...says, ...long, ['assistant', DONE]);
      await shows(d);
    });
  }

  it('stays beside a newer one that comes while the history reader reads a thread of just as many messages as it takes', async () => {
    const history = ownHistory();
    const sixty: Says[] = [['assistant', PHOTO], ...long.slice(0, 58)];
    history.hold(...thread('header', 'Header', ...sixty));
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow();
    expect(await words(d)).toEqual([BOTH[0]]);
    history.hold(...thread('header', 'The header', ...sixty));
    const reader = vi.mocked(adapter.runReader);
    const read = reader.getMockImplementation()!;
    // The list of the threads was read before, and says sixty.
    reader.mockImplementation(async (...asked) => {
      if (asked[1].at(-1)!.includes('WITH ranked AS')) history.hold(...thread('header', 'The header', ...sixty, long[58], ['assistant', PRICE]));
      return read(...asked);
    });
    await d.sync.syncNow();
    expect(await words(d)).toEqual(BOTH);
  });

  it.each([
    ['stays beside a newer one when T3 has no step for its message, as for one from before it kept steps', '', BOTH],
    ['goes with the next one when the person went back to before its message', `('step-1', 'header', NULL, 1, 'assistant_message', 'rolled_back', '', '{"messageId":"header-1"}'),`, [NEWER]],
  ])('%s', async (_what, step, left) => {
    const history = ownHistory();
    const first: Says = ['assistant', PHOTO];
    history.hold(...thread('header', 'Header', first));
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow();
    expect(await words(d)).toEqual([BOTH[0]]);
    history.hold(...thread('header', 'Header', first, ['assistant', PRICE]));
    history.change(`INSERT INTO orchestration_v2_projection_turn_items VALUES ${step}
      ('step-2', 'header', NULL, 2, 'assistant_message', 'completed', '', '{"messageId":"header-2"}')`);
    await d.sync.syncNow();
    expect(await words(d)).toEqual(left);
  });

  it('stays beside a newer one when the person took the request to change it back in T3', async () => {
    const studio = await anotherMachine();
    const first: Says = ['assistant', PHOTO];
    studio.hold(...thread('header', 'Header', first));
    const d = await dusk(studio);
    await shows(d, BOTH[0]);
    note(d, (await waiting(d))[0], 'About the price');
    studio.state.runs.set('header', [{ id: 'run-2', status: 'rolled_back', userMessageId: 'header-2', startedAt: at(2) }]);
    studio.hold(...thread('header', 'Header', first, ['assistant', 'Still at it.'], ...long, ['assistant', PRICE]));
    studio.send(studio.updated(studio.rows.get('header')!));
    await shows(d, ...BOTH);
  });
});

describe('The drafts of a machine', () => {
  const two = [
    thread('header', 'Header', ['assistant', HELLO]),
    thread('footer', 'Footer', ['assistant', `${draft('Omar Lindt', 'Hi Omar, the footer is ready.')}\n\n${ASKS('Send it')}`]),
  ];
  const BOTH = ['Dana Reyes: Hi Dana, the new header is live.', 'Omar Lindt: Hi Omar, the footer is ready.'];
  /** The same threads, which T3 has not touched for a month. Nothing new is read out of those. */
  const old = two.map(([row, messages]): typeof two[number] => [{ ...row, updatedAt: new Date(Date.now() - 30 * 86_400_000).toISOString() }, messages]);
  const both = async (d: Dusk) => vi.waitFor(async () => expect((await words(d)).sort()).toEqual(BOTH), { timeout: 5000 });
  const turn = (d: Dusk, enabled: boolean) => d.call('PATCH', '/environments/studio', { enabled });

  it('leave Comms when it is turned off, and come back with it, except those a person put away', async () => {
    const studio = await anotherMachine();
    for (const one of two) studio.hold(...one);
    const d = await dusk(studio);
    await both(d);
    const before = await waiting(d);
    await turn(d, false);
    expect(await words(d)).toEqual([]);
    await turn(d, true);
    await both(d);
    expect(await waiting(d)).toEqual(before);

    const dana = before.find((item) => item.contact === 'Dana Reyes')!;
    expect((await d.call('POST', `/comms/${dana.id}/action`, { action: 'archive' })).status).toBe(200);
    await turn(d, false);
    await turn(d, true);
    await shows(d, 'Omar Lindt: Hi Omar, the footer is ready.');
    expect(d.store.getCommsById(dana.id)).toMatchObject({ state: 'archived' });
  });

  it('come back as they were in a thread that is old by then, and also when T3 no longer sends the message', async () => {
    const studio = await anotherMachine();
    for (const one of two) studio.hold(...one);
    const d = await dusk(studio);
    await both(d);
    const before = await waiting(d);
    await turn(d, false);
    const [header, said] = old[0];
    studio.hold({ ...header, title: 'Header, read again' }, said);
    studio.hold({ ...two[1][0], title: 'Footer, read again' }, []);
    await turn(d, true);
    for (const title of ['Header, read again', 'Footer, read again']) await d.shows(title);
    // Both threads are read again.
    await vi.waitFor(() => expect(studio.state.reads).toHaveLength(4), { timeout: 5000 });
    await check(d);
    expect(await waiting(d)).toEqual(before);
  });

  it('stay while it sleeps', async () => {
    const studio = await anotherMachine();
    for (const one of two) studio.hold(...one);
    const d = await dusk(studio);
    await both(d);
    studio.state.away = true;
    studio.drop();
    await vi.waitFor(async () => expect((await d.feed()).environments[0].status).not.toBe('online'), { timeout: 5000 });
    await check(d);
    expect((await words(d)).sort()).toEqual(BOTH);
  });

  it('leave Comms when it is taken out of Connections', async () => {
    const studio = await anotherMachine();
    for (const one of two) studio.hold(...one);
    const d = await dusk(studio);
    await both(d);
    expect((await d.call('DELETE', '/environments/studio')).status).toBe(200);
    expect(await words(d)).toEqual([]);
  });

  it('stay when this computer is taken out and its history reader reads them', async () => {
    const history = ownHistory();
    const studio = await anotherMachine();
    for (const one of two) { studio.hold(...one); history.hold(...one); }
    const d = await here(studio, history.config);
    await both(d);
    expect((await d.call('DELETE', '/environments/studio')).status).toBe(200);
    await check(d);
    expect((await words(d)).sort()).toEqual(BOTH);
  });

  it('leave when it is taken out right after its history reader stopped, and come back when that reads again', async () => {
    const history = ownHistory();
    const studio = await anotherMachine();
    for (const one of two) { studio.hold(...one); history.hold(...one); }
    const d = await here(studio, history.config);
    await both(d);
    const before = await waiting(d);
    history.breaks();
    await check(d);
    expect((await words(d)).sort()).toEqual(BOTH);
    expect((await d.call('DELETE', '/environments/studio')).status).toBe(200);
    expect(await words(d)).toEqual([]);
    await check(d);
    expect(await words(d)).toEqual([]);
    for (const one of old) history.hold(...one);
    history.works();
    await check(d);
    expect(await waiting(d)).toEqual(before);
  });

  it('stay when this computer is turned off and its history reader fails for a moment', async () => {
    const history = ownHistory();
    const studio = await anotherMachine();
    for (const one of two) { studio.hold(...one); history.hold(...one); }
    const d = await here(studio, history.config);
    await both(d);
    const before = await waiting(d);
    await turn(d, false);
    history.breaks();
    await check(d);
    expect(await waiting(d)).toEqual(before);
    READER_BOUNDS.handOverMs = 0;
    await check(d);
    expect(await words(d)).toEqual([]);
    history.works();
    await check(d);
    expect(await waiting(d)).toEqual(before);
  });

  it('are forgotten once it was off for three months', async () => {
    const studio = await anotherMachine();
    for (const one of two) studio.hold(...one);
    const d = await dusk(studio);
    await both(d);
    for (const [days, left] of [[80, 2], [100, 0]]) {
      await turn(d, false);
      expect(await words(d)).toEqual([]);
      d.store.db.prepare('UPDATE away_drafts SET away_since = ?').run(new Date(Date.now() - days * 86_400_000).toISOString());
      await d.sync.syncNow();
      for (const one of old) studio.hold(...one);
      await turn(d, true);
      expect([days, (await words(d)).length]).toEqual([days, left]);
    }
  });

  it('are back as soon as it is paired again, before its threads are read', async () => {
    const { t3DataDir } = ownHistory().config;
    const studio = await anotherMachine();
    for (const one of two) studio.hold(...one);
    writeFileSync(path.join(t3DataDir, 'server-runtime.json'), JSON.stringify({ port: Number(new URL(studio.origin).port) }));
    const d = await here(studio, { t3DataDir });
    await both(d);
    const before = await waiting(d);
    expect((await d.call('DELETE', '/environments/studio')).status).toBe(200);
    expect(await words(d)).toEqual([]);
    for (const one of old) studio.hold(...one);
    expect((await d.call('POST', '/environments/pair', { mode: 'direct', url: studio.origin, code: 'ABCD-EFGH-JKLM' })).status).toBe(200);
    expect(await waiting(d)).toEqual(before);
  });

  it('stay when T3 writes its ID only after the history reader read them', async () => {
    const history = ownHistory();
    for (const one of two) history.hold(...one);
    const dbPath = database();
    const itsId = path.join(history.config.t3DataDir, 'environment-id');
    rmSync(itsId);
    const first = await dusk(null, dbPath, { ...history.config, t3EnvironmentId: 'local' });
    await first.sync.syncNow();
    await both(first);
    expect((await waiting(first)).map((item) => item.threadLink).sort()).toEqual(['t3-thread://v2/local/footer', 't3-thread://v2/local/header']);
    await first.close();
    writeFileSync(itsId, 'studio');
    // Until then this computer is in Connections under a name that is no machine's.
    const seed = new Store(dbPath);
    new EnvironmentStore(seed.db, dbPath).pair({
      id: 'local', name: 'Studio', kind: 'desktop', preferredRoute: null, activeRoute: null, enabled: true, localFallback: true,
      linkOut: 'app', addedAt: at(0), t3Version: null, switchedAt: 0,
      routes: [{ kind: 'local', origin: 'http://127.0.0.1:9', latencyMs: null, mode: 'compatibility', health: 'unknown', successes: 0, checkedAt: null, lastSuccessAt: null }],
    }, 'local', null);
    seed.close();
    const next = await dusk(null, dbPath, history.config);
    expect((await next.feed()).environments).toMatchObject([{ environmentId: 'studio' }]);
    expect((await words(next)).sort()).toEqual(BOTH);
  });
});

describe('A thread that is hard to read', () => {
  /** A thread of another machine. Whenever something is said there, the link files its drafts. */
  const link = () => {
    const store = new Store(':memory:');
    onTestFinished(() => store.db.close());
    const drafts = new LinkedDrafts({ ...contexts('er$'), t3EnvironmentId: 'this-device' } as unknown as RuntimeConfig, store, () => true);
    const evidence = emptyEvidence();
    const takenBack = new Set<string>();
    let minute = 0;
    const says = (...all: Says[]) => {
      for (const [role, text] of all) noteMessage(evidence, said(`hard-${++minute}`, role, text, minute));
      drafts.look('studio', { row: { id: 'hard', title: 'Hard', createdBy: 'user', updatedAt: at(0) }, evidence, read: true, queue: new Set(), takenBack });
    };
    /** A person takes everything back that was said so far. */
    const takesAllBack = () => { for (const mark of evidence.marks) takenBack.add(mark.id); };
    const waits = () => store.threadDrafts('@studio/hard').filter((d) => d.state === 'pending_review').map((d) => d.fullText);
    return { says, takesAllBack, waits };
  };
  const times = <T>(count: number, make: (i: number) => T) => Array.from({ length: count }, (_, i) => make(i));
  /** Words that no two texts of a test have in the same order. */
  const names = (count: number, i: number) => times(count, (n) => `Name${(n * 7 + i) % 9973}`).join(' ');

  it.each<[string, () => unknown]>([
    ['answers with thousands of dots', () => link().says(...times(4, (i): Says[] =>
      [['assistant', `${HELLO}\n\n${ASKS(`Send number ${i}`)}`], ['user', `${'.'.repeat(23_000)} yes`]]).flat())],
    ['hundreds of drafts in each message', () => link().says(...times(15, (i): Says =>
      ['assistant', times(300, (n) => draft(`Guest ${n}`, `Number ${i} of ${n}`)).join('\n\n')]))],
    ['a long question in each message', () => link().says(...times(100, (i): Says =>
      ['assistant', `${draft(`Guest ${i}`, 'word '.repeat(4_400))}\n\n${ASKS(`Send number ${i}`)}`]))],
    ['thousands of closing words in a draft', () => extractDraftBlocks(draft('Dana Reyes', 'RUNNING\nstill\n'.repeat(15_000)))],
    ['a draft of thirty million characters', () => link().says(['assistant', draft('Dana Reyes', 'a\n'.repeat(15_000_000))])],
    ['a very long name and a very long question in each message', () => link().says(...times(100, (i): Says =>
      ['assistant', `${draft(names(200, i), 'Hello there')}\n\n${ASKS(names(200, i + 5_000).toLowerCase())}`]))],
    ['thousands of drafts that came with a masked part before', () => {
      const name = draftNames('hard', () => times(3_000, (n) =>
        ({ id: `row-${n}`, sourceMessageId: 'one', contact: `Guest ${2_999 - n}`, channel: 'WhatsApp', fullText: `Here: [masked:url] ${2_999 - n}`, state: 'pending_review' as const })));
      return name('one', extractDraftBlocks(times(800, (n) => draft(`Guest ${n}`, `Here: https://example.com ${n}`)).join('\n\n')));
    }],
  ])('does not hold the server up: %s', (_, read) => {
    // Only the work of the processor counts, not what else the computer does meanwhile.
    const before = process.cpuUsage();
    read();
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1000).toBeLessThan(1_500);
  });

  /** What a message can be made of. One character can stand thousands of times before, in and after each part. */
  const PARTS = ['**Draft for ', 'Dana Reyes', ',', ' WhatsApp', '**\n\n', 'Hi Dana', '\nUsed:', ' a note', '\n\nNEEDS YOU\n',
    'Needs operator:', ' Send it', ' by 5', ' pm', ' or choose', ' the draft', '\nDefault:', ' wait', '\n'];

  it.each([' ', '\t', '\n', '*', '-', 'a', '1'].map((one) => [JSON.stringify(one), one]))('reads a message of any length soon, with %s in every place', (_, one) => {
    const texts = PARTS.flatMap((_part, i) => {
      const start = PARTS.slice(0, i).join('') + one.repeat(100_000);
      return [start, start + PARTS.slice(i).join('')];
    });
    const before = process.cpuUsage();
    for (let i = 0; i < texts.length; i += 12) link().says(...texts.slice(i, i + 12).map((text): Says => ['assistant', text]), ['user', texts[i]]);
    for (const text of texts) holdsDraft({ text }, { contact: 'Dana Reyes', channel: 'WhatsApp', fullText: 'Hi Dana' });
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1000).toBeLessThan(1_500);
  });

  it('files no more than the newest 500 drafts at once, and drops none that it has', () => {
    const all = [0, 1, 2].map((i): Says => ['assistant', times(200, (n) => draft(`Guest ${i * 200 + n}`, `Number ${i * 200 + n}`)).join('\n\n')]);
    const atOnce = link();
    atOnce.says(...all);
    expect(atOnce.waits().sort()).toEqual(times(500, (n) => `Number ${n + 100}`).sort());
    const asTheyCome = link();
    for (const one of all) asTheyCome.says(one);
    expect(asTheyCome.waits().sort()).toEqual(times(600, (n) => `Number ${n}`).sort());
    // Not for a newer one about something else either.
    asTheyCome.says(['assistant', draft('Guest 0', 'Number 600')]);
    expect(asTheyCome.waits().sort()).toEqual(times(601, (n) => `Number ${n}`).sort());
  });

  it('keeps as much of a draft as an app can send, and ends one at a word that nobody writes', () => {
    const { says, waits } = link();
    const long = times(15_000, (n) => `Point ${n}`).join('\n');
    const picture = 'A1b2'.repeat(3_000);
    says(['assistant', [draft('Dana Reyes', long), draft('Omar Lindt', `Hi Omar, look: ${picture}\nBye`), HELLO].join('\n\n')]);
    expect(waits().sort()).toEqual([
      'Hi Dana, the new header is live.',
      `Hi Omar, look: ${picture.slice(0, 8_191)}\n...[truncated]...`,
      `${long.slice(0, 100_000).trimEnd()}\n...[truncated]...`,
    ]);
  });

  it('reads a million characters of a message, and shows where it stopped', () => {
    const { says, waits } = link();
    const words = (n: number) => `${n}:${' word'.repeat(18_000)}`;
    says(['assistant', times(14, (n) => draft(`Guest ${n}`, words(n))).join('\n\n')]);
    const all = waits().sort((a, b) => parseInt(a) - parseInt(b));
    expect(all.slice(0, 11)).toEqual(times(11, words));
    expect(all.slice(11)).toEqual([expect.stringMatching(/^11: word[ word]*\n\.\.\.\[truncated\]\.\.\.$/)]);
  });

  /** A draft that waits, and then more words than are read of a thread. */
  const farOn = () => {
    const thread = link();
    thread.says(['assistant', HELLO]);
    for (let i = 0; i < 20; i++) thread.says(['assistant', `${'word '.repeat(4_600)}\n\n${draft('Omar Lindt', `Number ${i}`)}`]);
    return thread;
  };

  it('keeps a draft that waits before the part that is read, until the agent is done', () => {
    const { says, waits } = farOn();
    expect(waits().sort()).toEqual(['Hi Dana, the new header is live.', ...times(20, (i) => `Number ${i}`)].sort());
    says(['assistant', DONE]);
    expect(waits()).toEqual([]);
  });

  it('keeps a draft that is out of sight between an older one that it has and a newer one about something else', () => {
    const { says, waits } = link();
    says(['assistant', `Use this one instead.\n\n${draft('Dana Reyes', 'Hi Dana, about the photo.')}\n\n${ASKS('Send the photo')}`]);
    says(['assistant', draft('Dana Reyes', 'Hi Dana, about the price.')]);
    // Of all that came before these steps only the last question stays in sight.
    says(...times(250, (i): Says => ['assistant', `Step ${i}`]));
    says(['assistant', draft('Dana Reyes', 'Hi Dana, about the place.')]);
    expect(waits().sort()).toEqual(['Hi Dana, about the photo.', 'Hi Dana, about the place.', 'Hi Dana, about the price.']);
  });

  it('lets a newer draft take the place of one that was taken back before the part that is read', () => {
    const { says, takesAllBack, waits } = farOn();
    takesAllBack();
    says(['assistant', `${draft('Dana Reyes', 'Hi Dana, the header is blue now.')}\n\n${ASKS('Send it')}`]);
    expect(waits().filter((words) => words.includes('Dana'))).toEqual(['Hi Dana, the header is blue now.']);
  });
});
