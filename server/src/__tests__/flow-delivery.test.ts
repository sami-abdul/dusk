import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { UNCERTAIN } from '../flow/answers.js';

const history = vi.hoisted(() => ({ state: 'open' }));
vi.mock('../collectors/t3.js', async importOriginal => ({
  ...await importOriginal<typeof import('../collectors/t3.js')>(),
  checkThreadExclusionStatus: async () => history.state === 'excluded' ? 'excluded' : 'allowed',
  findOwnT3Message: async () => null,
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
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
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
});
