import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MaintenanceAnswer, MaintenanceChat, MaintenanceThing } from '@dusk/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Reading } from '../maintenance/question.js';
import { startIds } from '../t3-host/reply-ids.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make } from './fakes/services.js';
import { networks, standInT3, type StandIn } from './stand-in-t3.js';

/* What the maintenance agent cannot do itself goes to an agent in T3. The T3 and the tracker are made up. */

const cleanup: (() => void | Promise<void>)[] = [];
let net: ReturnType<typeof networks>;
let bench: AccountsBench;
let laptop: StandIn;
let reading: Partial<Reading>;
const PATIENT = { timeout: 5000 };

const ask = async (method: 'GET' | 'POST', url: string, payload?: object) => {
  const res = await bench.app.inject({ method, url, payload });
  return { status: res.statusCode, ...res.json() };
};

beforeEach(async () => {
  net = networks(cleanup);
  laptop = await standInT3('laptop', cleanup);
  Object.assign(laptop.state, { messages: [], label: 'Laptop' });
  await net.lead('https://laptop.example.ts.net', laptop);
  const data = mkdtempSync(path.join(os.tmpdir(), 'maintenance-'));
  cleanup.push(() => rmSync(data, { recursive: true, force: true }));
  writeFileSync(path.join(data, 'environment-id'), 'laptop');
  writeFileSync(path.join(data, 'server-runtime.json'), JSON.stringify({ port: laptop.port }));
  bench = await accountsBench({
    configOverride: { t3EnvironmentId: 'laptop', t3DataDir: data },
    readMaintenance: async () => ({ data: { say: '', changes: [], look: [], options: [], agent: '', opens: [], ...reading } }),
  });
  bench.services.linear.mine.push(make.linearIssue(1));
  await bench.connect('linear');
  await bench.tick();
  expect(await ask('POST', '/api/environments/pair', { mode: 'direct', url: laptop.origin, environmentId: 'laptop', code: laptop.code })).toMatchObject({ status: 200 });
  await vi.waitFor(async () => {
    await ask('POST', '/api/environments/probe-all');
    expect((await ask('GET', '/api/environments')).environments.find((one: { id: string }) => one.id === 'laptop')?.status).toBe('online');
  }, PATIENT);
});
afterEach(async () => {
  await bench?.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
});

const answers = async () => ((await ask('GET', '/api/maintenance')) as unknown as MaintenanceChat).messages.filter((one): one is MaintenanceAnswer => one.from === 'agent');
/** Says it, and gives back what came of it. */
async function tell(text: string, about: MaintenanceThing | null = null) {
  const { id: chat } = (await ask('GET', '/api/maintenance')) as unknown as MaintenanceChat;
  const id = randomUUID();
  expect(await ask('POST', '/api/maintenance/say', { chat, id, text, about, timeZone: 'UTC' })).toMatchObject({ status: 200 });
  return vi.waitFor(async () => {
    const answer = (await answers()).find(({ to }) => to === id)!;
    expect(answer.state).toBe('ready');
    return answer;
  }, PATIENT);
}

it('starts one agent with the words as its order, and shows how it stands', async () => {
  reading = { agent: 'Ask the team in Linear for the numbers.' };
  const answer = await tell('Get me the numbers of November');
  expect(answer).toMatchObject({ text: '', done: [], agents: [{ title: 'Ask the team in Linear for the numbers.', cardId: null }] });
  const [made, ...others] = laptop.state.started;
  const { text } = made.initialMessage as { text: string };
  expect(others).toEqual([]);
  expect(made).toMatchObject({ projectId: 'project-1', threadId: startIds('laptop', 'project-1', answer.id, 'Get me the numbers of November').threadId });
  expect(text.startsWith('Get me the numbers of November\n\n---\n')).toBe(true);
  expect(text).toContain('Ask the team in Linear for the numbers.');
  expect(text).toContain('Write to nobody by your own choice');
  await vi.waitFor(async () => expect((await answers())[0].agents[0]).toMatchObject({ state: 'working', threadLink: `t3-thread://v2/laptop/${made.threadId as string}` }), PATIENT);
  await bench.restart();
  expect((await answers())[0].agents).toMatchObject([{ title: 'Ask the team in Linear for the numbers.' }]);
  expect(laptop.state.started).toHaveLength(1);
});

it('lets the agent for a card without a thread belong to that card, and starts no second one there', async () => {
  const card = () => bench.sync.buildSnapshot().cards.find(({ kind }) => kind === 'tracker_triage')!;
  reading = { agent: 'Set the task to done in Linear.' };
  const about = { kind: 'card', id: card().id } as const;
  const first = await tell('This is done', about);
  expect(first.agents).toMatchObject([{ cardId: card().id, state: card().request!.state }]);
  expect(card().request).toMatchObject({ words: 'This is done', machine: 'Laptop' });
  expect((await tell('And give it to Sam', about)).done).toMatchObject([
    { text: 'No agent started', state: 'refused', why: 'An agent works on this card already. Write to it there.' },
  ]);
  expect(laptop.state.started).toHaveLength(1);
});
