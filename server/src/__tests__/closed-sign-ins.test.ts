import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClosedReason, ConnectorSetupResponse } from '@dusk/shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GhApi } from '../linked-accounts/index.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make } from './fakes/services.js';

/** The file of saved keys and sign-ins cannot be opened, with every outside service made up. */

let bench: AccountsBench;
/** What GitHub lists for the GitHub CLI. */
let pulls: object[] = [];
const ghApi: GhApi = async (asked) => (asked === 'graphql' ? null : { status: 200, body: { total_count: pulls.length, items: pulls } });
const open = async (options: Parameters<typeof accountsBench>[0] = {}) => {
  bench = await accountsBench({ linkedAccounts: { ghApi }, ...options });
};
afterEach(async () => {
  pulls = [];
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const folder = () => path.join(bench.root, 'connectors');
const vault = () => path.join(folder(), 'connectors.vault.enc');
const key = () => path.join(folder(), 'connectors.key');

const WHY: Record<ClosedReason, string> = {
  key_missing: 'The file connectors.key, which opens them, is missing.',
  damaged: 'The files connectors.vault.enc and connectors.key are damaged or do not belong together.',
  no_access: 'This computer does not let Dusk read them.',
};
const REASONS = Object.keys(WHY) as ClosedReason[];
const PRESSED = 'Dusk cannot open your saved keys and sign-ins, so nothing was done. Open Settings, Connectors to put it right.';

/** Shuts the file one way, and starts Dusk again as after a move or an update. */
async function shut(reason: ClosedReason) {
  if (reason === 'key_missing') fs.rmSync(key());
  if (reason === 'damaged') fs.writeFileSync(vault(), '{}');
  if (reason === 'no_access') {
    // A folder in its place cannot be read as a file by anybody, while root reads what chmod shuts.
    fs.renameSync(vault(), path.join(bench.root, 'aside'));
    fs.mkdirSync(vault());
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await bench.restart();
}

const get = (url: string) => bench.app.inject({ method: 'GET', url });
const post = (url: string, payload: object = {}) => bench.app.inject({ method: 'POST', url, payload });
async function setup(): Promise<ConnectorSetupResponse> {
  const res = await get('/api/connectors/setup');
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
const tool = async (id: string) => (await setup()).services.find((one) => one.id === id);
const throughTheCli = () => post('/api/connectors/github/connect', { method: 'gh_cli' });
const shows = (text: string) => () => bench.openCards().some((title) => title.includes(text));
const repair = () => bench.openCards().filter((title) => title === 'Dusk cannot open your saved keys and sign-ins');

describe('saved keys and sign-ins that cannot be opened', () => {
  it.each(REASONS)('keep every tool on the list, and the list says why (%s)', async (reason) => {
    await open();
    for (const id of ['linear', 'outlook-zoho'] as const) await bench.connect(id);
    await throughTheCli();
    const before = (await setup()).services.map((one) => one.id).sort();
    await shut(reason);
    const now = await setup();
    expect(now.services.map((one) => one.id).sort()).toEqual(before);
    expect(now.closed).toEqual({ reason, why: WHY[reason], folder: folder() });
    expect(now.services.filter((one) => one.locked).map((one) => one.id).sort()).toEqual(['linear', 'outlook-zoho']);
    expect(await tool('linear')).toMatchObject({ status: 'connected', authMode: 'api_key', methods: [], intake: null });
    expect(await tool('github')).toMatchObject({ status: 'connected', authMode: 'gh_cli' });
    // A key cannot be saved now, so no form asks for one.
    expect(await tool('slack')).toMatchObject({ status: 'disconnected', methods: [] });
    const all = await get('/api/connectors');
    expect(all.statusCode).toBe(200);
    expect(all.json().connectors.find((one: { id: string }) => one.id === 'linear')).toMatchObject({ status: 'connected' });
    expect((await get('/api/connectors/health')).statusCode).toBe(200);
    expect((await post('/api/connectors/machine-check', { consent: true })).statusCode).toBe(200);
  });

  it('answer every press that needs them in plain words, and nothing is asked or changed', async () => {
    await open();
    bench.services.linear.mine.push(make.linearIssue(1));
    await bench.connect('linear');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 1)).toBe(true);
    await shut('damaged');
    const asked = () => Object.values(bench.services.services).reduce((sum, one) => sum + one.requests.length, 0);
    const before = asked();
    const presses: [string, object?][] = [
      ['/api/connectors/linear/connect', { method: 'api_key', values: { apiKey: 'key-linear' } }],
      ['/api/connectors/gitlab/connect', { method: 'api_key', values: { apiKey: 'key-gitlab' } }],
      ['/api/connectors/outlook-zoho/oauth/start'],
      ['/api/connectors/linear/sign-in', { origin: 'http://127.0.0.1:18941' }],
      ['/api/connectors/linear/probe'],
      ['/api/connectors/linear/revoke'],
      [`/api/trackers/${encodeURIComponent(bench.store.listTrackerItems()[0].id)}/mutate`, { close: true }],
    ];
    for (const [url, payload] of presses) {
      const res = await post(url, payload);
      expect([url, res.statusCode, res.json().error]).toEqual([url, 409, PRESSED]);
    }
    expect(asked()).toBe(before);
    expect(fs.readFileSync(vault(), 'utf8')).toBe('{}');
    expect(await tool('linear')).toMatchObject({ status: 'connected', locked: true });
    expect(bench.store.listTrackerItems()).toHaveLength(1);
  });

  it('do not hold up GitHub through its CLI, which keeps nothing there', async () => {
    await open();
    pulls = [make.githubPull(1)];
    await bench.connect('linear');
    await shut('damaged');
    expect((await throughTheCli()).statusCode).toBe(200);
    expect(await bench.until(shows('Pull request 1'))).toBe(true);
    pulls = [...pulls, make.githubPull(2)];
    await bench.tick();
    expect(await bench.until(shows('Pull request 2'))).toBe(true);
    expect(await tool('github')).toMatchObject({ status: 'connected', intake: { state: 'read' } });
    expect((await post('/api/connectors/github/probe')).json()).toMatchObject({ ok: true });
    // Workstreams keeps it too, and Linear's rows wait for its key.
    expect(bench.sync.linkedAccounts!.trackerAccess()).toMatchObject({ github: { generation: expect.any(Number) }, linear: { waiting: true }, plane: null });
    expect((await post('/api/connectors/github/revoke')).statusCode).toBe(200);
    expect(await tool('github')).toMatchObject({ status: 'disconnected' });
    expect(await bench.until(() => !shows('Pull request')())).toBe(true);
  });

  it('let a GitHub that is connected with a key wait, so Workstreams keeps what it brought', async () => {
    await open();
    await bench.connect('github');
    await shut('damaged');
    expect(bench.sync.linkedAccounts!.trackerAccess().github).toEqual({ generation: expect.any(Number), route: expect.any(Object) });
  });

  it('are one row in Health and one card, which go once the file opens again', async () => {
    await open();
    for (const id of ['gitlab', 'linear', 'slack'] as const) await bench.connect(id);
    const good = fs.readFileSync(vault(), 'utf8');
    await shut('damaged');
    for (let round = 0; round < 2; round++) await bench.tick();
    expect(await bench.until(() => repair().length === 1)).toBe(true);
    expect(bench.health('linked:collection')).toMatchObject({
      state: 'broken', repairHint: 'Open Settings, Connectors.',
      summary: `Dusk cannot open your saved keys and sign-ins. ${WHY.damaged} Linear, GitLab and Slack are not read until that is put right.`,
    });
    // Nobody has to sign in again for this, so no card asks for it.
    expect(bench.openCards().filter((title) => /^Connect .+ again$/.test(title))).toEqual([]);
    fs.writeFileSync(vault(), good);
    await bench.tick();
    expect(await bench.until(() => bench.health('linked:collection') === undefined && repair().length === 0)).toBe(true);
    expect(await tool('linear')).toMatchObject({ status: 'connected', intake: { state: 'read' } });
    fs.writeFileSync(vault(), '{}');
    await bench.tick();
    expect(await bench.until(() => repair().length === 1)).toBe(true);
  });

  it('are no trouble in Health while no tool needs them', async () => {
    await open();
    await bench.connect('linear');
    await bench.disconnect('linear');
    await shut('damaged');
    await throughTheCli();
    await bench.tick();
    expect(await bench.until(() => bench.health('linked:github') !== undefined)).toBe(true);
    expect(bench.health('linked:collection')).toBeUndefined();
    expect(repair()).toEqual([]);
    expect((await setup()).closed?.reason).toBe('damaged');
  });

  it('leave out a tracker that is read with the key in its settings file', async () => {
    const settings = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-linear-env-'));
    const linearEnvFile = path.join(settings, 'linear.env');
    await open({ configOverride: { linearEnvFile } });
    for (const id of ['linear', 'slack'] as const) await bench.connect(id);
    fs.writeFileSync(linearEnvFile, 'LINEAR_API_KEY=key-linear\n');
    bench.services.linear.mine.push(make.linearIssue(1));
    await shut('damaged');
    await bench.tick();
    expect(await bench.until(() => bench.store.listTrackerItems().length === 1)).toBe(true);
    expect(await bench.until(() => bench.health('linked:collection')?.summary.includes('Slack is not read until') === true)).toBe(true);
    const linear = await tool('linear');
    expect(linear).toMatchObject({ status: 'connected', authMode: 'settings_file' });
    expect(linear).not.toHaveProperty('locked');
    // A new file has no key for either of them, and only one of them needs it.
    expect((await post('/api/connectors/new-file')).statusCode).toBe(200);
    for (let round = 0; round < 2; round++) await bench.tick();
    expect(await bench.until(shows('Connect Slack again'))).toBe(true);
    expect(shows('Connect Linear again')()).toBe(false);
    expect(await tool('linear')).toMatchObject({ status: 'connected', authMode: 'settings_file' });
    fs.rmSync(settings, { recursive: true, force: true });
  });

  it('end a sign-in in the browser before the service is asked for a session', async () => {
    const postForm = vi.fn(async () => ({ status: 200, body: JSON.stringify({ access_token: 'key-outlook-zoho', expires_in: 3600 }) }));
    await open({ connectors: { oauthTransport: { postForm } } });
    await bench.connect('linear');
    const { state } = (await post('/api/connectors/outlook-zoho/oauth/start')).json();
    fs.writeFileSync(vault(), '{}');
    const back = await get(`/api/connectors/outlook-zoho/oauth/callback?code=made-up&state=${state}&format=json`);
    expect([back.statusCode, back.json().error]).toEqual([409, PRESSED]);
    expect(postForm).not.toHaveBeenCalled();
  });
});

describe('files that opened', () => {
  it('are not read again while they stay the same, and a damaged one is noticed at once', async () => {
    await open();
    await bench.connect('linear');
    await bench.tick();
    const why = () => bench.sync.linkedAccounts!.closed()?.error.reason ?? null;
    const reads = vi.spyOn(fs, 'readFileSync');
    expect([why(), why()]).toEqual([null, null]);
    expect(reads).not.toHaveBeenCalled();
    fs.writeFileSync(vault(), '{}');
    expect([why(), why()]).toEqual(['damaged', 'damaged']);
  });
});

describe('the way back', () => {
  it.each(REASONS)('is a new file on a press, with the old one kept beside it (%s)', async (reason) => {
    await open();
    bench.services.fill();
    for (const id of ['gitlab', 'linear', 'outlook-zoho'] as const) await bench.connect(id);
    expect(await bench.until(() => shows('To-do 1')() && bench.store.listTrackerItems().length === 1)).toBe(true);
    await shut(reason);
    const old = reason === 'no_access' ? null : fs.readFileSync(vault());
    const res = await post('/api/connectors/new-file');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).not.toHaveProperty('closed');
    const [aside, ...more] = fs.readdirSync(folder()).filter((name) => name.startsWith('connectors.vault.enc.old-'));
    expect(more).toEqual([]);
    if (old) expect(fs.readFileSync(path.join(folder(), aside)).equals(old)).toBe(true);
    for (const id of ['gitlab', 'linear', 'outlook-zoho']) expect(await tool(id)).toMatchObject({ status: 'expired', gone: true });
    // What each tool brought in stays, and each asks for itself.
    expect(await bench.until(() => shows('Connect GitLab again')() && repair().length === 0)).toBe(true);
    expect(shows('To-do 1')()).toBe(true);
    expect(bench.store.listTrackerItems()).toHaveLength(1);

    await bench.connect('linear');
    expect(await tool('linear')).toMatchObject({ status: 'connected' });
    expect(await tool('linear')).not.toHaveProperty('gone');
    await bench.restart();
    expect((await setup()).closed).toBeUndefined();
    expect(await tool('linear')).toMatchObject({ status: 'connected' });
  });

  it('leaves a file alone that opens by now', async () => {
    await open();
    await bench.connect('linear');
    const before = fs.readFileSync(vault());
    expect((await post('/api/connectors/new-file')).statusCode).toBe(200);
    expect(fs.readFileSync(vault()).equals(before)).toBe(true);
    expect(await tool('linear')).toMatchObject({ status: 'connected' });
  });

  it('is the old folder put back, also with another key and while Dusk runs', async () => {
    await open();
    await bench.connect('linear');
    const copy = path.join(bench.root, 'copy');
    fs.cpSync(folder(), copy, { recursive: true });
    await shut('key_missing');
    await post('/api/connectors/new-file');
    await bench.connect('gitlab');
    expect(fs.readFileSync(key()).equals(fs.readFileSync(path.join(copy, 'connectors.key')))).toBe(false);
    fs.cpSync(copy, folder(), { recursive: true });
    // The list knows it at once. It does not say that Linear refused the key.
    expect(await tool('linear')).toMatchObject({ status: 'connected' });
    await bench.tick();
    expect(await setup()).not.toHaveProperty('closed');
    expect(await tool('linear')).toMatchObject({ status: 'connected' });
    expect(bench.sync.linkedAccounts!.trackerAccess().linear).toMatchObject({ authorization: 'key-linear' });
    // What was connected since is not in the old file.
    expect(await tool('gitlab')).toMatchObject({ status: 'expired', gone: true });
  });

  it('brings back no tool that was disconnected since, or connected without a saved key', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const settings = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-linear-env-'));
    const linearEnvFile = path.join(settings, 'linear.env');
    await open({ configOverride: { linearEnvFile } });
    for (const id of ['github', 'gitlab', 'linear', 'outlook-zoho'] as const) await bench.connect(id);
    const copy = path.join(bench.root, 'copy');
    fs.cpSync(folder(), copy, { recursive: true });
    await shut('key_missing');
    await post('/api/connectors/new-file');
    for (const id of ['gitlab', 'outlook-zoho']) await bench.disconnect(id);
    await throughTheCli();
    fs.writeFileSync(linearEnvFile, 'LINEAR_API_KEY=key-linear-file\n');
    expect((await post('/api/connectors/linear/connect', { method: 'settings_file' })).statusCode).toBe(200);
    fs.cpSync(copy, folder(), { recursive: true });
    // The sign-in in it has run out meanwhile.
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    for (let round = 0; round < 2; round++) await bench.tick();
    for (const id of ['gitlab', 'outlook-zoho']) {
      expect((await post(`/api/connectors/${id}/probe`)).json()).toMatchObject({ ok: false, probe: { status: 'disconnected' } });
      expect(await tool(id)).toMatchObject({ status: 'disconnected', accountLabel: null });
    }
    expect((await post('/api/connectors/github/probe')).json()).toMatchObject({ ok: true });
    expect(await tool('github')).toMatchObject({ status: 'connected', authMode: 'gh_cli' });
    expect(await tool('linear')).toMatchObject({ status: 'connected', authMode: 'settings_file' });
    // The key Linear had in the old file is not used beside the one in its settings file.
    expect(bench.sync.linkedAccounts!.trackerAccess().linear).toBeNull();
    const listed = (await get('/api/connectors')).json().connectors as { id: string; status: string }[];
    expect(listed.filter((one) => one.status !== 'disconnected').map((one) => one.id).sort()).toEqual(['github', 'linear']);
    expect(bench.openCards()).toEqual([]);
    fs.rmSync(settings, { recursive: true, force: true });
  });

  it('is the right key put back while Dusk runs with another one', async () => {
    await open();
    for (const id of ['linear', 'gitlab'] as const) await bench.connect(id);
    const right = fs.readFileSync(key());
    fs.writeFileSync(key(), `${Buffer.alloc(32, 7).toString('base64')}\n`);
    await bench.restart();
    await bench.tick();
    expect((await setup()).closed?.reason).toBe('damaged');
    fs.writeFileSync(key(), right);
    expect(await setup()).not.toHaveProperty('closed');
    // Nobody asked either of them meanwhile, so neither row says that reading it failed.
    for (const id of ['linear', 'gitlab']) {
      expect(await tool(id)).toMatchObject({ status: 'connected', intake: { state: 'reading', line: 'Reading what waits on you…' } });
    }
    await bench.tick();
    for (const id of ['linear', 'gitlab']) expect(await tool(id)).toMatchObject({ status: 'connected', intake: { state: 'read' } });
  });

  it.skipIf(process.getuid?.() === 0)('says so when nothing can be written there', async () => {
    await open();
    await bench.connect('linear');
    await shut('damaged');
    fs.chmodSync(folder(), 0o500);
    try {
      const res = await post('/api/connectors/new-file');
      expect([res.statusCode, res.json().error]).toEqual([
        409, `Dusk could not start a new file in ${folder()}. Check that it may write there, then try again.`,
      ]);
      expect(fs.readFileSync(vault(), 'utf8')).toBe('{}');
    } finally {
      fs.chmodSync(folder(), 0o700);
    }
  });
});

describe('one account that cannot be asked for another reason', () => {
  it('is that account\'s own trouble, and its row does not say for ever that it is being read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    await open();
    bench.services.fill();
    for (const id of ['gitlab', 'slack'] as const) await bench.connect(id);
    expect(await bench.until(shows('To-do 1'))).toBe(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const renew = bench.sync.linkedAccounts!.refreshExpired.bind(bench.sync.linkedAccounts);
    const fails = vi.spyOn(bench.sync.linkedAccounts!, 'refreshExpired').mockImplementation(async (only) => {
      if (only === 'gitlab') throw new Error('made up');
      return renew(only);
    });
    await bench.connect('gitlab');
    expect(await bench.until(() => bench.health('linked:gitlab')?.state === 'degraded')).toBe(true);
    expect(await tool('gitlab')).toMatchObject({
      status: 'connected', intake: { state: 'failed', line: 'Dusk could not read GitLab just now. It tries again by itself.' },
    });
    expect(bench.health('linked:gitlab')?.summary).toBe('GitLab could not be read. Its cards stay as they were.');
    expect(bench.health('linked:collection')).toBeUndefined();
    expect(shows('To-do 1')()).toBe(true);
    expect(warn.mock.calls.some(([text]) => String(text).includes('gitlab could not be read'))).toBe(true);
    // It counts like one whose service does not answer: an alert when it lasts, which goes once it is read.
    for (let round = 0; round < 2; round++) {
      expect(shows('Nothing new from GitLab for a while')()).toBe(false);
      vi.setSystemTime(Date.now() + 8 * 60_000);
      await bench.tick();
    }
    expect(bench.health('linked:slack')?.state).toBe('ok');
    expect(shows('Nothing new from GitLab for a while')()).toBe(true);
    fails.mockRestore();
    await bench.tick();
    expect(shows('Nothing new from GitLab for a while')()).toBe(false);
    expect(shows('To-do 1')()).toBe(true);
  });
});
