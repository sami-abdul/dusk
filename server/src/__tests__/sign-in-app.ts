import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConnectorPublicItem, ConnectorsOverviewResponse, SignInStartResponse, SignInStatus } from '@dusk/shared/types';
import { expect, vi } from 'vitest';
import type { HealthProbeRequest } from '../connectors/health-monitor.js';
import { SIGN_IN_SERVICE_IDS, type SignInServiceId } from '../connectors/sign-in/services.js';
import { createApp } from '../index.js';
import { personToday } from '../person-time.js';
import type { WorkspaceDefinition } from '../types.js';
import { FakeCompanies, fakeIssue, fakeTodo, fetchWithKeys, pressOnPage } from './fake-company.js';

/** Dusk with made-up companies to sign in at, a clock that tests move, and a browser to press with. */

export const PORT = 8471;
/** Dusk on the computer it runs on, and from another device. */
export const HERE = `http://127.0.0.1:${PORT}`;
export const REMOTE = 'https://studio.example.ts.net';
/** What `tailscale status --json` says there: the phone belongs to the person Dusk runs for. */
const TAILNET = {
  Self: { ID: 'n1', UserID: 11, TailscaleIPs: ['100.64.0.1'] },
  Peer: { phone: { ID: 'n2', UserID: 11, TailscaleIPs: ['100.64.0.2'] } },
  User: { 11: { LoginName: 'dana@northwind.example' } },
};
/** What Tailscale Serve adds to a request from that phone. */
const FROM_PHONE = { 'x-forwarded-proto': 'https', 'x-forwarded-host': new URL(REMOTE).host, 'x-forwarded-for': '100.64.0.2' };

export interface SignInApp {
  app: Awaited<ReturnType<typeof createApp>>['app'];
  store: Awaited<ReturnType<typeof createApp>>['store'];
  sync: Awaited<ReturnType<typeof createApp>>['sync'];
  config: Awaited<ReturnType<typeof createApp>>['config'];
  companies: FakeCompanies;
  dir: string;
  /** Where a key was sent, one line for each request. The made-up companies take every key. */
  keyed: string[];
  /** Moves the clock of Dusk and of the companies. */
  pass(ms: number): void;
  /** One sync, to the end of every account's read. */
  read(): Promise<void>;
  /** Everything Dusk wrote to its log so far. */
  log(): string;
  /** Stops Dusk and starts it again on the same data. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

/** A day such as `2026-12-24`, counted from today where the person is. */
export const dayFromNow = (days: number) => personToday(new Date(Date.now() + days * 24 * 3_600_000));

const WORKSPACE = { id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: ['linear', 'plane'] } as unknown as WorkspaceDefinition;

export interface SignInAppOptions {
  apiToken?: string;
  /** Keeps the data on the disk, so Dusk can start again with it. */
  keep?: boolean;
  /** The check of a pasted key gets its answer once this ends. */
  keyChecked?: Promise<unknown>;
  workspaces?: WorkspaceDefinition[];
}

export async function startSignInApp(options: SignInAppOptions = {}): Promise<SignInApp> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-in-app-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', path.join(dir, 'none.json'));
  vi.stubEnv('TAILSCALE_BIN', path.join(dir, 'tailscale'));
  fs.writeFileSync(path.join(dir, 'tailscale'), `#!/bin/sh\necho '${JSON.stringify(TAILNET)}'\n`, { mode: 0o700 });
  let now = Date.now();
  let log = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    log += String(chunk);
    return true;
  }) as typeof process.stdout.write);
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...words: unknown[]) => void (log += `${words.map(String).join(' ')}\n`));
  }
  const companies = await FakeCompanies.start({ now: () => now });
  for (const id of SIGN_IN_SERVICE_IDS) companies[id].issues = [fakeIssue(1, { due: dayFromNow(0) }), fakeIssue(2, { priority: 1 })];
  companies.gitlab.todos = [fakeTodo(1)];
  const masterKey = crypto.randomBytes(32);
  const keyed: string[] = [];
  vi.stubGlobal('fetch', fetchWithKeys(companies, keyed));
  const probe = async (request: HealthProbeRequest) => {
    keyed.push(new URL(request.url).hostname);
    await options.keyChecked;
    return { status: 200, ok: true, body: JSON.stringify({ data: { viewer: { name: 'Dana Reyes' } }, username: 'dana.reyes', displayName: 'Dana Reyes', results: [] }) };
  };
  const start = () => createApp({
    // With a key Plane is asked about once a second. Nothing here has to be spared.
    trackerDeps: { plane: { paceMs: 0 } },
    dbPath: options.keep ? path.join(dir, 'inbox.sqlite') : ':memory:', disableTimer: true, webDistDir: path.join(dir, 'no-web-build'),
    configOverride: {
      port: PORT, host: '127.0.0.1', tailscaleUrl: REMOTE, apiToken: options.apiToken,
      t3EnvironmentId: 'env-test', t3DataDir: dir, t3HistoryBin: path.join(dir, 'no-t3-history'),
      wattsonDir: '', vaultDir: '', t3WatchEntry: '',
      linearEnvFile: path.join(dir, 'linear.env'), planeEnvFile: path.join(dir, 'plane.env'),
      workspaces: options.workspaces ?? [WORKSPACE],
    },
    connectors: {
      vaultDir: options.keep ? path.join(dir, 'connectors') : null, masterKey, env: {}, now: () => now,
      signIn: { services: companies.services, paceMs: 0 }, probeTransport: { probe },
      setup: { ghSignIn: async () => ({ installed: false, login: null }), readAgentFiles: () => [] },
    },
  });
  let running = await start();
  return {
    get app() { return running.app; },
    get store() { return running.store; },
    get sync() { return running.sync; },
    get config() { return running.config; },
    companies, dir, keyed,
    pass: (ms) => { now += ms; },
    async read() {
      await running.sync.syncNow(false);
      const { readingAccounts } = running.sync as unknown as { readingAccounts: ReadonlySet<unknown> };
      await vi.waitFor(() => expect(readingAccounts.size).toBe(0), { timeout: 4_000 });
    },
    log: () => log,
    async restart() {
      await running.app.close();
      running = await start();
    },
    async close() {
      await running.app.close();
      await companies.close();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A browser: it keeps its cookies, and it says where each visit comes from. */
export class Browser {
  readonly cookies = new Map<string, string>();
  constructor(private readonly dusk: SignInApp, readonly origin = HERE, private readonly headers: Record<string, string> = {}) {}

  private async send(method: 'GET' | 'POST', address: string, extra: Record<string, string>, payload?: object) {
    const url = new URL(address, this.origin);
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const res = await this.dusk.app.inject({
      method, url: url.pathname + url.search, payload,
      headers: { host: url.host, ...(url.protocol === 'https:' ? FROM_PHONE : {}), ...(cookie ? { cookie } : {}), ...this.headers, ...extra },
    });
    for (const line of [res.headers['set-cookie'] ?? []].flat()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      this.cookies.set(name, value);
    }
    return res;
  }

  visit(address: string, from: 'none' | 'same-origin' | 'cross-site' = 'none', extra: Record<string, string> = {}) {
    return this.send('GET', address, { 'sec-fetch-site': from, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...extra });
  }

  async ask<T>(method: 'GET' | 'POST', address: string, payload?: object): Promise<{ status: number; body: T }> {
    const res = await this.send(method, address, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', ...(method === 'POST' ? { origin: this.origin } : {}) }, payload);
    return { status: res.statusCode, body: res.json() as T };
  }

  /** What the panel does when it opens. */
  async panel(id: SignInServiceId): Promise<SignInStartResponse> {
    const { status, body } = await this.ask<SignInStartResponse>('POST', `/api/connectors/${id}/sign-in`, { origin: this.origin });
    expect(status).toBe(200);
    return body;
  }

  async status(id: SignInServiceId, attempt: string): Promise<SignInStatus> {
    return (await this.ask<SignInStatus>('GET', `/api/connectors/${id}/sign-in/${attempt}`)).body;
  }

  paste(id: SignInServiceId, attempt: string, address: string) {
    return this.ask<SignInStatus & { error?: string }>('POST', `/api/connectors/${id}/sign-in/${attempt}/return`, { address });
  }

  /** Presses the panel's button and answers on the company's page. Returns where the company sends the browser. */
  async press(openPath: string, agree = true): Promise<string> {
    const opened = await this.visit(openPath, 'same-origin');
    expect(opened.statusCode).toBe(303);
    return pressOnPage(opened.headers.location as string, agree);
  }

  /** The whole trip on the computer Dusk runs on. Returns the last page and the attempt. */
  async signIn(id: SignInServiceId) {
    const { attempt, openPath } = await this.panel(id);
    const page = await this.visit(await this.press(openPath), 'cross-site');
    return { attempt, openPath, page };
  }

  /** Connects a tool with a pasted key. */
  useKey(id: SignInServiceId) {
    const values = { linear: {}, jira: { site: 'northwind.atlassian.net', email: 'dana@northwind.example' }, plane: { workspace: 'northwind' }, gitlab: {} }[id];
    return this.ask<{ error?: string }>('POST', `/api/connectors/${id}/connect`, { method: 'api_key', values: { apiKey: 'a-made-up-key', ...values } });
  }

  disconnect(id: string) {
    return this.ask<{ remoteRevoked: boolean; note: string | null }>('POST', `/api/connectors/${id}/revoke`);
  }

  async connector(id: string): Promise<ConnectorPublicItem> {
    return (await this.ask<ConnectorsOverviewResponse>('GET', '/api/connectors')).body.connectors.find((one) => one.id === id)!;
  }
}

/** The words of a page, without its style, script and title. */
export const words = (html: string) =>
  html.replace(/<(style|script)[\s\S]*?<\/\1>/g, ' ').replace(/<title>[^<]*<\/title>/, ' ').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
