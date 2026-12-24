import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { createApp } from '../../index.js';
import { pushKey } from '../../services/push.js';
import type { InboxCard } from '../../types.js';
import { FakeServices, type ServiceId } from './services.js';

type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;

const NOWHERE = '/nonexistent/dusk-accounts-bench';

const KEYS: Record<Exclude<ServiceId, 'outlook-zoho'>, Record<string, string>> = {
  github: { apiKey: 'key-github' },
  gitlab: { apiKey: 'key-gitlab' },
  jira: { apiKey: 'key-jira', site: 'northwind.atlassian.net', email: 'dana@example.test' },
  linear: { apiKey: 'key-linear' },
  plane: { apiKey: 'key-plane', workspace: 'northwind' },
  slack: { apiKey: 'key-slack' },
  missive: { apiKey: 'key-missive' },
};

/**
 * The app as it runs, with every outside service made up and the timer off: a test calls `tick` as the
 * 30-second timer does. `restart` closes the app and opens it again on the same folder.
 */
export async function accountsBench(options: AppOptions = {}) {
  const services = new FakeServices();
  vi.stubGlobal('fetch', services.fetch);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-accounts-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(root, 'missing.json'));
  /** What went to the phone, by the titles of the cards. */
  const pushed: string[] = [];
  const claimed = new Set<string>();
  const open = async () => {
    const instance = await createApp({
      dbPath: path.join(root, 'inbox.sqlite'), disableTimer: true, onboardingAutoStart: false,
      ...options,
      configOverride: {
        operatorNames: ['Dana Reyes'], port: 18941, t3DataDir: NOWHERE, t3CliBin: NOWHERE, t3HistoryBin: NOWHERE,
        t3WatchEntry: NOWHERE, vaultDir: NOWHERE, wattsonDir: NOWHERE, linearEnvFile: NOWHERE, planeEnvFile: NOWHERE,
        planeBaseUrl: '', planeWorkspaceSlug: '', ...options.configOverride,
      },
      connectors: {
        setup: { ghSignIn: async () => ({ installed: true, login: 'dana-reyes' }), readAgentFiles: () => [] },
        env: { DUSK_OAUTH_OUTLOOK_ZOHO_CLIENT_ID: 'made-up' },
        syncOnConnect: true,
        oauthTransport: { postForm: async () => ({ status: 200, body: JSON.stringify({ access_token: 'key-outlook-zoho', expires_in: 3600 }) }) },
        ...options.connectors,
      },
    });
    vi.spyOn((instance.sync as unknown as { push: { notifyForCard: (card: InboxCard) => Promise<boolean> } }).push, 'notifyForCard')
      .mockImplementation(async (card) => {
        // Every pass offers each open card, on a slow computer more often, and the push log lets it through once.
        if (claimed.has(pushKey(card))) return false;
        claimed.add(pushKey(card));
        pushed.push(card.title);
        return true;
      });
    return instance;
  };
  const bench = {
    services,
    root,
    pushed,
    ...(await open()),
    /** Connects an account the way the screen does. */
    async connect(id: ServiceId, values: Record<string, string> = {}) {
      if (id === 'outlook-zoho') return bench.signIn(id);
      const res = await bench.app.inject({
        method: 'POST', url: `/api/connectors/${id}/connect`, payload: { method: 'api_key', values: { ...KEYS[id], ...values } },
      });
      if (res.statusCode !== 200) throw new Error(res.body);
    },
    /** Connects an account by signing in at its service. */
    async signIn(id: string) {
      const started = await bench.app.inject({ method: 'POST', url: `/api/connectors/${id}/oauth/start`, payload: {} });
      const done = await bench.app.inject({ method: 'GET', url: `/api/connectors/${id}/oauth/callback?code=made-up&state=${started.json().state}&format=json` });
      if (done.statusCode !== 200) throw new Error(done.body);
    },
    async disconnect(id: string) {
      const res = await bench.app.inject({ method: 'POST', url: `/api/connectors/${id}/revoke`, payload: {} });
      if (res.statusCode !== 200) throw new Error(res.body);
    },
    /** What the 30-second timer does. */
    tick: () => bench.sync.syncNow(true, { cached: true }),
    openCards: () => bench.store.listCards('open').map((card) => card.title),
    health: (id: string) => bench.store.listHealthChecks().find((row) => row.id === id),
    /** Waits until `check` holds, for as long as `limitMs`. */
    async until(check: () => boolean, limitMs = 3000) {
      const end = performance.now() + limitMs;
      while (!check()) {
        if (performance.now() > end) return false;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return true;
    },
    async restart() {
      await bench.app.close();
      Object.assign(bench, await open());
    },
    async close() {
      await bench.app.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
  return bench;
}

export type AccountsBench = Awaited<ReturnType<typeof accountsBench>>;
