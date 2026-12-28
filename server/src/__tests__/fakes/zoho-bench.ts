import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { accountsBench, type AccountsBench } from './bench.js';
import { FakeZoho } from './zoho.js';

/** The app with a made-up Zoho, a clock that a test moves, and everything that was written to a log. */
export let zoho: FakeZoho;
export let bench: AccountsBench;
export const logged: string[] = [];
const START = Date.parse('2026-12-28T09:00:00.000Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

type Options = NonNullable<Parameters<typeof accountsBench>[0]>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  zoho = new FakeZoho();
  logged.length = 0;
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...words) => void logged.push(words.map(String).join(' ')));
});
afterEach(async () => {
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

export async function start(options: Options = {}) {
  bench = await accountsBench({ ...options, connectors: { ...options.connectors, signIn: { fetch: (...args: Parameters<typeof fetch>) => zoho.fetch(...args), againMs: 0 } } });
  return bench;
}

export const wait = (ms: number) => void vi.setSystemTime(Date.now() + ms);

export const connect = async (values: Record<string, string | undefined> = zoho.form()) => {
  const res = await bench.app.inject({ method: 'POST', url: '/api/connectors/zoho-mail/connect', payload: { method: 'api_key', values } });
  return { status: res.statusCode, ...(res.json() as { error?: string }) };
};

export const row = async () => {
  const { services } = (await bench.app.inject({ url: '/api/connectors/setup' })).json() as import('@dusk/shared/types').ConnectorSetupResponse;
  return services.find(({ id }) => id === 'zoho-mail')!;
};

/** The app with a connected mailbox, whose first look is over. */
export async function connected(options: Options = {}) {
  await start(options);
  expect(await connect()).toMatchObject({ status: 200 });
  await bench.sync.accountChanged('zoho-mail');
}

/** The next look, a minute later. */
export async function look(ms = MINUTE) {
  wait(ms);
  await bench.tick();
}

const all = () => bench.store.listLinkedMails('zoho-mail');
/** The subjects of what waits, newest first. */
export const waits = () => all().filter(({ state }) => state === 'needs_reply').map(({ id }) => bench.store.getCommsById(id)!)
  .sort((a, b) => b.lastInboundAt!.localeCompare(a.lastInboundAt!)).map(({ subject }) => subject);
export const item = (mail: { id: string }) => bench.store.getCommsById(`linked:zoho-mail:7000000001-${mail.id}`)!;

/** Fails when any secret that Zoho gave out, or that the person pasted, stands somewhere in the clear. */
export async function expectNoSecrets() {
  const files = fs.readdirSync(bench.root, { recursive: true, withFileTypes: true }).filter((file) => file.isFile()).map((file) => fs.readFileSync(path.join(file.parentPath, file.name), 'latin1'));
  const answers = await Promise.all(['/api/connectors', '/api/connectors/setup', '/api/connectors/health', '/api/snapshot', '/api/health'].map(async (url) => (await bench.app.inject({ url })).body));
  const everything = [...files, ...answers, ...logged].join('\n');
  for (const secret of zoho.secrets) expect(everything.includes(secret), 'a secret stands in the clear').toBe(false);
}
