import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { FlowFile } from '../adapters/flow.js';
import { UNCERTAIN } from '../flow/answers.js';

const history = vi.hoisted(() => ({ state: 'open' }));
vi.mock('../collectors/t3.js', async importOriginal => ({
  ...await importOriginal<typeof import('../collectors/t3.js')>(),
  checkThreadExclusionStatus: async () => history.state === 'excluded' ? 'excluded' : 'allowed',
  findOwnT3Message: async () => history.state === 'found' ? { live: true, id: 'recovered' } : null,
  runT3Sql: async (_config: unknown, query: string) => ({
    rows: query.includes('AS closed')
      ? history.state === 'deleted' ? [] : [{ closed: history.state === 'archived', waits: history.state === 'approval' }]
      : history.state === 'form' ? [{ turn_item_id: 'pending' }] : [],
    error: history.state === 'offline' ? 'unavailable' : null,
  }),
}));

const headers = { authorization: 'Bearer synthetic-access' };
const url = '/api/flow/answers';
const press = { id: 'p1', entry: 'one', reason: 'Red', answer: 'Retry', words: 'On Tuesday.' };
const outcome = () => server.sync.buildSnapshot().flow!.answers[0];
const sent = { ok: true, stdout: JSON.stringify({ messageId: 'message-one' }), stderr: '' };
const lost = { ok: false, stdout: '', stderr: 'private details', failedBeforeDelivery: false, repeat: true };
let server: AccountsBench;
let dir: string;
const post = (payload: object, undo = false) =>
  server.app.inject({ method: 'POST', url: url + (undo ? '/undo' : ''), headers, payload });
// Let real file checks finish between steps of the simulated retry clock.
let reads: ReturnType<typeof trackReads>;
const trackReads = () => vi.spyOn(FlowFile.prototype, 'latest');
async function tick(ms: number) {
  while (ms > 0) {
    const step = Math.min(ms, 1000);
    await vi.advanceTimersByTimeAsync(step);
    ms -= step;
    while (reads.mock.results.length) {
      const pending = reads.mock.results.map(result => result.value);
      reads.mockClear();
      await Promise.all(pending);
      await new Promise(resolve => setImmediate(resolve));
    }
  }
}

beforeEach(() => {
  reads = trackReads();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-delivery-'));
  history.state = 'open';
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server?.close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function start(enabled = true) {
  const file = path.join(dir, 'flow.json');
  const reader = path.join(dir, 'reader');
  fs.writeFileSync(reader, '');
  fs.writeFileSync(file, JSON.stringify({
    version: 1, made: '2027-03-02', threads: { lead: 'thread-1' },
    products: [{ id: 'shop' }], points: [{ id: 'one', product: 'shop', title: 'Order', state: 'stuck', why: { reason: 'Red' } }],
    questions: [{ question: 'Run it?', reason: 'Red', answers: [{ label: 'Retry' }] }],
  }));
  server = await accountsBench({ configOverride: { apiToken: 'synthetic-access', flowFile: enabled ? file : undefined,
    t3DataDir: dir, t3HistoryBin: reader } });
  await server.app.ready();
  if (enabled && !server.sync.flow?.health) await new Promise<void>(resolve => {
    const off = server.sync.subscribe(() => { if (server.sync.flow?.health) { off(); resolve(); } });
  });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(server.environments, 'hangs').mockResolvedValue(false);
  vi.spyOn(server.environments, 'openAsk').mockReturnValue('open-ask');
  return vi.spyOn(server.environments, 'localReply').mockResolvedValue(sent);
}

function replaceThread() {
  const file = path.join(dir, 'flow.json');
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  list.threads.lead = 'thread-2';
  fs.writeFileSync(file + '.next', JSON.stringify(list));
  fs.renameSync(file + '.next', file);
}

it('answers the new ID when the program replaces the file before the next poll', async () => {
  const send = await start();
  replaceThread();
  await post(press);
  expect(server.sync.flow!.list!.threads[0].id).toBe('thread-1');
  await tick(5000);
  expect(send).toHaveBeenCalledExactlyOnceWith('thread-2', 'Answer from Flow to one\nRun it?\nRetry\nOn Tuesday.');
  expect(outcome().state).toBe('sent');
});

it('returns the answer when the ID changes during the last T3 check', async () => {
  const send = await start();
  vi.mocked(server.environments.hangs).mockImplementation(async () => {
    replaceThread();
    return false;
  });
  await post(press);
  await tick(5000);
  expect(send).not.toHaveBeenCalled();
  expect(outcome()).toMatchObject({ state: 'back', words: press.words, why: 'This has changed since you answered. Look at it again.' });
});

it('waits when the file disappears after claim and sends once after it returns', async () => {
  const send = await start();
  const file = path.join(dir, 'flow.json');
  vi.mocked(server.environments.hangs).mockImplementationOnce(async () => {
    fs.renameSync(file, file + '.away');
    return false;
  });
  await post(press);
  await tick(5000);
  expect(send).not.toHaveBeenCalled();
  expect(outcome()).toMatchObject({ state: 'going', words: press.words });
  fs.renameSync(file + '.away', file);
  await tick(3000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(outcome().state).toBe('sent');
});

it('does not use the last good file while the replacement is broken', async () => {
  const send = await start();
  await post(press);
  fs.writeFileSync(path.join(dir, 'flow.json'), '{');
  await tick(125_000);
  const problem = server.sync.flow!.health!.summary.split(' Flow still shows')[0];
  expect(problem).toContain('JSON');
  expect(outcome()).toMatchObject({ state: 'back', words: press.words, why: 'Nothing went out, because the newest list could not be read. ' + problem });
  expect(send).not.toHaveBeenCalled();
});

it('can confirm a lost reply but cannot send again while the file is missing', async () => {
  const send = await start();
  vi.spyOn(server.environments, 'namesReplies').mockReturnValue(true);
  send.mockResolvedValueOnce(lost);
  await post(press);
  await tick(5000);
  fs.unlinkSync(path.join(dir, 'flow.json'));
  await tick(3000);
  expect(server.sync.flow!.health?.state).toBe('degraded');
  expect(outcome().state).toBe('going');
  expect(send).toHaveBeenCalledTimes(1);
  history.state = 'found';
  await tick(3000);
  expect(outcome().state).toBe('sent');
  expect(send).toHaveBeenCalledTimes(1);
  expect(server.store.listRecentAudit().filter(entry => entry.action === 'flow_answer')).toHaveLength(1);
});

it('does not start a keeper or send without a setting', async () => {
  const send = await start(false);
  expect((await post(press)).statusCode).toBe(404);
  expect((await post(press, true)).statusCode).toBe(404);
  expect(server.store.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'flow_answers'").get()).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});

it('requires access and valid bodies, checks the reason and honours early Undo', async () => {
  const send = await start();
  for (const route of [url, url + '/undo']) {
    expect((await server.app.inject({ method: 'POST', url: route, payload: press })).statusCode).toBe(401);
  }
  for (const body of [{}, { ...press, ask: 'ask' }, { id: 'p', entry: 'one', words: '   ' }]) {
    expect((await post(body)).statusCode).toBe(400);
  }
  expect((await post({}, true)).statusCode).toBe(400);
  expect((await post({ ...press, reason: 'Late' })).json()).toEqual({ error: 'This has changed since you answered. Look at it again.' });
  expect((await post(press, true)).json()).toEqual({ fate: 'undone' });
  expect((await post(press)).statusCode).toBe(409);
  await tick(6000);
  expect(send).not.toHaveBeenCalled();
});

it('uses one named message through a lost reply and leaves the thread question open', async () => {
  const send = await start();
  vi.spyOn(server.environments, 'namesReplies').mockReturnValue(true);
  send.mockResolvedValueOnce(lost);
  const payload = { ...press, thread: 'wrong', question: 'Wrong?', title: 'Wrong', about: 'Wrong' };
  expect((await post(payload)).json()).toEqual({ taken: true });
  expect((await post(payload)).json()).toEqual({ taken: true });
  expect((await post({ ...press, id: 'different' })).statusCode).toBe(409);
  await tick(5000);
  expect(outcome().state).toBe('going');
  expect((await post(press, true)).json()).toEqual({ fate: 'going' });
  await tick(3000);
  expect(outcome().state).toBe('sent');
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send.mock.calls[0]).toEqual(['thread-1', 'Answer from Flow to one\nRun it?\nRetry\nOn Tuesday.',
    { ids: { commandId: expect.any(String), messageId: expect.any(String) }, settled: true }]);
  expect(server.store.repliesLeavingAskOpen('thread-1')[0].askId).toBe('open-ask');
  expect(server.store.listRecentAudit().filter(entry => entry.action === 'flow_answer')).toHaveLength(1);
});

it.each(['archived', 'deleted', 'excluded', 'form', 'approval'])('never sends into a thread marked %s', async state => {
  const send = await start();
  history.state = state;
  await post(press);
  await tick(5000);
  expect(outcome()).toMatchObject({ state: 'back', why: expect.any(String), words: press.words });
  expect(server.store.db.prepare('SELECT 1 FROM dispatched_replies').get()).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});

it('sends through the command after the reader returns', async () => {
  const send = await start();
  history.state = 'offline';
  await post(press);
  await tick(30_000);
  expect(outcome().state).toBe('going');
  expect(send).not.toHaveBeenCalled();
  history.state = 'open';
  await tick(3000);
  expect(send).toHaveBeenCalledExactlyOnceWith('thread-1', 'Answer from Flow to one\nRun it?\nRetry\nOn Tuesday.');
  expect(outcome().state).toBe('sent');
});

it('does not repeat the command when it may have arrived and never shows raw errors', async () => {
  const send = await start();
  send.mockResolvedValue(lost);
  await post(press);
  await tick(125_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(outcome()).toMatchObject({ state: 'back', why: UNCERTAIN });
  expect(server.store.db.prepare('SELECT 1 FROM dispatched_replies').get()).toBeDefined();
});

it('accepts 100 characters in press and Undo IDs and refuses 101', async () => {
  await start();
  for (const undo of [false, true]) {
    expect((await post({ ...press, id: 'x'.repeat(101) }, undo)).statusCode).toBe(400);
    expect((await post({ ...press, id: 'x'.repeat(100) }, undo)).statusCode).toBe(200);
  }
});

it.each(['found', 'named', 'command'])('rechecks the dispatch record after a crash, %s', async mode => {
  const send = await start();
  vi.spyOn(server.environments, 'namesReplies').mockReturnValue(mode === 'named');
  send.mockResolvedValue(lost);
  await post(press);
  await tick(5000);
  expect(send).toHaveBeenCalledTimes(1);
  // Restore the point where postNote has written the transport IDs but Dusk has not heard back.
  server.store.db.prepare("UPDATE flow_answers SET why = NULL, due = until WHERE id = ?").run(press.id);
  await server.restart();
  await server.app.ready();
  if (!server.sync.flow?.health) await new Promise<void>(resolve => {
    const off = server.sync.subscribe(() => { if (server.sync.flow?.health) { off(); resolve(); } });
  });
  history.state = mode;
  vi.spyOn(server.environments, 'namesReplies').mockReturnValue(true);
  vi.spyOn(server.environments, 'hangs').mockResolvedValue(false);
  const retry = vi.spyOn(server.environments, 'localReply').mockResolvedValue(sent);
  await tick(3000);
  if (mode === 'command') {
    expect(outcome().state).toBe('going');
    await tick(117_000);
    expect(outcome()).toMatchObject({ state: 'back', why: UNCERTAIN });
  } else {
    expect(outcome().state).toBe('sent');
    expect(server.store.listRecentAudit().filter(a => a.action === 'flow_answer')).toHaveLength(1);
  }
  if (mode === 'named') expect(retry.mock.calls).toEqual(send.mock.calls);
  else expect(retry).not.toHaveBeenCalled();
});

it('keeps a command record after an unexpected failure in the transport', async () => {
  const send = await start();
  send.mockRejectedValue(new Error('Connection closed'));
  await post(press);
  await tick(125_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(outcome()).toMatchObject({ state: 'back', why: UNCERTAIN });
  expect(server.store.db.prepare('SELECT 1 FROM dispatched_replies').get()).toBeDefined();
});
