import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pullBuild } from '@dusk/shared/types';
import { afterEach, expect, it, vi } from 'vitest';
import { accountsBench } from '../__tests__/fakes/bench.js';
import { person, pullAtGitHub, StandInGitHub } from '../__tests__/fixtures/github-pulls.js';
import { anotherMachine, cleanup, cleanUp, dusk, listed } from '../__tests__/fixtures/linked-machine.js';
import { EncryptedTokenStore } from '../connectors/token-store.js';

afterEach(cleanUp);

const URL_OF_7 = 'https://github.com/northwind/website/pull/7';
const ID = pullBuild(URL_OF_7);
const onThread = (snapshot: object) => ({
  modelSelection: { instanceId: 'claudeAgent', model: 'claude-opus-5-6' },
  pullRequests: [{
    host: 'github.com', repository: 'northwind/website', number: 7, url: URL_OF_7, source: 'created',
    snapshot: { state: 'open', title: 'Pay by card', headBranch: 'feat/card', updatedAt: '2026-12-24T08:00:00Z', syncedAt: '2026-12-24T08:01:00Z', isDraft: false, checksState: 'pending', reviewDecision: null, ...snapshot },
  }],
});

it('hears of a linked machine how a pull request stands, a moment after its T3 does', async () => {
  const t3 = await anotherMachine();
  t3.hold(listed('checkout', 'Checkout', onThread({})));
  const inbox = await dusk(t3);
  const known = () => inbox.pulls.known([ID]).get(ID);
  const news = vi.fn();
  inbox.pulls.onNews = news;
  await vi.waitFor(() => expect(known()).toMatchObject({ state: 'open', checks: 'running', branch: 'feat/card' }), { timeout: 5000 });
  expect(inbox.environments.workThread(t3.id, 'checkout')).toMatchObject({ machine: 'Studio', thread: { title: 'Checkout', model: 'Opus 5.6', pulls: [{ url: URL_OF_7, source: 'created' }] } });
  expect([inbox.environments.followsPull(t3.id, ID), inbox.environments.workThread(t3.id, 'nobody'), inbox.environments.workThread('nowhere', 'checkout')]).toEqual([true, null, null]);

  t3.send(t3.updated(listed('checkout', 'Checkout', onThread({ checksState: 'passing', syncedAt: '2026-12-24T08:09:00Z' }))));
  await vi.waitFor(() => expect(news).toHaveBeenCalledWith(new Set([ID])), { timeout: 5000 });
  expect(known()?.checks).toBe('passing');

  // It is known after a restart too, while the machine is off, and gone with the machine.
  await inbox.close();
  const again = await dusk(null, inbox.dbPath);
  expect(again.pulls.known([ID]).get(ID)).toMatchObject({ title: 'Pay by card', checks: 'passing' });
  expect((await again.call('DELETE', `/environments/${t3.id}`)).status).toBe(200);
  expect(again.pulls.known([ID]).size).toBe(0);
}, 20_000);

it('asks the connected GitHub account while a page is open, and forgets what it said on Disconnect', async () => {
  const bench = await accountsBench();
  cleanup.push(() => void vi.unstubAllGlobals(), () => void vi.unstubAllEnvs(), () => bench.close());
  const github = new StandInGitHub(pullAtGitHub(7, { repository: 'northwind/website', asked: [person('lee-park', 'Lee Park')] }));
  bench.services.services.github.instead = async ({ body }) => (body.includes('p0: repository') ? { body: (await github.ask(JSON.parse(body).query))!.body } : undefined);
  await bench.connect('github');
  const known = () => bench.pulls.known([ID]).get(ID);
  await bench.app.listen({ port: 0, host: '127.0.0.1' });
  expect(known()).toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(github.questions).toEqual([]);

  const page = http.get({ port: (bench.app.server.address() as AddressInfo).port, path: '/api/events' });
  cleanup.push(() => void page.destroy());
  await new Promise((resolve) => page.on('response', resolve));
  await vi.waitFor(() => expect(known()).toMatchObject({ state: 'open', asked: [{ name: 'Lee Park' }] }), { timeout: 5000 });
  expect([github.questions, bench.services.strangers]).toEqual([[[7]], []]);

  // Its sign-in ran out for a moment, as on a laptop that wakes up without a network. That is no Disconnect.
  const tokens = new EncryptedTokenStore({ vaultDir: path.join(bench.root, 'connectors') });
  tokens.setToken({ ...tokens.getToken('github')!, expiresAt: '2026-12-24T08:00:00.000Z' });
  expect(bench.sync.linkedAccounts?.trackerAccess().github).toBeNull();
  bench.pulls.takeBoard([]);
  expect(known()?.asked).toHaveLength(1);

  await bench.disconnect('github');
  expect(known()).toBeUndefined();
}, 20_000);
