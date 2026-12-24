import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runGhApi } from '../adapters/gh-api.js';
import { ConnectorHealthMonitor, ConnectorStore, EncryptedTokenStore } from '../connectors/index.js';
import { linkedHealthCheck, linkedItemCard, type GhApi } from '../linked-accounts/index.js';
import { personToday } from '../person-time.js';
import { alertCard } from '../services/alert-cards.js';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make, SERVICE_IDS } from './fakes/services.js';

/** What T3 answers in these tests. Every account is read from `fakes/services.ts`. */
const t3 = vi.hoisted(() => ({ cards: [] as unknown[], reads: 0, changedAt: null as string | null }));
vi.mock('../collectors/t3.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../collectors/t3.js')>();
  return {
    ...actual,
    collectFromT3: vi.fn(async () => {
      t3.reads++;
      return {
        coverage: { scannedThreads: 0, totalThreads: 0, complete: true, incomplete: false, truncated: false, asksOmitted: 0, t3Error: null },
        pullRequestsByThread: new Map(), cards: t3.cards, workstreams: [], projects: [], projectsOk: true, draftComms: [],
        providerRuns24h: new Map(), activeRunsByThread: new Map(), threadVersions: new Map(),
        latestHumanReplyByThread: new Map(), latestHumanMessageByThread: new Map(), latestAuthConfirmByThread: new Map(),
        latestProgressAfterReplyByThread: new Map(), latestDoneAtByThread: new Map(), t3Error: null,
      };
    }),
    findInactiveThreadIds: vi.fn(async () => ({ settled: new Set(), nonUser: new Set(), agents: new Set() })),
    getT3DbChangeSignature: vi.fn(() => t3.changedAt),
  };
});
vi.mock('../collectors/t3-runtime-requests.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../collectors/t3-runtime-requests.js')>()),
  collectT3RuntimeRequests: vi.fn(async () => ({ cards: [], activeRuntimeRequestIds: new Set(), error: null })),
  resolveFinishedRuntimeRequests: vi.fn(async () => {}),
}));

/** An ask in a T3 thread, as the history read files it. */
const ask = (title: string) => ({
  ...linkedItemCard({ connectorId: 'github', externalId: 'x', reason: 'Ask', title, where: null, url: null, from: null, updatedAt: null },
    'work', new Date().toISOString()),
  kind: 'decision', fingerprint: `t3:${title}`, sourceRef: 't3:thread-1', threadId: 'thread-1', title, summary: title, metadata: {},
});

let bench: AccountsBench;
afterEach(async () => {
  t3.cards = [];
  t3.reads = 0;
  t3.changedAt = null;
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const shows = (text: string) => () => bench.openCards().some((title) => title.includes(text));

describe('each connected account is read on its own', () => {
  it('shows what the quick services have while others are still answering', async () => {
    bench = await accountsBench();
    for (const id of SERVICE_IDS) await bench.connect(id);
    await bench.tick();
    bench.services.fill();
    for (const id of ['linear', 'plane', 'jira'] as const) bench.services.services[id].slow = 1200;
    bench.services.services.gitlab.instead = () => ({ status: 401, body: { message: '401 Unauthorized' } });
    void bench.tick();
    expect(await bench.until(() => shows('Pull request 1')() && shows('Mail 1')() && shows('Question 1')() && shows('Direct message')(), 1000)).toBe(true);
    expect(shows('Ticket 1')()).toBe(false);
    expect(await bench.until(() => shows('Ticket 1')() && bench.store.listTrackerItems().length === 2, 15_000)).toBe(true);
    // Only the one that refused is reported.
    expect(bench.openCards().filter((title) => title.startsWith('Connect'))).toEqual(['Connect GitLab again']);
    expect(bench.store.listHealthChecks().filter((row) => row.category === 'connector' && row.state !== 'ok').map((row) => row.id)).toEqual(['linked:gitlab']);
    expect(bench.services.strangers).toEqual([]);
  }, 30_000);

  it('files an ask from T3 and sends its alert before a slow tracker has answered', async () => {
    bench = await accountsBench();
    await bench.connect('linear');
    await bench.tick();
    bench.services.linear.mine.push(make.linearIssue(1));
    bench.services.services.linear.slow = 3000;
    t3.cards = [ask('Pick a database')];
    const from = performance.now();
    void bench.tick();
    expect(await bench.until(() => bench.pushed.includes('Pick a database'), 2500)).toBe(true);
    expect(performance.now() - from).toBeLessThan(600);
    expect(bench.store.listTrackerItems()).toEqual([]);
  });

  it('shows an ask made while a tracker is still being read, and sends its alert, with nobody looking', async () => {
    t3.changedAt = 'before';
    bench = await accountsBench();
    await bench.connect('linear');
    await bench.tick();
    bench.services.services.linear.slow = 9000;
    void bench.tick();
    await new Promise((resolve) => setTimeout(resolve, 500));
    t3.cards = [ask('Pick a colour')];
    t3.changedAt = 'after';
    expect(await bench.until(() => bench.pushed.includes('Pick a colour'), 4000)).toBe(true);
    expect(bench.services.services.linear.open).toBe(1);
  }, 15_000);

  it('goes on reading T3 on every round while one tracker never answers', async () => {
    bench = await accountsBench();
    await bench.connect('linear');
    bench.services.services.linear.slow = 60_000;
    await Promise.race([bench.tick(), new Promise((resolve) => setTimeout(resolve, 3000))]);
    const before = t3.reads;
    t3.cards = [ask('Name the release')];
    void bench.tick();
    expect(await bench.until(() => bench.pushed.includes('Name the release'), 600)).toBe(true);
    expect(t3.reads).toBe(before + 1);
  });

  it('does not ask an account again until a read past its time limit has really ended', async () => {
    let open = 0;
    let mostOpen = 0;
    let calls = 0;
    const finish: (() => void)[] = [];
    const ghApi: GhApi = async (path) => {
      // What Workstreams asks is another read.
      if (path === 'graphql') return null;
      calls++;
      mostOpen = Math.max(mostOpen, ++open);
      await new Promise<void>((resolve) => finish.push(resolve));
      open--;
      return { status: 200, body: { total_count: 0, items: [] } };
    };
    bench = await accountsBench({ linkedAccounts: { ghApi, limitMs: 100 } });
    const res = await bench.app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'gh_cli' } });
    expect(res.statusCode).toBe(200);
    void bench.tick();
    expect(await bench.until(() => bench.health('linked:github')?.state === 'degraded', 2000)).toBe(true);
    for (let round = 0; round < 3; round++) await bench.tick();
    expect(mostOpen).toBe(1);
    // Once the program has ended, the next round reads again.
    finish.splice(0).forEach((end) => end());
    await new Promise((resolve) => setTimeout(resolve, 20));
    const before = calls;
    void bench.tick();
    expect(await bench.until(() => calls > before, 1000)).toBe(true);
    expect(mostOpen).toBe(1);
    // Connecting the account again replaces that read, which still has to end first.
    const again = calls;
    await bench.app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'gh_cli' } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([calls, mostOpen]).toEqual([again, 1]);
    const ender = setInterval(() => finish.splice(0).forEach((end) => end()), 5);
    expect(await bench.until(() => calls > again && open === 0, 1000)).toBe(true);
    expect(mostOpen).toBe(1);
    clearInterval(ender);
  });

  it('brings in what a tool holds right after it was connected, with no round in between', async () => {
    bench = await accountsBench();
    bench.services.fill();
    await bench.connect('github');
    expect(await bench.until(shows('Pull request 1'), 1500)).toBe(true);
    await bench.connect('linear');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 1, 1500)).toBe(true);
    await bench.connect('outlook-zoho');
    expect(await bench.until(shows('Mail 1'), 1500)).toBe(true);
    // Open pages hear about it at once.
    const seen: string[][] = [];
    bench.sync.subscribe(() => { seen.push(bench.openCards()); });
    await bench.connect('missive');
    expect(await bench.until(() => seen.some((titles) => titles.some((title) => title.includes('Question 1'))), 1500)).toBe(true);
  });

  it('takes a disconnected account off at once, also while it is being read', async () => {
    bench = await accountsBench();
    bench.services.fill();
    await bench.connect('linear');
    await bench.connect('github');
    await bench.until(() => shows('Pull request 1')() && bench.store.listTrackerItems().length === 1);
    for (const id of ['linear', 'github'] as const) bench.services.services[id].slow = 5000;
    void bench.tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await bench.disconnect('linear');
    await bench.disconnect('github');
    expect(await bench.until(() => !shows('Pull request 1')() && bench.store.listTrackerItems().length === 0, 1500)).toBe(true);
    expect(bench.openCards()).toEqual([]);
  });

  it('asks for no new sign-in to Gmail, which Dusk does not read, and takes back what an older version asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench({ connectors: {
      env: { DUSK_OAUTH_GMAIL_CLIENT_ID: 'made-up' },
      oauthTransport: { postForm: async () => ({ status: 200, body: JSON.stringify({ access_token: 'key-gmail', expires_in: 3600 }) }) },
    } });
    await bench.signIn('gmail');
    vi.setSystemTime(Date.now() + 3601_000);
    // What an older version left when the sign-in ran out.
    const at = new Date().toISOString();
    new ConnectorHealthMonitor({
      connectorStore: new ConnectorStore(bench.store.db), tokenStore: new EncryptedTokenStore({ vaultDir: path.join(bench.root, 'connectors') }),
    }).fileRecoveryAlert('gmail', 'token_expired');
    const check = linkedHealthCheck('gmail', 'broken', 'Gmail session expired.', at);
    bench.store.putHealthChecks([check.id], [check]);
    bench.store.upsertCard(alertCard({ workspaces: [] }, check));
    expect(bench.openCards()).toEqual(['Connect Gmail again']);
    await bench.tick();
    expect(await bench.until(() => bench.openCards().length === 0)).toBe(true);
    expect(bench.health('linked:gmail')).toBeUndefined();
    const overview = (await bench.app.inject({ method: 'GET', url: '/api/connectors' })).json();
    expect(overview.healthAlerts).toEqual([]);
    expect(overview.connectors.find((c: { id: string }) => c.id === 'gmail')).toMatchObject({ status: 'expired', readable: false });
  });

  // With the last renewal at hand, removing the account also ends the sign-in at Google.
  it('goes on renewing a Gmail sign-in that an older version stored', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const asked: string[] = [];
    bench = await accountsBench({ connectors: {
      env: { DUSK_OAUTH_GMAIL_CLIENT_ID: 'made-up' },
      oauthTransport: { postForm: async (_url, form) => {
        asked.push(form.grant_type);
        return { status: 200, body: JSON.stringify({ access_token: `key-gmail-${asked.length}`, refresh_token: 'renew', expires_in: 3600 }) };
      } },
    } });
    await bench.signIn('gmail');
    await bench.tick();
    vi.setSystemTime(Date.now() + 3601_000);
    await bench.tick();
    expect(await bench.until(() => asked.length === 2)).toBe(true);
    await bench.tick();
    expect([asked, bench.openCards(), bench.health('linked:gmail')]).toEqual([['authorization_code', 'refresh_token'], [], undefined]);
  });

  it('keeps every other account when filing one account fails', async () => {
    bench = await accountsBench();
    bench.services.fill();
    await bench.connect('github');
    await bench.connect('linear');
    vi.spyOn(bench.store, 'replaceTrackerItems').mockImplementation(() => { throw new Error('The database cannot store it'); });
    await bench.tick();
    expect(await bench.until(shows('Pull request 1'))).toBe(true);
    t3.cards = [ask('Choose a colour')];
    await bench.tick();
    expect(shows('Choose a colour')()).toBe(true);
  });
});

describe('what else a round of reads keeps right', () => {
  const triage = () => bench.store.listCards('open').filter((card) => card.kind === 'tracker_triage')
    .map((card) => card.metadata.trackerItemIds);

  it('sends open pages nothing extra when the accounts hold nothing new', async () => {
    bench = await accountsBench();
    bench.services.fill();
    for (const id of SERVICE_IDS) await bench.connect(id);
    expect(await bench.until(() => bench.store.listTrackerItems().length === 2 && shows('Mail 1')() && shows('Ticket 1')())).toBe(true);
    await bench.tick();
    let updates = 0;
    bench.sync.subscribe(() => { updates++; });
    await bench.tick();
    await new Promise((resolve) => setTimeout(resolve, 400));
    // The one that ends every round.
    expect(updates).toBe(1);
  });

  it('reads no account for something that happened in T3', async () => {
    bench = await accountsBench();
    await bench.connect('linear');
    await bench.tick();
    const { requests } = bench.services.services.linear;
    const before = requests.length;
    await bench.sync.syncNow(false, { accounts: false });
    expect(requests.length).toBe(before);
    await bench.sync.syncNow(false);
    expect(requests.length).toBeGreaterThan(before);
  });

  it('shows a change to a tracker item at once, however slow the tracker is to be read again', async () => {
    bench = await accountsBench();
    bench.services.linear.mine.push(make.linearIssue(1), make.linearIssue(2));
    bench.services.plane.projects.push(make.planeProject(1, [make.planeIssue(1), make.planeIssue(2)]));
    await bench.connect('linear');
    await bench.connect('plane');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 4)).toBe(true);
    for (const id of ['linear', 'plane'] as const) {
      // Reads wait, changes do not.
      bench.services.services[id].instead = async (req) => {
        if (req.method !== 'PATCH' && !/issueUpdate|issue\(|\/states\//.test(req.body + req.url.pathname)) await new Promise((resolve) => setTimeout(resolve, 2000));
        return undefined;
      };
    }
    const change = async (id: string, payload: Record<string, unknown>) => {
      const from = performance.now();
      const res = await bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent(id)}/mutate`, payload });
      expect(res.statusCode).toBe(200);
      expect(performance.now() - from).toBeLessThan(1000);
      return (res.json().snapshot.trackers as { id: string }[]).map((item) => item.id).sort();
    };
    const [linear1, linear2] = ['linear:linear-issue-1', 'linear:linear-issue-2'];
    const [plane1, plane2] = ['plane:project-1:plane-issue-1', 'plane:project-1:plane-issue-2'];
    expect(await change(linear1, { close: true })).toEqual([linear2, plane1, plane2]);
    expect(triage().flatMap((ids) => ids as string[]).sort()).toEqual([linear2, plane1, plane2]);
    // Moved to a later day: still listed, and no longer due.
    expect(await change(plane2, { dueDate: '2999-01-01' })).toEqual([linear2, plane1, plane2]);
    expect(triage().flatMap((ids) => ids as string[]).sort()).toEqual([linear2, plane1]);
    // The reads that follow say the same.
    expect(await bench.until(() => bench.services.services.linear.open + bench.services.services.plane.open === 0, 20_000)).toBe(true);
    expect(triage().flatMap((ids) => ids as string[]).sort()).toEqual([linear2, plane1]);
  }, 30_000);

  it.each(['is being read', 'cannot be read'])('closes the card of the last due item at once when its tracker %s', async (tracker) => {
    bench = await accountsBench();
    bench.services.linear.mine.push(make.linearIssue(1));
    await bench.connect('linear');
    expect(await bench.until(() => triage().length === 1)).toBe(true);
    bench.services.services.linear.instead = async (req) => {
      if (/issueUpdate|issue\(/.test(req.body)) return undefined;
      if (tracker === 'cannot be read') return { status: 503, body: null };
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return undefined;
    };
    void bench.tick();
    if (tracker === 'cannot be read') expect(await bench.until(() => bench.health('connector:linear')?.state === 'degraded')).toBe(true);
    const res = await bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent('linear:linear-issue-1')}/mutate`, payload: { close: true } });
    expect(res.statusCode).toBe(200);
    expect(triage()).toEqual([]);
    expect((res.json().snapshot.cards as { kind: string; status: string }[]).filter((card) => card.kind === 'tracker_triage').map((card) => card.status)).toEqual(['done']);
    await bench.sync.syncNow(false, { accounts: false });
    expect(triage()).toEqual([]);
  });

  it('shows an item the person moves to today, also before its tracker has answered that day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const day = (days: number) => personToday(new Date(Date.now() + days * 86_400_000));
    bench.services.linear.mine.push(make.linearIssue(1, { dueDate: day(30) }));
    await bench.connect('linear');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 1)).toBe(true);
    bench.services.services.linear.instead = async (req) => {
      if (!/issueUpdate/.test(req.body)) await new Promise((resolve) => setTimeout(resolve, 1500));
      return undefined;
    };
    vi.setSystemTime(Date.now() + 86_400_000);
    void bench.tick();
    const res = await bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent('linear:linear-issue-1')}/mutate`, payload: { dueDate: day(0) } });
    expect(res.statusCode).toBe(200);
    expect(triage()).toEqual([['linear:linear-issue-1']]);
    await bench.sync.syncNow(false, { accounts: false });
    expect(triage()).toEqual([['linear:linear-issue-1']]);
  });

  it('reads a tracker once after several changes in a row', async () => {
    bench = await accountsBench();
    bench.services.linear.mine.push(...[1, 2, 3].map((n) => make.linearIssue(n)));
    await bench.connect('linear');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 3)).toBe(true);
    const { requests } = bench.services.services.linear;
    const reads = () => requests.filter((req) => req.body.includes('query CommandInboxIssues')).length;
    const before = reads();
    for (const n of [1, 2, 3]) {
      await bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent(`linear:linear-issue-${n}`)}/mutate`, payload: { close: true } });
    }
    expect([bench.store.listTrackerItems(), triage()]).toEqual([[], []]);
    expect(await bench.until(() => reads() > before, 4000)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(reads()).toBe(before + 1);
  }, 10_000);

  it('goes on with a read while the person changes items there, and lets it undo none of the changes', async () => {
    bench = await accountsBench();
    const { linear } = bench.services;
    const service = bench.services.services.linear;
    const isRead = (req: { body: string }) => req.body.includes('query CommandInboxIssues');
    const reads = () => service.requests.filter(isRead).length;
    const items = () => bench.store.listTrackerItems().map((item) => [item.id, item.dueDate]).sort();
    const change = (n: number, payload: object) =>
      bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent(`linear:linear-issue-${n}`)}/mutate`, payload });
    linear.mine.push(make.linearIssue(1), make.linearIssue(2));
    await bench.connect('linear');
    expect(await bench.until(() => items().length === 2)).toBe(true);
    const before = reads();
    linear.mine.push(make.linearIssue(3));
    // This answer is put together before the changes and arrives after them.
    service.instead = async (req) => {
      if (!isRead(req)) return undefined;
      const answer = structuredClone(bench.services.answer(req));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return answer;
    };
    void bench.tick();
    expect(await bench.until(() => reads() === before + 1)).toBe(true);
    expect((await change(1, { close: true })).statusCode).toBe(200);
    expect((await change(2, { dueDate: '2999-01-01' })).statusCode).toBe(200);
    service.instead = undefined;
    const right = [['linear:linear-issue-2', '2999-01-01'], ['linear:linear-issue-3', '2020-01-01']];
    expect(await bench.until(() => items().length === 2)).toBe(true);
    expect([items(), triage(), reads()]).toEqual([right, [['linear:linear-issue-3']], before + 1]);
    expect(await bench.until(() => reads() === before + 2, 4000)).toBe(true);
    await bench.tick();
    expect(items()).toEqual(right);
  }, 10_000);

  it('does not renew a sign-in for a read that a change put off once Dusk closes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const asked: string[] = [];
    bench = await accountsBench({ connectors: {
      env: { DUSK_OAUTH_LINEAR_CLIENT_ID: 'made-up' },
      oauthTransport: { postForm: async (_url, form) => {
        asked.push(form.grant_type);
        return { status: 200, body: JSON.stringify({ access_token: 'key-linear', refresh_token: 'renew', expires_in: 3600 }) };
      } },
    } });
    bench.services.linear.mine.push(make.linearIssue(1));
    await bench.signIn('linear');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 1)).toBe(true);
    const res = await bench.app.inject({ method: 'POST', url: `/api/trackers/${encodeURIComponent('linear:linear-issue-1')}/mutate`, payload: { close: true } });
    expect(res.statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 3601_000);
    await bench.app.close();
    expect(asked).toEqual(['authorization_code']);
  });

  it('counts an item as overdue once its day has passed, also while its tracker cannot be read', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const inTwoDays = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    bench.services.linear.mine.push(make.linearIssue(1, { dueDate: inTwoDays }));
    await bench.connect('linear');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 1)).toBe(true);
    expect(triage()).toEqual([]);
    bench.services.services.linear.instead = () => ({ status: 503, body: null });
    vi.setSystemTime(Date.now() + 4 * 86_400_000);
    await bench.tick();
    expect(triage()).toEqual([['linear:linear-issue-1']]);
    expect(bench.store.listTrackerItems()).toMatchObject([{ isOverdue: true, isDueToday: false }]);
  });

  it('opens no card in the morning for what was done in the tracker overnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const inTwoDays = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    bench.services.linear.mine.push(make.linearIssue(1, { dueDate: inTwoDays }));
    await bench.connect('linear');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 1)).toBe(true);
    bench.services.linear.mine = [];
    bench.services.services.linear.slow = 500;
    vi.setSystemTime(Date.now() + 4 * 86_400_000);
    void bench.tick();
    expect(await bench.until(() => triage().length > 0, 1200)).toBe(false);
    expect(bench.store.listTrackerItems()).toEqual([]);
    expect(bench.store.listCards().filter((card) => card.kind === 'tracker_triage')).toEqual([]);
  });

  it('adds nothing of a slow tracker to the card a quick one opened in the morning', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const inTwoDays = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    bench.services.linear.mine.push(make.linearIssue(1, { dueDate: inTwoDays }));
    bench.services.plane.projects.push(make.planeProject(1, [make.planeIssue(1, { target_date: inTwoDays }), make.planeIssue(2, { target_date: inTwoDays })]));
    await bench.connect('linear');
    await bench.connect('plane');
    expect(await bench.until(() => bench.store.listTrackerItems().length === 3)).toBe(true);
    // One of the two was done overnight.
    bench.services.plane.projects[0].issues.shift();
    bench.services.services.plane.slow = 400;
    vi.setSystemTime(Date.now() + 4 * 86_400_000);
    void bench.tick();
    expect(await bench.until(() => triage().length > 0, 1500)).toBe(true);
    await bench.sync.syncNow(false, { accounts: false });
    expect(triage()).toEqual([['linear:linear-issue-1']]);
    expect(await bench.until(() => (triage()[0] as string[]).length > 1, 8000)).toBe(true);
    expect((triage()[0] as string[]).toSorted()).toEqual(['linear:linear-issue-1', 'plane:project-1:plane-issue-2']);
    // What a card of today shows stays on it, also when Dusk starts again and Plane has not answered yet.
    await bench.restart();
    bench.services.services.plane.slow = 3000;
    void bench.tick();
    await bench.sync.syncNow(false, { accounts: false });
    expect((triage()[0] as string[]).toSorted()).toEqual(['linear:linear-issue-1', 'plane:project-1:plane-issue-2']);
  }, 20_000);

  it('leaves due tasks that the person put off away until then, over the days between', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    const day = 86_400_000;
    const { mine } = bench.services.linear;
    mine.push(make.linearIssue(1), make.linearIssue(2), make.linearIssue(3));
    await bench.connect('linear');
    expect(await bench.until(() => triage().length === 1)).toBe(true);
    const [{ id }] = bench.store.listCards('open').filter((card) => card.kind === 'tracker_triage');
    const until = new Date(Date.now() + 3 * day).toISOString();
    const press = await bench.app.inject({ method: 'POST', url: `/api/cards/${id}/status`, payload: { status: 'snoozed', snoozedUntil: until } });
    expect(press.statusCode).toBe(200);
    const putOff = () => {
      const { status, title, metadata } = bench.store.getCardById(id)!;
      return [status, title, metadata.trackerItemIds];
    };
    const next = async () => {
      vi.setSystemTime(Date.now() + day);
      await bench.tick();
    };

    await next();
    expect([triage(), putOff()]).toEqual([[], ['snoozed', '3 tracker items due (3 overdue)', ['linear:linear-issue-1', 'linear:linear-issue-2', 'linear:linear-issue-3']]]);
    // One is done meanwhile, and another one has come. Only that one is news.
    mine.splice(0, 1, make.linearIssue(4));
    await bench.restart();
    await next();
    expect(await bench.until(() => triage().length === 1)).toBe(true);
    expect([triage(), putOff()]).toEqual([[['linear:linear-issue-4']], ['snoozed', '2 tracker items due (2 overdue)', ['linear:linear-issue-2', 'linear:linear-issue-3']]]);

    // One that the person moves to today is for today.
    const moved = await bench.app.inject({ method: 'POST', url: '/api/trackers/linear:linear-issue-3/mutate', payload: { dueDate: personToday() } });
    expect(moved.statusCode).toBe(200);
    expect([(triage()[0] as string[]).toSorted(), putOff()[2]]).toEqual([['linear:linear-issue-3', 'linear:linear-issue-4'], ['linear:linear-issue-2']]);

    // Once its time has come, the last one is on the card of that day too, and on no other.
    vi.setSystemTime(Date.now() + day + 60_000);
    await bench.tick();
    expect(await bench.until(() => triage().length === 1 && (triage()[0] as string[]).length === 3)).toBe(true);
    expect(putOff()[0]).toBe('done');
  }, 20_000);

  it('closes the card of due tasks that were put off once none of them is due any more', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    bench.services.linear.mine.push(make.linearIssue(1));
    await bench.connect('linear');
    expect(await bench.until(() => triage().length === 1)).toBe(true);
    const [{ id }] = bench.store.listCards('open').filter((card) => card.kind === 'tracker_triage');
    bench.store.updateCardStatus(id, 'snoozed', { snoozedUntil: new Date(Date.now() + 5 * 86_400_000).toISOString() });
    vi.setSystemTime(Date.now() + 86_400_000);
    bench.services.linear.mine = [];
    await bench.tick();
    expect(await bench.until(() => bench.store.getCardById(id)?.status === 'done')).toBe(true);
    expect(triage()).toEqual([]);
  });

  describe('a card of due tasks that the person put away', () => {
    const HOUR = 3_600_000;
    /** The cards of due tasks by the numbers on them: those on the page, and those put off. */
    const cards = () => (['open', 'snoozed'] as const).map((status) => bench.store.listCards(status).filter(({ kind }) => kind === 'tracker_triage')
      .map(({ metadata }) => (metadata.trackerItemIds as string[]).map((id) => id.slice(-1)).sort().join(' ')));
    const press = async (id: string, payload: object) =>
      expect((await bench.app.inject({ method: 'POST', url: `/api/cards/${id}/status`, payload })).statusCode).toBe(200);
    /** Puts the one card on the page away, and says which it was. */
    const putAway = async (payload: object) => {
      const [{ id }] = bench.store.listCards('open').filter(({ kind }) => kind === 'tracker_triage');
      await press(id, payload);
      return id;
    };
    const putOff = (hours: number) => putAway({ status: 'snoozed', snoozedUntil: new Date(Date.now() + hours * HOUR).toISOString() });
    /** A card that is off the page, and the numbers on it. */
    const closed = (id: string) => {
      const { status, metadata } = bench.store.getCardById(id)!;
      return [status, (metadata.trackerItemIds as string[]).map((one) => one.slice(-1)).join(' ')];
    };
    const after = async (hours: number) => {
      vi.setSystemTime(Date.now() + hours * HOUR);
      await bench.tick();
    };
    /** Makes these tasks the ones that are due. */
    const due = async (...numbers: number[]) => {
      const { mine } = bench.services.linear;
      mine.splice(0, mine.length, ...numbers.map((n) => make.linearIssue(n)));
      await bench.restart();
      await bench.tick();
      const read = () => bench.store.listTrackerItems().map(({ id }) => id.slice(-1)).sort().join() === numbers.join();
      expect(await bench.until(read)).toBe(true);
    };

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-02T08:00:00Z') });
      bench = await accountsBench();
      bench.services.linear.mine.push(make.linearIssue(1));
      await bench.connect('linear');
      expect(await bench.until(() => cards()[0]!.length === 1)).toBe(true);
    });

    it('gets nothing new, and what was put off is on the page when its time comes, whatever else is put off that day', async () => {
      await putOff(26);
      await due(1, 2);
      expect(cards()).toEqual([['2'], ['1']]);
      await after(24);
      expect(cards()).toEqual([['2'], ['1']]);
      await putOff(72);
      await after(1);
      expect(cards()).toEqual([[], ['1', '2']]);
      await after(2);
      expect(cards()).toEqual([['1'], ['2']]);
    }, 20_000);

    it('takes back what it had when the person undoes that', async () => {
      const id = await putOff(72);
      await due(1, 2);
      await press(id, { status: 'open' });
      await bench.tick();
      expect(cards()).toEqual([['1 2'], []]);
      expect(bench.store.getCardById(id)?.status).toBe('open');
      // The card that gave up its task stays closed when this one is closed.
      await press(id, { status: 'done' });
      await after(1);
      expect([cards(), closed(id)]).toEqual([[[], []], ['done', '1 2']]);
    }, 20_000);

    it.each(['done', 'hidden', 'snoozed'] as const)('keeps a task whose time came before, when it is %s', async (status) => {
      await putOff(3);
      await due(1, 2);
      await after(4);
      expect(cards()).toEqual([['1 2'], []]);
      await (status === 'snoozed' ? putOff(72) : putAway({ status }));
      await after(1);
      expect(cards()).toEqual([[], status === 'snoozed' ? ['1 2'] : []]);
    }, 20_000);

    it('makes room for the next day, also when the time at which it was closed cannot be read', async () => {
      const id = await putAway({ status: 'done' });
      bench.store.db.prepare(`UPDATE cards SET resolved_at = 'x' WHERE id = ?`).run(id);
      await after(24);
      expect(cards()).toEqual([['1'], []]);
    }, 20_000);

    it.each([['on that day', 0], ['days later', 48]])('stays closed for the day when the person closes it %s', async (_when, hours) => {
      const id = await putOff(96);
      await due(1, 2);
      await after(hours);
      await press(id, { status: 'done' });
      const moved = await bench.app.inject({ method: 'POST', url: '/api/trackers/linear:linear-issue-1/mutate', payload: { dueDate: personToday() } });
      expect(moved.statusCode).toBe(200);
      await after(1);
      expect([cards(), closed(id)]).toEqual([[['2'], []], ['done', '1']]);
      await after(24);
      expect(cards()).toEqual([['1 2'], []]);
    }, 20_000);

    it.each(['done', 'hidden'] as const)('gets nothing new for the day when it is %s, and nothing brings it back', async (status) => {
      const id = await putAway({ status });
      await due(1, 2);
      expect([cards(), closed(id)]).toEqual([[['2'], []], [status, '1']]);
      await after(24);
      expect([cards(), closed(id)]).toEqual([[['1 2'], []], [status, '1']]);
    }, 20_000);

    it.each(['done', 'hidden'] as const)('stays %s when the time of another one comes that day', async (status) => {
      await putOff(3);
      await due(1, 2);
      const id = await putAway({ status });
      await after(4);
      expect([cards(), closed(id)]).toEqual([[['1'], []], [status, '2']]);
    }, 20_000);
  });

  it('says once that saved sign-ins cannot be opened, and leaves every card as it is until they can', async () => {
    bench = await accountsBench();
    bench.services.fill();
    for (const id of ['github', 'gitlab', 'linear'] as const) await bench.connect(id);
    expect(await bench.until(() => shows('Pull request 1')() && shows('To-do 1')() && bench.store.listTrackerItems().length === 1)).toBe(true);
    const cards = bench.openCards().sort();
    const vault = path.join(bench.root, 'connectors', 'connectors.vault.enc');
    const good = fs.readFileSync(vault, 'utf8');
    fs.writeFileSync(vault, '{}');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await bench.tick();
    await bench.tick();
    expect(warn.mock.calls.filter(([text]) => String(text).startsWith('[accounts]'))).toHaveLength(1);
    expect(bench.health('linked:collection')).toMatchObject({ state: 'broken' });
    expect(bench.openCards().sort()).toEqual([...cards, 'Dusk cannot open your saved keys and sign-ins'].sort());
    fs.writeFileSync(vault, good);
    await bench.tick();
    expect(bench.health('linked:collection')).toBeUndefined();
    expect(bench.openCards().sort()).toEqual(cards);
  });
});

describe('Workstreams with only GitHub connected', () => {
  const board = async () => (await bench.app.inject({ url: '/api/workstreams/tracker' })).json();

  it('lists what waits on the person while the account is connected', async () => {
    bench = await accountsBench();
    expect(await board()).toMatchObject({ configured: [], workstreams: [] });
    bench.services.fill();
    await bench.connect('github');
    expect(await board()).toMatchObject({
      configured: ['github'], unavailable: [],
      workstreams: [{ title: 'northwind/shop', tracker: 'github', workspaceId: 'work', unmatchedPrs: [{ number: 1 }] }],
    });
    const { requests } = bench.services.services.github;
    expect(requests.find(({ url }) => url.pathname === '/graphql')?.headers.get('Authorization')).toBe('Bearer key-github');
    const { github } = bench.sync.linkedAccounts!.trackerAccess();
    await bench.disconnect('github');
    expect(await board()).toMatchObject({ configured: [], workstreams: [] });
    // Also a read that began before the Disconnect asks no more.
    const asked = requests.length;
    await expect(github!.ask!('query { viewer { login } }')).rejects.toThrow('GitHub was disconnected');
    expect(requests).toHaveLength(asked);
    expect(bench.services.strangers).toEqual([]);
  });

  it('says that the account waits for a new sign-in, and keeps what it brought', async () => {
    bench = await accountsBench();
    bench.services.fill();
    await bench.connect('github');
    const rows = [{ title: 'northwind/shop', unmatchedPrs: [{ number: 1 }] }];
    expect(await board()).toMatchObject({ configured: ['github'], unavailable: [], workstreams: rows });
    const { github } = bench.services.services;
    github.instead = () => ({ status: 401, body: { message: 'Bad credentials' } });
    await bench.tick();
    const refresh = async () => (await bench.app.inject({ method: 'POST', url: '/api/workstreams/tracker/refresh', payload: {} })).json();
    const asked = github.requests.length;
    const waiting = { configured: ['github'], unavailable: ['github'], signedOut: ['github'] };
    expect(await refresh()).toMatchObject({ ...waiting, workstreams: rows });
    expect(github.requests).toHaveLength(asked);
    expect((await bench.app.inject('/api/workstreams')).json().tools).toMatchObject(waiting);

    github.instead = undefined;
    await bench.connect('github');
    const back = await refresh();
    expect(back).toMatchObject({ configured: ['github'], unavailable: [], workstreams: rows });
    expect(back.signedOut).toBeUndefined();
    await bench.disconnect('github');
    expect((await bench.app.inject('/api/workstreams')).json().tools).toMatchObject({ configured: [], unavailable: [] });
  });

  it('asks through the GitHub CLI when the account is that program’s', async () => {
    const ghApi = vi.fn<GhApi>(async () => ({ status: 200, body: { items: [], data: { asked: { nodes: [] }, own: { nodes: [] } } } }));
    bench = await accountsBench({ linkedAccounts: { ghApi } });
    await bench.app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'gh_cli' } });
    expect(await board()).toMatchObject({ configured: ['github'], unavailable: [], workstreams: [] });
    expect(ghApi).toHaveBeenCalledWith('graphql', undefined, expect.stringContaining('review-requested:@me'));
    expect(bench.services.services.github.requests).toEqual([]);
  });
});

describe('a read through the GitHub CLI', () => {
  it('sends a query as one argument, and reads the answer that comes with an error', async () => {
    const dir = fs.mkdtempSync(path.join(process.env.HOME!, 'fake-gh-'));
    // GitHub sends what the account may see together with an error for the rest, and `gh` then ends with 1.
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/arguments'\nprintf 'HTTP/2.0 200 OK\\r\\n\\r\\n{"data":{"seen":1},"errors":[{}]}'\nexit 1\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    expect(await runGhApi('graphql', undefined, 'query { a\n  "b c" }')).toEqual({ status: 200, body: { data: { seen: 1 }, errors: [{}] } });
    expect(fs.readFileSync(path.join(dir, 'arguments'), 'utf8')).toBe('api\n--include\ngraphql\n-f\nquery=query { a\n  "b c" }\n');
  });

  it('ends the program when the read is given up, and answers only once it has ended', async () => {
    const dir = fs.mkdtempSync(path.join(process.env.HOME!, 'fake-gh-'));
    // A program that does not stop when asked nicely.
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\ntrap '' TERM INT\necho $$ > '${dir}/pid'\nwhile :; do sleep 0.05; done\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    const stop = new AbortController();
    const answer = runGhApi('user', stop.signal);
    const pidFile = path.join(dir, 'pid');
    await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')).toMatch(/^\d+\n$/), 5000);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(() => process.kill(pid, 0)).not.toThrow();
    stop.abort();
    await expect(answer).rejects.toBe(stop.signal.reason);
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  });
});

describe('how long an account has failed is known after a restart', () => {
  it('alerts fifteen minutes after the first failure, with a restart in between', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    await bench.connect('linear');
    bench.services.services.linear.instead = () => ({ status: 500, body: null });
    await bench.tick();
    expect(await bench.until(() => bench.health('connector:linear')?.state === 'degraded')).toBe(true);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await bench.tick();
    await bench.restart();
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1000);
    await bench.tick();
    expect(await bench.until(() => bench.health('connector:linear')?.state === 'broken')).toBe(true);
    expect(bench.openCards()).toContain('Nothing new from Linear for a while');
    // A disconnected account has nothing left to repair.
    await bench.disconnect('linear');
    expect(await bench.until(() => bench.openCards().length === 0, 1500)).toBe(true);
  });

  it('leaves its alert and its time as they are while the saved sign-ins cannot be opened', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    await bench.connect('linear');
    bench.services.services.linear.instead = () => ({ status: 500, body: null });
    await bench.tick();
    expect(await bench.until(() => bench.health('connector:linear')?.state === 'degraded')).toBe(true);
    for (let round = 0; round < 2; round++) {
      vi.setSystemTime(Date.now() + 8 * 60_000);
      await bench.tick();
    }
    expect(await bench.until(() => bench.openCards().includes('Nothing new from Linear for a while'))).toBe(true);
    const vault = path.join(bench.root, 'connectors', 'connectors.vault.enc');
    const good = fs.readFileSync(vault, 'utf8');
    fs.writeFileSync(vault, '{}');
    await bench.tick();
    expect(await bench.until(() => bench.health('linked:collection') !== undefined)).toBe(true);
    expect(bench.openCards().sort()).toEqual(['Dusk cannot open your saved keys and sign-ins', 'Nothing new from Linear for a while']);
    expect(bench.health('connector:linear')?.state).toBe('broken');
    fs.writeFileSync(vault, good);
    await bench.tick();
    expect(await bench.until(() => bench.health('linked:collection') === undefined)).toBe(true);
    expect(bench.health('connector:linear')?.state).toBe('broken');
    expect(bench.openCards()).toEqual(['Nothing new from Linear for a while']);
  });

  it('starts over when nothing was read for longer than that', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    await bench.connect('linear');
    bench.services.services.linear.instead = () => ({ status: 500, body: null });
    await bench.tick();
    await bench.until(() => bench.health('connector:linear')?.state === 'degraded');
    // The computer slept overnight, and its network is not back when it wakes.
    vi.setSystemTime(Date.now() + 8 * 3600_000);
    await bench.tick();
    await bench.until(() => false, 200);
    expect(bench.health('connector:linear')?.state).toBe('degraded');
  });
});
