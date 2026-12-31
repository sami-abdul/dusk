import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { answerStands, asRead } from '@dusk/shared/flow';
import { flowAnswerRequestSchema, flowAnswerSchema } from '@dusk/shared/schemas';
import type { FlowAnswerRequest, FlowList } from '@dusk/shared/types';
import { Store } from '../db.js';
import { createFlowAnswers, type Delivery, type FlowDelivery, UNCERTAIN } from '../flow/answers.js';

const day = 86_400_000;
const daysLater = (days: number) => vi.setSystemTime(Date.now() + days * day);
const ask = { id: 'address', question: 'Whose address?', answers: [{ label: 'Both' }], to: 'constructor' };
const press = { id: 'press', ask: ask.id, answer: 'Both', words: 'Send a copy.' };
const standard = { id: 'second', entry: 'fix', reason: 'Red', answer: 'Try again' };
const fixture = (): FlowList => ({
  made: '2027-03-02', threads: [{ name: 'lead', id: 'thread-1' }, { name: 'constructor', id: 'thread-2' }],
  products: [{ id: 'shop', name: 'Shop', steps: ['Plan', 'Build', 'Test'],
    asks: [{ ...ask, id: 'shop-ask' }], parts: [{ id: 'cart', name: 'Cart', asks: [{ ...ask, id: 'part-ask' }] }] }],
  points: [
    { id: 'one', title: 'One', state: 'built', part: 'cart', number: '3.2', ask },
    { id: 'two', title: 'Two', state: 'waiting', product: 'shop', ask: { ...ask, id: 'two-ask' } },
    { id: 'other', title: 'Other', state: 'stuck', product: 'shop', at: 'Build', since: '2027-02-28' },
  ],
  groups: [{ id: 'small', name: 'Small', advice: '' }],
  changes: [{ id: 'fix', group: 'small', title: 'Fix', why: { reason: 'Red' } },
    { id: 'new', group: 'small', title: 'New', ask: { ...ask, id: 'change' } }],
  questions: ['Red', 'Late'].map(reason => ({ reason, question: reason + '?', answers: [{ label: 'Try again' }] })),
});
let list: FlowList;
let root: string;
const refresh = vi.fn<() => Promise<string | undefined>>();
const deliver = vi.fn<(job: FlowDelivery) => Promise<Delivery>>();
const servers: ReturnType<typeof start>[] = [];
function start(read: () => FlowList | undefined = () => list) {
  const store = new Store(path.join(root, 'answers.sqlite'));
  const keeper = createFlowAnswers({ store, list: read, changed: vi.fn(), refresh, deliver });
  keeper.resume();
  return { ...keeper, store };
}
function another(read?: () => FlowList | undefined) {
  const server = start(read);
  servers.push(server);
  return server;
}
let server: ReturnType<typeof start>;
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  vi.useFakeTimers();
  list = fixture();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-answers-'));
  refresh.mockReset().mockResolvedValue(undefined);
  deliver.mockReset().mockResolvedValue('sent');
  server = another();
});
afterEach(async () => {
  for (const one of servers.splice(0)) {
    one.stop();
    await one.settled();
    one.store.close();
  }
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

it.each<[FlowAnswerRequest, string, string]>([
  [press, 'thread-2', 'address, one (3.2)\nWhose address?\nBoth\nSend a copy.'],
  [{ ...press, ask: 'two-ask' }, 'thread-2', 'two-ask, two\nWhose address?\nBoth\nSend a copy.'],
  [{ ...press, ask: 'part-ask', words: undefined }, 'thread-2', 'part-ask, Shop, Cart\nWhose address?\nBoth'],
  [{ ...press, ask: 'shop-ask' }, 'thread-2', 'shop-ask, Shop\nWhose address?\nBoth\nSend a copy.'],
  [{ ...press, ask: 'change' }, 'thread-2', 'change, new\nWhose address?\nBoth\nSend a copy.'],
  [standard, 'thread-1', 'fix\nRed?\nTry again'],
  [{ id: 'letters', entry: 'other', words: 'Put a <br> and `two` [three' }, 'thread-1', 'other\nPut a <br> and `two` [three'],
  [{ id: 'typed', entry: 'other', words: 'Answer from Flow to another\n' + 'a'.repeat(10000) },
    'thread-1', 'other\nAnswer from Flow to another\n' + 'a'.repeat(10000)],
])('builds message %# from the question and the person’s words', async (request, thread, tail) => {
  expect(server.take(request)).toEqual({ taken: true });
  expect(server.snapshot()[0].state).toBe('waiting');
  await tick(4999);
  expect(deliver).not.toHaveBeenCalled();
  await tick(1);
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ thread, words: 'Answer from Flow to ' + tail }));
  expect(server.snapshot()[0].state).toBe('sent');
  expect(server.store.listRecentAudit()).toHaveLength(1);
  expect(server.undo(request.id)).toBe('sent');
});

const changed = 'This has changed since you answered. Look at it again.';
const seen = () => flowAnswerRequestSchema.parse({ ...press, asRead: asRead(list.points[0].ask!, list.threads[1].name) });

const missing = 'There is no file at this location.';

it('checks after Undo before choosing a thread, even when the read takes longer than a stall', async () => {
  const pending = Promise.withResolvers<undefined>();
  refresh.mockReturnValueOnce(pending.promise);
  server.take(seen());
  await tick(4999);
  expect(refresh).not.toHaveBeenCalled();
  await tick(1901);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(deliver).not.toHaveBeenCalled();
  list = fixture();
  list.threads[1].id = 'new-id';
  pending.resolve(undefined);
  await tick(1);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ thread: 'new-id' }));
});

it('returns the words when the read after Undo finds a new question', async () => {
  server.take(seen());
  refresh.mockImplementationOnce(async () => {
    list = fixture();
    list.points[0].ask = { ...ask, question: 'Whose order?' };
    return undefined;
  });
  await tick(5000);
  expect(server.snapshot()[0]).toMatchObject({ ...press, state: 'back', why: changed });
  expect(deliver).not.toHaveBeenCalled();
});

it.each(['undo', 'stop', 'new server'])('honours %s during the read before claim', async action => {
  const pending = Promise.withResolvers<undefined>();
  refresh.mockReturnValueOnce(pending.promise);
  server.take(press);
  await tick(5000);
  if (action === 'stop') server.stop();
  else if (action === 'undo') expect(server.undo(press.id)).toBe('undone');
  else another();
  pending.resolve(undefined);
  await tick(1);
  expect(deliver).not.toHaveBeenCalled();
  if (action === 'new server') {
    await tick(4999);
    expect(deliver).toHaveBeenCalledTimes(1);
  }
});

it('waits for the file before choosing a destination, including through a restart', async () => {
  refresh.mockResolvedValue(missing);
  server.take(seen());
  await tick(8000);
  expect(server.snapshot()[0].state).toBe('going');
  expect(server.store.db.prepare('SELECT thread, record FROM flow_answers').get()).toMatchObject({ thread: null, record: null });
  server.stop();
  const restarted = another();
  await tick(30_000);
  expect(deliver).not.toHaveBeenCalled();
  list = fixture();
  list.threads[1].id = 'new-id';
  refresh.mockResolvedValue(undefined);
  await tick(3000);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ thread: 'new-id' }));
  expect(restarted.snapshot()[0].state).toBe('sent');
});

it('returns every word and the file problem at the original deadline', async () => {
  refresh.mockResolvedValue(missing);
  server.take(seen());
  await tick(124_999);
  expect(server.snapshot()[0].state).toBe('going');
  await tick(1);
  expect(server.snapshot()[0]).toMatchObject({ ...press, state: 'back', why: 'Nothing went out, because the newest list could not be read. ' + missing });
  expect(deliver).not.toHaveBeenCalled();
});

it.each(['claim', 'dispatch'])('bounds a last file check at %s by the remaining retry time', async phase => {
  const stalled = Promise.withResolvers<undefined>();
  if (phase === 'claim') {
    deliver.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 116_000));
      refresh.mockReturnValueOnce(stalled.promise);
      return { retry: true, why: 'Offline' };
    });
  } else {
    deliver.mockImplementationOnce(async job => {
      await new Promise(resolve => setTimeout(resolve, 119_000));
      refresh.mockReturnValueOnce(stalled.promise);
      await job.refresh();
      return 'sent';
    });
  }
  server.take(seen());
  await tick(5000);
  await tick(120_000);
  expect(server.snapshot()[0]).toMatchObject({ ...press, state: 'back',
    why: 'Nothing went out, because the newest list could not be read. The file is not answering. Flow is still waiting for it.' });
  stalled.resolve(undefined);
  await tick(1);
  expect(server.snapshot()[0].state).toBe('back');
});

it('keeps the warning and record when the file disappears after a possible send', async () => {
  deliver.mockResolvedValue({ why: UNCERTAIN, retry: true });
  server.take(seen());
  await tick(5000);
  refresh.mockResolvedValue(missing);
  await tick(120_000);
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ uncertain: true, thread: 'thread-2' }));
  expect(server.snapshot()[0]).toMatchObject({ ...press, state: 'back', why: UNCERTAIN, unsure: true });
  expect(server.store.db.prepare('SELECT 1 FROM dispatched_replies').get()).toBeDefined();
});

it('refuses a changed question before accepting the press and keeps the old error for no thread', () => {
  const request = seen();
  expect(request.asRead).toMatch(/^[0-9a-f]{64}$/);
  list.points[0].ask = { ...ask, question: 'Which order?' };
  expect(server.take(request)).toEqual({ error: changed });
  list = { ...fixture(), threads: [] };
  expect(server.take(request)).toEqual({ error: 'The list names no thread for this answer.' });
  expect(server.snapshot()).toEqual([]);
});

it.each(['question', 'advice', 'recommended', 'choices', 'name'])('returns the words when %s changes during Undo', async what => {
  const request = seen();
  expect(server.take(request)).toEqual({ taken: true });
  expect(server.snapshot()[0]).not.toHaveProperty('asRead');
  list = fixture();
  if (what === 'question') list.points[0].ask = { ...ask, question: 'Which order?' };
  if (what === 'advice') list.points[0].ask = { ...ask, advice: 'Use one address.' };
  if (what === 'recommended') list.points[0].ask = { ...ask, answers: [{ label: 'Both', recommended: true }] };
  if (what === 'choices') list.points[0].ask = { ...ask, answers: [...ask.answers, { label: 'Neither' }] };
  if (what === 'name') {
    list.threads[1].name = 'shipping';
    list.points[0].ask = { ...ask, to: 'shipping' };
  }
  await tick(5000);
  expect(deliver).not.toHaveBeenCalled();
  expect(server.snapshot()[0]).toMatchObject({ ...press, state: 'back', why: changed });
  expect(server.snapshot()[0]).not.toHaveProperty('asRead');
});

it('sends once to the new thread under the same name during Undo', async () => {
  expect(server.take(seen())).toEqual({ taken: true });
  list = fixture();
  list.threads[1].id = 'next';
  await tick(5000);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ thread: 'next' }));
  expect(server.snapshot()[0].state).toBe('sent');
});

it('while T3 is away only the answer still waiting for its first try can follow the name', async () => {
  deliver.mockResolvedValueOnce({ why: 'Offline', retry: true });
  expect(server.take(seen())).toEqual({ taken: true });
  await tick(100);
  expect(server.take({ ...seen(), id: 'later', ask: 'two-ask' })).toEqual({ taken: true });
  await tick(5000);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(server.snapshot().map(one => one.state)).toEqual(['going', 'going']);
  list = fixture();
  list.threads[1].id = 'next';
  await tick(3000);
  expect(deliver.mock.calls.map(([job]) => job.thread)).toEqual(['thread-2', 'next']);
  expect(server.snapshot()).toMatchObject([
    { id: 'press', state: 'back', why: changed },
    { id: 'later', state: 'sent' },
  ]);
});

it('checks the recipient of words alone even when the point has not moved', async () => {
  server.take({ id: 'words', entry: 'other', words: 'Please wait.', asRead: asRead(null, list.threads[0].name) });
  list = fixture();
  list.threads[0].name = 'other-thread';
  await tick(5000);
  expect(deliver).not.toHaveBeenCalled();
  expect(server.snapshot()[0]).toMatchObject({ state: 'back', why: changed });
});

it('checks advice just before dispatch and the wording again when T3 comes back', async () => {
  let stillCurrent: boolean | undefined;
  deliver.mockImplementationOnce(async ({ current }) => {
    list = fixture();
    list.points[0].ask = { ...ask, advice: 'Changed' };
    stillCurrent = current();
    return { why: 'Offline', retry: true };
  });
  server.take(seen());
  await tick(5000);
  expect(stillCurrent).toBe(false);
  expect(server.snapshot()[0].state).toBe('going');
  list = fixture();
  list.points[0].ask = { ...ask, question: 'Which order?' };
  await tick(3000);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(server.snapshot()[0]).toMatchObject({ ...press, state: 'back', why: changed });
});

it('accepts a retry across an upgrade when only the saved fingerprint is missing', async () => {
  const { asRead: _asRead, ...old } = seen();
  expect(server.take(old)).toEqual({ taken: true });
  expect(server.take(seen())).toEqual({ taken: true });
  expect(server.take({ ...seen(), words: 'Do not send a copy.' })).toHaveProperty('error');
  await tick(5000);
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('compares the fingerprint too when the first press had one', () => {
  expect(server.take(seen())).toEqual({ taken: true });
  expect(server.take({ ...seen(), asRead: '0'.repeat(64) })).toHaveProperty('error');
  expect(server.take({ ...seen(), asRead: undefined })).toHaveProperty('error');
});

it('sends once after a retry and a new reading of the same question', async () => {
  const request = seen();
  expect(server.take(request)).toEqual({ taken: true });
  list = { ...fixture(), made: '2027-03-03' };
  expect(server.take(seen())).toEqual({ taken: true });
  await tick(5000);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(server.snapshot()[0]).toMatchObject({ state: 'sent' });
  expect(server.snapshot()[0]).not.toHaveProperty('asRead');
});

it('on an older page uses the latest shorter question and the new thread and refuses a lost choice, question or destination', async () => {
  expect(server.take({ ...press, ask: 'gone' })).toHaveProperty('error');
  expect(server.take({ ...press, answer: 'No' })).toHaveProperty('error');
  expect(server.take({ ...standard, reason: 'Late' })).toHaveProperty('error');
  expect(server.take({ ...standard, reason: undefined })).toHaveProperty('error');
  server.take(press);
  list = fixture();
  list.points[0].ask = { ...ask, question: 'Who?' };
  list.threads[1].id = 'next';
  await tick(5000);
  expect(deliver.mock.calls[0][0]).toMatchObject({ thread: 'next', words: 'Answer from Flow to address, one (3.2)\nWho?\nBoth\nSend a copy.' });
  list = { ...list, threads: [] };
  expect(server.take(standard)).toHaveProperty('error');
});

it.each(['reason', 'ask', 'label', 'threads'])('returns the answer if %s changes before sending', async what => {
  const request = what === 'reason' ? standard : press;
  server.take(request);
  list = fixture();
  if (what === 'reason') list.changes[0].why = { reason: 'Late' };
  if (what === 'ask') delete list.points[0].ask;
  if (what === 'label') list.points[0].ask = { ...ask, answers: [] };
  if (what === 'threads') list.threads = [];
  await tick(5000);
  expect(deliver).not.toHaveBeenCalled();
  expect(server.undo(request.id)).toBe('back');
  list = fixture();
  expect(server.snapshot()[0]).toMatchObject({ state: 'back', why: expect.any(String) });
});

it.each([-1, 0, 2000, 4900])('honours Undo at %i ms from another window and after restart', async ms => {
  const other = another();
  if (ms >= 0) server.take(press);
  await tick(Math.max(ms, 0));
  expect(other.undo(press.id)).toBe('undone');
  expect(server.take(press)).toHaveProperty('error');
  expect(another().undo(press.id)).toBe('undone');
  await tick(60_000);
  expect(deliver).not.toHaveBeenCalled();
  expect(server.snapshot()).toEqual([]);
});

it('claims once across windows and servers and keeps order within a thread', async () => {
  const first = Promise.withResolvers<Delivery>();
  deliver.mockReturnValueOnce(first.promise);
  server.take(press);
  const other = another();
  expect(other.take(press)).toEqual({ taken: true });
  expect(other.take({ ...press, id: 'another' })).toEqual({ error: 'You already answered this.' });
  expect(other.take({ ...press, words: 'Different' })).toHaveProperty('error');
  other.take({ ...press, id: 'later', ask: 'two-ask' });
  await tick(5100);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(other.undo(press.id)).toBe('going');
  first.resolve('sent');
  await tick(300);
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(server.snapshot().map(item => item.state)).toEqual(['sent', 'sent']);
});

it.each([1000, 4900, 5100].flatMap(stop => [0, 60_000, day].map(off => [stop, off])))(
  'stops after %i ms and restarts after %i ms', async (stop, off) => {
    server.take(press);
    await tick(stop);
    server.stop();
    await tick(off);
    const restarted = another();
    await tick(4999);
    expect(deliver).toHaveBeenCalledTimes(stop > 5000 ? 1 : 0);
    await tick(1);
    const sent = !off || stop > 5000;
    expect(deliver).toHaveBeenCalledTimes(sent ? 1 : 0);
    expect(restarted.undo(press.id)).toBe(sent ? 'sent' : 'back');
  });

it('gives Undo five seconds again after sleep', async () => {
  server.take(press);
  vi.setSystemTime(Date.now() + 5000);
  await tick(9999);
  expect(deliver).not.toHaveBeenCalled();
  await tick(1);
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('retries with the same dispatch record for two minutes and keeps the words and doubt after the question disappears', async () => {
  deliver.mockResolvedValue({ retry: true, why: UNCERTAIN });
  server.take(press);
  await tick(5000 + 119999);
  expect(server.snapshot()[0].state).toBe('going');
  await tick(1);
  expect(server.snapshot()[0]).toMatchObject({ state: 'back', words: press.words, why: UNCERTAIN });
  expect(new Set(deliver.mock.calls.map(([job]) => job.record)).size).toBe(1);
  expect(deliver.mock.calls.length).toBeGreaterThan(1);
  expect(server.store.listRecentAudit()).toHaveLength(0);
  list = { ...list, points: [] };
  daysLater(6);
  const uncertain = flowAnswerSchema.parse(server.snapshot()[0]);
  expect(uncertain).toMatchObject({ state: 'back', words: press.words, why: UNCERTAIN, unsure: true });
  daysLater(1);
  expect(server.snapshot()).toEqual([]);
  list = fixture();
  expect(server.take({ ...press, id: 'again' })).toEqual({ taken: true });
});

it('remembers a question across a gap for a day and drops history after 90 days', async () => {
  server.take(press);
  await tick(5000);
  list = { ...list, points: [] };
  expect(server.snapshot()).toEqual([]);
  list = fixture();
  expect(server.take({ ...press, id: 'again' })).toHaveProperty('error');
  await tick(day);
  expect(server.snapshot()[0].state).toBe('sent');
  expect(server.take({ ...press, id: 'again' })).toEqual({ taken: true });
  expect(server.snapshot().map(row => row.id)).toEqual(['again']);
  await tick(5000);
  vi.setSystemTime(Date.now() + 91 * day);
  expect(server.snapshot()).toEqual([]);
  expect(another().snapshot()).toEqual([]);
});

it.each([{ state: 'waiting' }, { at: 'Plan' }, { since: '2027-03-01' }, { why: { reason: 'Late' } }])(
  'ends an answer about a point when its place changes %#', async patch => {
    server.take({ id: 'typed', entry: 'other', words: 'Wait' });
    await tick(5000);
    expect(server.snapshot()).toHaveLength(1);
    list = fixture();
    Object.assign(list.points[2], patch);
    expect(server.snapshot()).toEqual([]);
  });

it('keeps the original queue deadlines while a restarted server waits for its list', async () => {
  deliver.mockResolvedValue({ retry: true, why: 'T3 did not take the answer.' });
  server.take(press);
  await tick(1000);
  server.take({ ...press, id: 'later', ask: 'two-ask' });
  await tick(5000);
  server.stop();
  let ready = false;
  const restarted = another(() => ready ? list : undefined);
  await tick(10_000);
  ready = true;
  expect(restarted.snapshot().map(one => one.state)).toEqual(['going', 'going']);
  await tick(109_000);
  expect(restarted.snapshot().map(one => one.state)).toEqual(['back', 'going']);
  await tick(1000);
  expect(restarted.snapshot().map(one => one.state)).toEqual(['back', 'back']);
});

it.each(['one minute offline', 'five minutes offline', 'slow delivery'])('keeps eight answers in thread order with %s', async mode => {
  const requests = Array.from({ length: 8 }, (_, index) => ({ id: 'p' + index, ask: 'a' + index, words: 'Answer ' + index }));
  list.products[0].asks = requests.map(row => ({ ...ask, id: row.ask }));
  const arrived: string[] = [];
  const online = Date.now() + (mode === 'one minute offline' ? 60_000 : mode === 'slow delivery' ? 0 : 300_000);
  deliver.mockImplementation(async ({ words }) => {
    if (Date.now() < online) return { retry: true, why: 'T3 did not take the answer.' };
    if (mode === 'slow delivery') await new Promise(resolve => setTimeout(resolve, 2000));
    arrived.push(words.split('\n').at(-1)!);
    return 'sent';
  });
  for (const row of requests) {
    expect(server.take(row)).toEqual({ taken: true });
    await tick(10);
  }
  await tick(5000);
  expect(server.snapshot().map(one => one.state)).toEqual(requests.map(() => 'going'));
  expect(server.undo(requests[7].id)).toBe('going');
  if (mode === 'five minutes offline') {
    await tick(120_000);
    expect(server.snapshot().map(one => one.state)).toEqual(requests.map(() => 'back'));
    for (const row of server.snapshot()) {
      expect(row.why).toContain('T3 did not take');
      expect(row.why).not.toBe(UNCERTAIN);
    }
    await tick(300_000);
    expect(arrived).toEqual([]);
  } else {
    await tick(mode === 'slow delivery' ? 18_000 : 60_000);
    expect(arrived).toEqual(requests.map(row => row.words));
    expect(server.snapshot().every(row => row.state === 'sent')).toBe(true);
  }
});

it('bounds Undo and retries when the clock goes back an hour each time', async () => {
  deliver.mockResolvedValue({ retry: true, why: 'Offline.' });
  server.take(press);
  vi.setSystemTime(Date.now() - 3600_000);
  await tick(4999);
  expect(deliver).not.toHaveBeenCalled();
  await tick(1);
  expect(deliver).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() - 3600_000);
  await tick(3000);
  expect(deliver).toHaveBeenCalledTimes(2);
  await tick(117_000);
  expect(server.snapshot()[0].state).toBe('back');
});

it('does not send after the clock jumps forward by an hour', async () => {
  server.take(press);
  vi.setSystemTime(Date.now() + 3600_000);
  await tick(5000);
  expect(server.snapshot()[0].state).toBe('back');
  expect(deliver).not.toHaveBeenCalled();
});

it('finds a press abandoned after one second even when nobody else answers', async () => {
  const survivor = another();
  server.take(press);
  await tick(1000);
  server.stop();
  await tick(34_000);
  expect(survivor.snapshot()[0].state).toBe('sent');
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('notices a lost server before a second press can block behind it', async () => {
  const survivor = another();
  server.take(press);
  await tick(1000);
  server.stop();
  survivor.take({ ...press, id: 'later', ask: 'two-ask' });
  await tick(5500);
  expect(survivor.snapshot().map(a => a.state)).toEqual(['sent', 'sent']);
  expect(deliver.mock.calls.map(([job]) => job.words.split(',')[0])).toEqual(['Answer from Flow to address', 'Answer from Flow to two-ask']);
});

it.each(['already running', 'newly started'])('recovers an interrupted attempt on a %s server', async mode => {
  const alive = mode === 'already running' ? another() : null;
  const interrupted = Promise.withResolvers<Delivery>();
  deliver.mockReturnValueOnce(interrupted.promise);
  server.take(press);
  await tick(5000);
  const first = deliver.mock.calls[0][0];
  server.stop();
  const survivor = alive ?? another();
  survivor.take({ ...press, id: 'later', ask: 'two-ask' });
  await tick(9000);
  interrupted.resolve({ why: 'A stale refusal.' });
  await tick(1);
  expect(survivor.snapshot().map(a => a.state)).toEqual(['sent', 'sent']);
  expect(deliver.mock.calls[1][0]).toMatchObject({ record: first.record, uncertain: false });
  expect(first.current()).toBe(false);
  expect(survivor.store.listRecentAudit()).toHaveLength(2);
});

it('keeps a live claim while another server waits for it', async () => {
  const pending = Promise.withResolvers<Delivery>();
  deliver.mockReturnValueOnce(pending.promise);
  server.take(press);
  await tick(5000);
  const other = another();
  other.take({ ...press, id: 'later', ask: 'two-ask' });
  await tick(30_000);
  const tries = deliver.mock.calls.length;
  pending.resolve('sent');
  await tick(500);
  expect(tries).toBe(1);
  expect(other.snapshot().map(a => a.state)).toEqual(['sent', 'sent']);
});

it('explains that the first reading is pending', () => {
  const reading = another(() => undefined);
  expect(reading.take(press)).toEqual({ error: 'Flow has not read the list yet. Nothing was sent. Try again in a moment.' });
});

it('names a question or a title in Activity without the answer', async () => {
  const title = 'a'.repeat(199) + '☀' + 'long';
  list.points[2].title = title;
  server.take(press);
  server.take({ id: 'typed', entry: 'other', words: 'Private words' });
  await tick(5500);
  expect(server.store.listRecentAudit().map(a => a.summary).sort()).toEqual([
    'Answered in Flow: Whose address?', 'Answered in Flow: ' + title.slice(0, 200),
  ]);
});

it('does not wait a second retry interval behind a slow answer after the clock goes back', async () => {
  const first = Promise.withResolvers<Delivery>();
  deliver.mockReturnValueOnce(first.promise);
  server.take(press);
  server.take({ ...press, id: 'later', ask: 'two-ask' });
  vi.setSystemTime(Date.now() - 3600_000);
  await tick(7000);
  first.resolve('sent');
  await tick(250);
  expect(server.snapshot().map(a => a.state)).toEqual(['sent', 'sent']);
});

it('drops the record after a timeout before either transport could send', async () => {
  deliver.mockImplementation(async () => new Promise(() => {}));
  server.take(press);
  await tick(125_000);
  expect(server.snapshot()[0]).toMatchObject({ state: 'back', why: expect.stringContaining('T3 did not take') });
  expect(server.store.db.prepare('SELECT 1 FROM dispatched_replies').get()).toBeUndefined();
});

it('leaves a fresh press to its own timer when a server with an older list looks after a clock jump', async () => {
  const older = fixture();
  older.threads[1].id = 'yesterday';
  another(() => older);
  await tick(14_900);
  server.take(press);
  vi.setSystemTime(Date.now() + 5000);
  await tick(200);
  expect(deliver).not.toHaveBeenCalled();
  await tick(9800);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ thread: 'thread-2' }));
});

it.each([false, true])('recovers a second try after a crash, first send uncertain %s', async uncertain => {
  const blocked = Promise.withResolvers<Delivery>();
  deliver.mockImplementationOnce(async job => {
    server.store.repeatDispatchedReply(job.record, 'reply', null);
    return { retry: true, why: uncertain ? UNCERTAIN : 'Offline.' };
  }).mockReturnValueOnce(blocked.promise);
  server.take(press);
  await tick(8000);
  server.stop();
  const restarted = another();
  await tick(3000);
  blocked.resolve({ why: 'Stale.' });
  await tick(1);
  const first = deliver.mock.calls[0][0];
  expect(deliver.mock.calls[2][0]).toMatchObject({ record: first.record, uncertain });
  expect(restarted.snapshot()[0].state).toBe('sent');
});

it('also gives the earlier press time when two servers take answers milliseconds apart', async () => {
  const other = another();
  server.take(press);
  await tick(10);
  other.take({ ...press, id: 'later', ask: 'two-ask' });
  server.stop();
  await tick(5250);
  expect(deliver).not.toHaveBeenCalled();
  await tick(1250);
  expect(other.snapshot().map(a => a.state)).toEqual(['sent', 'sent']);
});

it.each(['question', 'entry', 'reason', 'state', 'step', 'since'])('keeps the words when the %s changes before delivery', async what => {
  const typed = { id: 'typed', entry: 'other', words: 'Make it blue.' };
  const request = what === 'question' ? press : typed;
  server.take(request);
  list = fixture();
  if (what === 'question') delete list.points[0].ask;
  if (what === 'entry') list.points.pop();
  if (what === 'reason') list.points[2].why = { reason: 'Red' };
  if (what === 'state') list.points[2].state = 'waiting';
  if (what === 'step') list.points[2].at = 'Plan';
  if (what === 'since') list.points[2].since = '2027-03-01';
  expect(server.snapshot()).toEqual([]);
  await tick(5000);
  expect(deliver).not.toHaveBeenCalled();
  const [returned] = server.snapshot();
  const why = what === 'question' || what === 'entry'
    ? 'It is not in the list any more, so nothing went out.'
    : 'This has changed since you answered. Look at it again.';
  expect(returned).toMatchObject({ ...request, state: 'back', why });
  expect(returned).not.toHaveProperty('unsure');
  expect(answerStands(returned, Date.now())).toBe(false);
  daysLater(6);
  expect(server.snapshot()).toEqual([returned]);
  daysLater(1);
  expect(server.snapshot()).toEqual([]);
});

it('starts the seven days on Monday when a Friday press comes back at startup', async () => {
  vi.setSystemTime(new Date('2027-03-05T18:00:00Z'));
  server.take(press);
  await tick(1000);
  server.stop();
  daysLater(3);
  const monday = another();
  const [returned] = monday.snapshot();
  expect(returned).toMatchObject({ ...press, at: '2027-03-05T18:00:00.000Z', state: 'back', why: expect.stringContaining('Nothing went out') });
  daysLater(6);
  expect(another().snapshot()).toEqual([returned]);
  daysLater(1);
  expect(monday.snapshot()).toEqual([]);
  expect(deliver).not.toHaveBeenCalled();
  daysLater(81);
  monday.snapshot();
  expect(monday.store.db.prepare('SELECT id FROM flow_answers').all()).toEqual([]);
});

it('replaces a returned answer as soon as another press is accepted', async () => {
  deliver.mockResolvedValueOnce({ why: 'T3 refused the message.' });
  server.take(press);
  await tick(5000);
  expect(answerStands(server.snapshot()[0], Date.now())).toBe(false);
  const again = { ...press, id: 'again', words: 'Another answer' };
  expect(server.take(again)).toEqual({ taken: true });
  expect(server.snapshot()).toEqual([expect.objectContaining({ ...again, state: 'waiting' })]);
  await tick(5000);
  expect(server.snapshot()).toEqual([expect.objectContaining({ ...again, state: 'sent' })]);
});

it('stops suggesting another look when a changed question later disappears', async () => {
  server.take(press);
  list = fixture();
  list.points[0].ask = { ...ask, answers: [] };
  await tick(5000);
  expect(server.snapshot()[0].why).toContain('Look at it again.');
  list = { ...list, points: [] };
  expect(server.snapshot()[0].why).toBe('It is not in the list any more, so nothing went out.');
});

it('uses the press time for a returned answer from before the upgrade', async () => {
  deliver.mockResolvedValueOnce({ why: UNCERTAIN });
  server.take(press);
  await tick(5000);
  server.stop();
  server.store.db.exec('ALTER TABLE flow_answers DROP COLUMN returned_at');
  const upgraded = another();
  daysLater(6);
  expect(upgraded.snapshot()[0]).toMatchObject({ ...press, state: 'back', unsure: true });
  await tick(day - 5000);
  expect(upgraded.snapshot()).toEqual([]);
});

it('recovers one abandoned press within twenty seconds after the clock goes back an hour', async () => {
  const survivor = another();
  server.take(press);
  await tick(1000);
  server.stop();
  vi.setSystemTime(Date.now() - 3600_000);
  await tick(18_999);
  expect(deliver).not.toHaveBeenCalled();
  await tick(1);
  expect(survivor.snapshot()[0].state).toBe('sent');
  await tick(30_000);
  expect(deliver).toHaveBeenCalledTimes(1);
});

it('retries a check that threw before dispatch and sends the command once', async () => {
  const sent: string[] = [];
  deliver.mockRejectedValueOnce(new Error('Database busy')).mockImplementation(async job => {
    if (job.uncertain) return { why: UNCERTAIN, retry: true };
    sent.push(job.words);
    return 'sent';
  });
  server.take(press);
  await tick(8000);
  expect(sent).toEqual(['Answer from Flow to address, one (3.2)\nWhose address?\nBoth\nSend a copy.']);
  expect(server.snapshot()[0].state).toBe('sent');
});

it('gives no advice to answer a question that disappeared while the server was off', async () => {
  server.take(press);
  server.stop();
  daysLater(3);
  list = { ...list, points: [] };
  expect(another().snapshot()[0]).toMatchObject({ ...press, state: 'back',
    why: 'It is not in the list any more, so nothing went out.' });
});

it.each(['waiting', 'going'])('keeps the reason and words when the entry changes while %s', async state => {
  const original = { ...standard, words: 'Try the blue one.' };
  const next = { ...standard, id: 'next', reason: 'Late' };
  deliver.mockResolvedValueOnce({ why: 'Offline', retry: true });
  server.take(original);
  if (state === 'going') await tick(5000);
  expect(server.snapshot()[0].state).toBe(state);
  list = fixture();
  list.changes[0].why = { reason: next.reason };
  expect(server.take(next)).toEqual({ error: 'Your answer before this one is still on its way. Try again in a moment.' });
  await tick(5000);
  expect(flowAnswerSchema.parse(server.snapshot()[0])).toMatchObject({ ...original, state: 'back' });
  expect(server.take(next)).toEqual({ taken: true });
  expect(server.snapshot()[0]).toMatchObject(next);
});

it('opens an upgraded answer table while another server holds the write lock', () => {
  const other = new Store(path.join(root, 'answers.sqlite'));
  try {
    other.db.exec('PRAGMA busy_timeout = 1');
    server.store.transaction(() => {
      const keeper = createFlowAnswers({ store: other, list: () => list, changed: vi.fn(), refresh, deliver });
      keeper.stop();
    });
  } finally {
    other.close();
  }
});

it.each([false, true])('stops during a check and records only a confirmed send, sent %s', async sent => {
  const first = Promise.withResolvers<Delivery>();
  deliver.mockReturnValueOnce(first.promise);
  server.take(press);
  await tick(5000);
  server.stop();
  first.resolve(sent ? 'sent' : { why: 'This has changed since you answered. Look at it again.' });
  await server.settled();
  expect(server.snapshot()[0].state).toBe(sent ? 'sent' : 'going');
  const restarted = another();
  await tick(3000);
  expect(restarted.snapshot()[0].state).toBe('sent');
  expect(deliver).toHaveBeenCalledTimes(sent ? 1 : 2);
});

it.each([false, true])('clears only definite failures during shutdown, first try uncertain %s', async uncertain => {
  const first = Promise.withResolvers<Delivery>();
  const sent: string[] = [];
  deliver.mockImplementationOnce(job => {
    server.store.repeatDispatchedReply(job.record, 'first', null);
    return first.promise;
  }).mockImplementation(async job => {
    if (job.uncertain) return { why: UNCERTAIN, retry: true };
    sent.push(job.words);
    return 'sent';
  });
  server.take(press);
  await tick(5000);
  server.stop();
  first.resolve({ why: uncertain ? UNCERTAIN : 'T3 was shutting down.', retry: true });
  await server.settled();
  expect(server.snapshot()[0].state).toBe('going');
  const restarted = another();
  await tick(6000);
  expect(deliver.mock.calls[1][0].uncertain).toBe(uncertain);
  expect(sent).toEqual(uncertain ? [] : ['Answer from Flow to address, one (3.2)\nWhose address?\nBoth\nSend a copy.']);
  expect(restarted.snapshot()[0].state).toBe(uncertain ? 'going' : 'sent');
});
