import { unlinkSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pushKey } from '../services/push.js';
import { READER_BOUNDS } from '../adapters/t3-history.js';
import { anotherMachine, at, cleanUp, cleanup, database, dusk, later, listed, NEEDS, ownHistory, pair, said, signUp } from './fixtures/linked-machine.js';

afterEach(cleanUp);

const plain = 'Should I order the oak chairs or the pine ones?';
const draft = '**Draft for Dana Reyes, WhatsApp**\n\nHi Dana, the chairs are here.';
const byAgent = (id: string, text: string, minute = 1) => {
  const row = listed(id, id, { createdBy: 'agent', creationSource: 'mcp', latestUserAuthoredMessageAt: null, updatedAt: at(minute) });
  const messages = [{ ...said(id, 'user', 'Please begin.', minute - 1), createdBy: 'agent', senderThreadId: 'plan' },
    said(id + '-ask', 'assistant', text, minute)];
  return { row, messages };
};
type Dusk = Awaited<ReturnType<typeof dusk>>;
const name = (d: Dusk, ...ids: string[]) => d.sync.nameFlowThreads(ids.map((id) => ({ id })));
const open = (d: Dusk) => d.store.listCards('open').map((c) => c.threadId).sort();
const check = (d: Dusk, ...ids: string[]) => vi.waitFor(() => expect(open(d)).toEqual(ids.sort()));

describe.each(['history', 'link', 'both'])('Flow with %s', (way) => {
  it('picks up earlier questions and drafts, alerts once for a later list and remembers both after restart', async () => {
    const history = way === 'link' ? null : ownHistory();
    const link = way === 'history' ? null : await anotherMachine();
    const db = signUp(database());
    if (link) pair(db, { local: link });
    const put = (id: string, text: string) => {
      const { row, messages } = byAgent(id, text);
      history?.hold(row, messages);
      link?.hold(row, messages);
    };
    put('mcp:first', NEEDS('Choose the paint'));
    put('mcp:next', NEEDS('Choose the lamp'));
    put('mcp:other', NEEDS('Choose the table'));
    put('mcp:draft', draft);
    link?.hold(listed('welcome', 'Welcome'), []);
    const boot = async () => {
      const d = await dusk(null, db, { t3EnvironmentId: 'studio', flowFile: db + '.json', ...history?.config });
      if (link) await d.shows('Welcome');
      await d.sync.syncNow();
      return d;
    };
    const d = await boot();
    await later();
    expect(open(d)).toEqual([]);
    const sockets = link?.state.sockets;
    name(d, 'mcp:first', 'mcp:draft');
    await check(d, 'mcp:first');
    await vi.waitFor(() => expect(d.store.listComms()).toHaveLength(1));
    expect(d.alerts).toEqual([]);
    name(d, 'mcp:next');
    await check(d, 'mcp:first', 'mcp:next');
    await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
    name(d);
    expect(link?.state.sockets).toBe(sockets);
    await d.close();
    const again = await boot();
    await check(again, 'mcp:first', 'mcp:next');
    await again.sync.syncNow();
    expect(again.alerts).toEqual([]);
  });
});

it.each([false, true])('recovers a plain question and takes an answer on the card, history reader %s', async (both) => {
  const history = both ? ownHistory() : null;
  const { askWaitMs } = READER_BOUNDS;
  Object.assign(READER_BOUNDS, { askWaitMs: 200 });
  cleanup.push(() => { Object.assign(READER_BOUNDS, { askWaitMs }); });
  const t3 = await anotherMachine();
  const { row, messages } = byAgent('mcp:chairs', plain);
  history?.hold(row, messages);
  t3.hold(row, messages);
  t3.hold(listed('welcome', 'Welcome'), []);
  const db = database();
  const d = await dusk(t3, db, { t3EnvironmentId: t3.id, flowFile: db + '.json', ...history?.config });
  await d.shows('Welcome');
  await later();
  name(d, row.id);
  await check(d, row.id);
  expect(d.alerts).toEqual([]);
  expect(await d.answer(row.id, 'Oak, please.')).toEqual([200, undefined]);
  await check(d);
});

it('alerts for a third thread and for a new question in the first one, until answered in T3', async () => {
  const t3 = await anotherMachine();
  const first = byAgent('mcp:first', 'I am working on it.');
  const third = byAgent('mcp:third', plain);
  t3.hold(first.row, first.messages);
  t3.hold(third.row, third.messages);
  t3.hold(listed('welcome', 'Welcome'), []);
  const db = database();
  const d = await dusk(t3, db, { t3EnvironmentId: t3.id, flowFile: db + '.json' });
  await d.shows('Welcome');
  name(d, first.row.id);
  name(d, 'mcp:second');
  name(d, third.row.id);
  await check(d, third.row.id);
  await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
  // The first list silences earlier questions. Setup can take us past minute 121 of the fixture.
  const question = Math.floor((Date.now() - Date.parse(at(0))) / 60_000) + 1;
  const row = { ...first.row, updatedAt: at(question), latestRunCompletedAt: at(question) };
  const messages = [...first.messages, said('paint', 'assistant', NEEDS('Choose the paint'), question)];
  t3.hold(row, messages);
  t3.send(t3.updated(row));
  await check(d, first.row.id, third.row.id);
  await vi.waitFor(() => expect(d.alerts).toHaveLength(2));
  const reply = question + 1;
  const answered = { ...row, updatedAt: at(reply), latestUserAuthoredMessageAt: at(reply), latestUserMessageAt: at(reply) };
  t3.hold(answered, [...messages, said('blue', 'user', 'Blue, please.', reply)]);
  t3.send(t3.updated(answered));
  await check(d, third.row.id);
});

it('keeps a thread on another computer out even when its ID matches', async () => {
  const t3 = await anotherMachine();
  const history = ownHistory('laptop');
  const { row, messages } = byAgent('mcp:shop', NEEDS('Choose the paint'));
  history.hold(row, messages);
  t3.hold(row, messages);
  t3.hold(listed('welcome', 'Welcome'), []);
  const db = database();
  pair(db, { lan: t3 });
  const d = await dusk(null, db, { ...history.config, flowFile: db + '.json' });
  await d.shows('Welcome');
  name(d, row.id);
  await check(d, row.id);
  t3.send(t3.updated(row));
  await later();
  expect(t3.state.reads).not.toContain(row.id);
  expect(open(d)).toEqual([row.id]);
});

it('ignores forks, delegated work, moved threads and excluded titles on both paths', async () => {
  const t3 = await anotherMachine();
  const history = ownHistory();
  const ids = ['fork', 'helper', 'delegated', 'away', 'excluded', 'normal'];
  const fields = [{ lineage: { parentThreadId: 'plan', relationshipToParent: 'fork' } },
    { parentThreadId: 'plan' }, { delegatedFrom: { threadId: 'plan' } }, { handoff: { state: 'departed' } }, {}, {}];
  for (const [i, id] of ids.entries()) {
    const { row, messages } = byAgent(id, NEEDS('Choose the paint'));
    t3.hold({ ...row, ...fields[i] }, messages);
    history.hold(row, messages);
    history.change("UPDATE orchestration_v2_projection_threads SET payload_json = json_patch(payload_json, '" +
      JSON.stringify(fields[i]) + "') WHERE thread_id = '" + id + "'");
  }
  t3.hold(listed('welcome', 'Welcome'), []);
  const db = database();
  const d = await dusk(t3, db, { ...history.config, flowFile: db + '.json', excludeThreadTitlePatterns: ['excluded'] });
  await d.shows('Welcome');
  name(d, ...ids);
  await check(d, 'normal');
  await d.sync.syncNow();
  expect(open(d)).toEqual(['normal']);
  expect(t3.state.reads.filter((id) => ids.includes(id))).toEqual(['normal']);
});

it('keeps the usual age limits for earlier questions and does not alert on the first reading', async () => {
  const t3 = await anotherMachine();
  const db = database();
  const before = at(-22 * 1440);
  pair(db, { local: t3 }, before);
  for (const [id, minute] of [['recent', 1], ['earlier', -21 * 1440]] as const) {
    const { row, messages } = byAgent(id, NEEDS('Choose the paint'), minute);
    t3.hold({ ...row, latestRunStartedAt: at(minute - 1), latestRunCompletedAt: at(minute) }, messages);
  }
  t3.hold(listed('welcome', 'Welcome'), []);
  const d = await dusk(null, db, { t3EnvironmentId: t3.id, flowFile: db + '.json' });
  d.store.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(before);
  await d.shows('Welcome');
  name(d, 'recent', 'earlier');
  await check(d, 'recent', 'earlier');
  await d.sync.syncNow();
  await later();
  expect(d.alerts).toEqual([]);
});

it('keeps an open form and recovers the earlier draft on the link', async () => {
  const t3 = await anotherMachine();
  const { row, messages } = byAgent('mcp:form', draft);
  t3.asks(row, [{ id: 'size', header: 'Size', question: 'Which size?', options: [{ label: 'Small' }] }], {}, messages);
  const db = database();
  const d = await dusk(t3, db, { t3EnvironmentId: t3.id, flowFile: db + '.json' });
  await check(d, row.id);
  expect(d.store.listComms()).toEqual([]);
  name(d, row.id);
  await vi.waitFor(() => expect(d.store.listComms()).toHaveLength(1));
  expect(open(d)).toEqual([row.id]);
  expect(d.store.listCards('open')[0].summary).toContain('Which size?');
});

it('also takes a thread already listed because the person once wrote there', async () => {
  const t3 = await anotherMachine();
  const { row, messages } = byAgent('mcp:draft', draft);
  t3.hold({ ...row, latestUserAuthoredMessageAt: at(2) }, [...messages, said('more', 'user', 'How far are we?', 2)]);
  const db = database();
  const d = await dusk(t3, db, { t3EnvironmentId: t3.id, flowFile: db + '.json' });
  await d.shows(row.title);
  await later();
  expect(d.store.listComms()).toEqual([]);
  name(d, row.id);
  await vi.waitFor(() => expect(d.store.listComms()).toHaveLength(1));
});

it('needs no extra reads for an agent’s thread without a list', async () => {
  const t3 = await anotherMachine();
  const { row, messages } = byAgent('mcp:shop', plain);
  t3.hold(row, messages);
  t3.hold(listed('welcome', 'Welcome'), []);
  const d = await dusk(t3, database(), { t3EnvironmentId: t3.id });
  await d.shows('Welcome');
  await later();
  expect(t3.state.reads).toEqual(['welcome']);
  expect(open(d)).toEqual([]);
  expect(d.store.getMeta('flow_threads')).toBeNull();
});

it('keeps the last thread of a long list within the history reader’s reach', async () => {
  const history = ownHistory();
  const { row, messages } = byAgent('mcp:last', NEEDS('Choose the table'));
  history.hold(row, messages);
  const other = byAgent('mcp:unnamed', NEEDS('Choose the lamp'));
  history.hold(other.row, other.messages);
  const db = database();
  const d = await dusk(null, db, { ...history.config, flowFile: db + '.json' });
  const ids = Array.from({ length: 2500 }, (_, i) => 'mcp:thread-' + 'a'.repeat(50) + i);
  name(d, ...ids, row.id);
  await check(d, row.id);
});

it('keeps the named thread across a broken, missing and empty list, including on startup', async () => {
  const history = ownHistory();
  const db = signUp(database());
  const flowFile = db + '.json';
  for (const id of ['shop', 'other']) {
    const { row, messages } = byAgent(id, NEEDS('Choose the paint'));
    history.hold(row, messages);
  }
  const boot = async (file?: string) => {
    const d = await dusk(null, db, { ...history.config, flowFile: file });
    await d.app.ready();
    if (file) await vi.waitFor(() => expect(d.sync.flow?.health).toBeDefined(), { timeout: 5000 });
    await d.sync.syncNow();
    return d;
  };
  const list = { version: 1, made: at(2), from: 'other', products: [{ id: 'other', name: 'Other' }] };
  writeFileSync(flowFile, JSON.stringify(list));
  const d = await boot(flowFile);
  expect(open(d)).toEqual([]);
  writeFileSync(flowFile, JSON.stringify({ ...list, threads: { other: 'shop' } }));
  await d.sync.flow!.start(false);
  await check(d, 'shop');
  await vi.waitFor(() => expect(d.alerts).toHaveLength(1));
  await d.close();

  for (const contents of ['{"threads":{"lead":"other"}', JSON.stringify(list), null]) {
    if (contents === null) unlinkSync(flowFile);
    else writeFileSync(flowFile, contents);
    const again = await boot(flowFile);
    expect(open(again)).toEqual(['shop']);
    expect(again.alerts).toEqual([]);
    await again.close();
  }
  const without = await boot();
  expect(open(without)).toEqual(['shop']);
});

it('picks up every thread in the first list and nothing from a broken replacement', async () => {
  const t3 = await anotherMachine();
  const db = database();
  const flowFile = db + '.json';
  for (const id of ['shop', 'other', 'third']) {
    const { row, messages } = byAgent(id, plain);
    t3.hold(row, messages);
  }
  t3.hold(listed('welcome', 'Welcome'), []);
  const d = await dusk(t3, db, { t3EnvironmentId: t3.id, flowFile });
  await d.shows('Welcome');
  await later();
  expect(open(d)).toEqual([]);
  const list = { version: 1, made: at(2), threads: { shop: 'shop', lead: 'other' } };
  writeFileSync(flowFile, JSON.stringify(list));
  await d.sync.flow!.start(false);
  await check(d, 'shop', 'other');
  writeFileSync(flowFile, JSON.stringify({ ...list, version: 2, threads: { lead: 'third' } }));
  await d.sync.flow!.start(false);
  await later();
  expect(open(d)).toEqual(['other', 'shop']);
  expect(d.alerts).toEqual([]);
});

describe.each(['history', 'link'])('first list alerts via %s', (way) => {
  const setup = async () => {
    const history = way === 'history' ? ownHistory() : null;
    const link = way === 'link' ? await anotherMachine() : null;
    const db = signUp(database());
    const earlier = at(-6 * 1440);
    if (link) pair(db, { local: link }, earlier);
    const hold = (...args: Parameters<NonNullable<typeof history>['hold']>) => {
      history?.hold(...args);
      link?.hold(args[0], [...args[1]]);
    };
    const boot = async (night = false) => {
      const d = await dusk(null, db, { ...history?.config, t3EnvironmentId: 'studio', flowFile: db + '.json',
        quietHours: { enabled: night, start: '00:00', end: '24:00', timezone: 'UTC' } });
      d.store.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(earlier);
      return d;
    };
    return { hold, boot, history, link };
  };

  it('keeps alerts for the person’s own questions and T3 requests through quiet hours', async () => {
    const { hold, boot, history, link } = await setup();
    hold(listed('mine', 'Mine'), [said('paint', 'assistant', NEEDS('Choose the paint'), 1)]);
    for (const id of ['form', 'approval']) {
      const { row, messages } = byAgent(id, 'I am working on it.');
      hold(row, messages);
      if (id === 'form') {
        history?.ask(id, 'size', 'Which size?', ['Small']);
        link?.asks(row, [{ id: 'size', header: 'Size', question: 'Which size?', options: [{ label: 'Small' }] }]);
      } else {
        history?.asksLeave(id, 'allow');
        link?.asksLeave(row);
      }
    }
    const d = await boot(true);
    if (link) await d.shows('Mine');
    await d.sync.syncNow();
    await check(d, 'mine', 'approval', 'form');
    name(d, 'mine', 'approval', 'form', 'offline');
    await later();
    expect(d.alerts).toEqual([]);
    await d.close();
    hold(listed('offline', 'Offline'), [said('table', 'assistant', NEEDS('Choose the table'), 2)]);
    const again = await boot();
    await again.sync.syncNow();
    await check(again, 'mine', 'approval', 'form', 'offline');
    await again.sync.syncNow();
    await vi.waitFor(() => expect(again.store.listCards('open').every(card => again.store.hasPushBeenSent(pushKey(card)))).toBe(true));
    expect(again.alerts.length).toBeGreaterThan(0);
  });

  it('keeps a missed day quiet and still alerts on a later day', async () => {
    const { hold, boot } = await setup();
    const day = (offset: number) => at(offset * 1440).slice(0, 10);
    for (const [id, offset] of [['missed', -1], ['future', 2]] as const) {
      const { row, messages } = byAgent(id, NEEDS('Choose the paint by ' + day(offset) + '.'), -4 * 1440);
      hold({ ...row, latestRunStartedAt: at(-4 * 1440 - 1), latestRunCompletedAt: at(-4 * 1440) }, messages);
    }
    const seed = await boot();
    seed.store.setMeta('alerts_on_its_day_since', at(-5 * 1440));
    await seed.close();
    const d = await boot();
    name(d, 'missed', 'future');
    await check(d, 'missed', 'future');
    await d.sync.syncNow();
    await later();
    expect(d.alerts).toEqual([]);
    cleanup.push(() => { vi.useRealTimers(); });
    vi.setSystemTime(new Date(day(2) + 'T16:00:00Z'));
    await d.sync.syncNow();
    const future = d.store.listCards('open').find(c => c.threadId === 'future')!;
    await vi.waitFor(() => expect(d.alerts).toEqual([future.id]));
  });
});

it('asks who opened a long thread named before the link comes up', async () => {
  const db = signUp(database());
  const saved = await dusk(null, db, { flowFile: db + '.json' });
  const id = 'mcp:chairs';
  name(saved, id);
  await saved.close();
  const t3 = await anotherMachine();
  const { row, messages } = byAgent(id, NEEDS('Choose the paint'));
  t3.hold(row, [
    { ...messages[0], senderThreadId: undefined },
    ...Array.from({ length: 250 }, (_, i) => said('note' + i, 'assistant', 'Still working.', 0)),
    messages[1],
  ]);
  const d = await dusk(t3, db, { t3EnvironmentId: t3.id });
  await check(d, id);
  await vi.waitFor(() => expect(d.alerts).toEqual([d.store.listCards('open')[0].id]));
});
