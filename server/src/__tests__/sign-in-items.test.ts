import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorProbeResponse, ConnectorSetupResponse, DashboardSnapshot, TrackerSnapshot } from '@dusk/shared/types';
import type { SignInServiceId } from '../connectors/sign-in/services.js';
import type { WorkspaceDefinition } from '../types.js';
import { FAKE_SITE, fakeIssue, fakeTodo, fakeUuid, type FakeIssue } from './fake-company.js';
import { Browser, dayFromNow, HERE, startSignInApp, words, type SignInApp } from './sign-in-app.js';

vi.mock('../collectors/t3.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietT3 }));
vi.mock('../collectors/t3-runtime-requests.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietRequests }));
vi.mock('../collectors/comms.js', async (real) => ({ ...(await real<object>()), ...(await import('./quiet-collectors.js')).quietComms }));

let dusk: SignInApp;
const start = async (options?: Parameters<typeof startSignInApp>[0]) => (dusk = await startSignInApp(options));
// The clock stands at noon and moves only where a test moves it. Past midnight what is due today would be overdue.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date().setHours(12, 0, 0, 0) });
});
afterEach(async () => {
  vi.useRealTimers();
  await dusk.close();
});

/** One sync, late enough for a new read. */
const sync = async () => {
  dusk.pass(2 * 60_000);
  await dusk.read();
};
/** Syncs for 20 minutes. After 15 Dusk no longer waits for an answer that says which item is which. */
const syncForLong = async () => {
  for (let round = 0; round < 5; round++) {
    vi.setSystemTime(Date.now() + 4 * 60_000);
    await sync();
  }
};
const items = (id: string) => dusk.store.listTrackerItems().filter((item) => item.source === id).sort((a, b) => a.issueKey.localeCompare(b.issueKey, 'en', { numeric: true }));
const keys = (id: string) => items(id).map((item) => item.issueKey);
/** What a card is and shows, without the time it was made. */
const cards = (status: 'open' | 'done' = 'open') => dusk.store.listCards(status)
  .map(({ id, kind, fingerprint, title, summary, workspace, priority, threadLink, metadata }) => ({ id, kind, fingerprint, title, summary, workspace, priority, threadLink, metadata }))
  .sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
const health = (id: string) => dusk.store.listHealthChecks().find((check) => check.id === id);
/** Workstreams after a press on Refresh, late enough for a new read. */
const board = async (browser: Browser) => {
  dusk.pass(2 * 60_000);
  const { workstreams, unavailable, unreadable } = (await browser.ask<TrackerSnapshot>('POST', '/api/workstreams/tracker/refresh')).body;
  return { unavailable, unreadable, issues: workstreams.flatMap(({ issues }) => issues).sort((a, b) => a.issueKey.localeCompare(b.issueKey)) };
};
/** A tool's row in the setup and in Settings. */
const row = async (browser: Browser, id: string) =>
  (await browser.ask<ConnectorSetupResponse>('GET', '/api/connectors/setup')).body.services.find((service) => service.id === id)!;

/** Issues of every shape a tracker holds. */
const ISSUES: FakeIssue[] = [
  fakeIssue(1, { title: 'Due today', due: dayFromNow(0), priority: 1, labels: ['bug', 'web'] }),
  fakeIssue(2, { title: 'Overdue', due: dayFromNow(-3), priority: 2, state: 'Todo', stateType: 'unstarted' }),
  fakeIssue(3, { title: 'Due next week', due: dayFromNow(7), priority: 4, state: 'Backlog', stateType: 'backlog' }),
  fakeIssue(4, { title: 'No date', priority: 0 }),
  fakeIssue(5, { title: "Someone else's", mine: false, assignee: 'robin', due: dayFromNow(0) }),
  fakeIssue(6, { title: "Nobody's", mine: false }),
  fakeIssue(7, { title: 'Finished', state: 'Done', stateType: 'completed', due: dayFromNow(0) }),
];

describe('an item is the same item, read with a key or with a sign-in', () => {
  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: the same rows in Trackers and the same card', async (id, style) => {
    await start();
    dusk.companies.linear.linearStyle = style;
    dusk.companies[id].issues = ISSUES;
    const browser = new Browser(dusk);
    await browser.useKey(id);
    await sync();
    const withKey = { items: items(id), cards: cards() };
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2', 'WEB-3', 'WEB-4', 'WEB-5', 'WEB-6']);
    expect(withKey.cards).toHaveLength(1);

    await browser.signIn(id);
    dusk.keyed.length = 0;
    await sync();
    // The rows say that they are only read, so the page offers no change that would be refused.
    expect({ items: items(id), cards: cards() }).toEqual({ ...withKey, items: withKey.items.map((item) => ({ ...item, readOnly: true })) });
    expect((await browser.ask<DashboardSnapshot>('GET', '/api/snapshot')).body.trackers.map((item) => item.readOnly)).toEqual(Array(6).fill(true));
    expect(dusk.keyed).toEqual([]);

    await browser.useKey(id);
    await sync();
    expect({ items: items(id), cards: cards() }).toEqual(withKey);
    expect(cards('done')).toEqual([]);
  });

  it('jira: one card for each issue that is due or urgent, whichever way it is read', async () => {
    await start();
    dusk.companies.jira.issues = ISSUES;
    const browser = new Browser(dusk);
    await browser.useKey('jira');
    await sync();
    const withKey = cards();
    expect(withKey.map((card) => card.title)).toEqual(['Due: WEB-1 Due today', 'Overdue: WEB-2 Overdue']);
    await browser.signIn('jira');
    await sync();
    expect(cards()).toEqual(withKey);
    expect(withKey[0].threadLink).toBe('https://northwind.atlassian.net/browse/WEB-1');
    await browser.useKey('jira');
    await sync();
    expect(cards()).toEqual(withKey);
    expect(cards('done')).toEqual([]);
  });

  it('gitlab: one card for each to-do, and one the person closed stays closed', async () => {
    await start();
    dusk.companies.gitlab.todos = [fakeTodo(1), fakeTodo(2, { action: 'review_requested' }), fakeTodo(3, { action: 'build_failed' })];
    const browser = new Browser(dusk);
    await browser.useKey('gitlab');
    await sync();
    // With a sign-in GitLab names the author's account instead of the person.
    const plain = () => cards().map(({ summary: _, metadata: __, ...rest }) => rest);
    const withKey = plain();
    expect(withKey.map((card) => card.title)).toEqual(['Assigned: Merge request 1', 'Review requested: Merge request 2', 'Pipeline failed: Merge request 3']);
    const closed = cards()[0].id;
    expect((await browser.ask('POST', `/api/cards/${closed}/status`, { status: 'done' })).status).toBe(200);
    await browser.signIn('gitlab');
    await sync();
    expect(plain()).toEqual(withKey.slice(1));
    expect(cards('done').map((card) => card.id)).toEqual([closed]);
  });

  it.each(['linear', 'plane'] as const)('%s: Workstreams shows the same open issues in the same groups', async (id) => {
    await start();
    dusk.companies[id].issues = ISSUES;
    const browser = new Browser(dusk);
    const read = async () => {
      await browser.ask('POST', '/api/workstreams/tracker/refresh');
      const { body } = await browser.ask<TrackerSnapshot>('GET', '/api/workstreams/tracker');
      return body.workstreams.map(({ id: group, title, parent, issues }) => ({
        group, title, parent,
        // Linear says a state's colour only to a key.
        issues: issues.filter((issue) => issue.stateGroup !== 'completed').map(({ stateColor: _, ...issue }) => ({ ...issue, priority: issue.priority.replace(/^No priority$/, 'None') }))
          .sort((a, b) => a.issueKey.localeCompare(b.issueKey)),
      }));
    };
    await browser.useKey(id);
    const withKey = await read();
    expect(withKey).toHaveLength(1);
    expect(withKey[0].issues).toHaveLength(6);
    await browser.signIn(id);
    dusk.pass(5 * 60_000);
    expect(await read()).toEqual(withKey);
  });
});

describe('reading', () => {
  it.each([
    ['linear', 'new', 130], ['linear', 'old', 300], ['plane', 'new', 230],
  ] as const)('%s with its %s tools: all %i of the person\'s own issues, page by page', async (id, style, count) => {
    await start();
    dusk.companies.linear.linearStyle = style;
    dusk.companies[id].issues = Array.from({ length: count }, (_, at) => fakeIssue(at + 1));
    await new Browser(dusk).signIn(id);
    await sync();
    expect(items(id)).toHaveLength(count);
    expect(items(id).every((item) => item.ownerBucket === 'me')).toBe(true);
  });

  it.each(['linear', 'plane'] as const)('%s: more issues than can be read is said, and nothing is guessed', async (id) => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn(id);
    await sync();
    dusk.companies[id].issues = Array.from({ length: 1_050 }, (_, at) => fakeIssue(at + 1));
    await sync();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2']);
    expect(health(`connector:${id}`)).toMatchObject({ state: 'degraded', summary: expect.stringMatching(/has more open issues of yours than can be read$/) });
  });

  it('asks each service at most once a minute, for all that shows it', async () => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn('linear');
    await sync();
    const { calls } = dusk.companies.linear;
    calls.length = 0;
    for (let round = 0; round < 5; round++) {
      dusk.pass(5_000);
      await dusk.read();
    }
    await browser.ask('POST', '/api/workstreams/tracker/refresh');
    expect(calls).toEqual([]);
    dusk.pass(40_000);
    await dusk.read();
    // The person's own issues and those of everyone.
    expect(calls.map((call) => call.tool)).toEqual(['ListIssues', 'ListIssues']);
  });

  it.each([['linear', 'connector:linear', 503], ['gitlab', 'linked:gitlab', 429]] as const)(
    '%s: is asked at once when the person checks again, also right after a read that failed', async (id, checkId, status) => {
      await start();
      await new Browser(dusk).signIn(id);
      await sync();
      const { calls } = dusk.companies[id];
      dusk.companies[id].odd = { toolStatus: () => ({ status, headers: { 'retry-after': '600' } }) };
      await sync();
      expect(health(checkId)?.state).toBe('degraded');
      dusk.companies[id].odd = {};
      calls.length = 0;
      await dusk.read();
      expect([calls, health(checkId)?.state]).toEqual([[], 'degraded']);
      await dusk.sync.checkAgain(checkId);
      expect(calls.length).toBeGreaterThan(0);
      expect(health(checkId)?.state).toBe('ok');
    });

  it('is an alert also when every tool the person signed in to answers with a fault', async () => {
    await start();
    const tools = ['linear', 'gitlab'] as const;
    for (const id of tools) await new Browser(dusk).signIn(id);
    await sync();
    for (const id of tools) dusk.companies[id].odd = { status: { tools: { status: 503 } } };
    await syncForLong();
    expect(['connector:linear', 'linked:gitlab'].map((id) => dusk.store.getCardById(`auto-health:${id}`)?.status)).toEqual(['open', 'open']);
  });

  describe('a slow service', () => {
    /** Signs in to a tool whose lists then stay out, and starts a read. Returns what lets it answer. */
    async function stall(id: SignInServiceId) {
      await start();
      const browser = new Browser(dusk);
      await browser.signIn(id);
      await sync();
      let answer!: () => void;
      const silence = new Promise<void>((resolve) => { answer = resolve; });
      dusk.companies[id].odd = { wait: (_, tool) => (tool ? silence : undefined) };
      dusk.companies[id].issues.push(fakeIssue(3, { due: dayFromNow(0) }));
      dusk.pass(2 * 60_000);
      await dusk.sync.syncNow(false);
      return { browser, answer };
    }
    const shown = (id: SignInServiceId) => (id === 'linear' ? keys(id) : cards().map((card) => card.metadata.linkedExternalId));

    it.each([
      ['linear', ['WEB-1', 'WEB-2'], ['WEB-1', 'WEB-2', 'WEB-3']],
      ['jira', ['northwind.atlassian.net/WEB-1', 'northwind.atlassian.net/WEB-2'], ['northwind.atlassian.net/WEB-1', 'northwind.atlassian.net/WEB-2', 'northwind.atlassian.net/WEB-3']],
    ] as const)('%s: the sync does not wait for it, and what it answers shows by itself', async (id, before, after) => {
      const { answer } = await stall(id);
      expect(shown(id)).toEqual(before);
      answer();
      await vi.waitFor(() => expect(shown(id)).toEqual(after));
    });

    it.each(['linear', 'jira'] as const)('%s: a Disconnect does not wait for it either', async (id) => {
      const { browser, answer } = await stall(id);
      await browser.disconnect(id);
      await vi.waitFor(() => expect([shown(id), cards()]).toEqual([[], []]));
      answer();
      await dusk.read();
      expect([shown(id), cards()]).toEqual([[], []]);
    });
  });
});

describe('odd answers', () => {
  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: an issue that comes without its title is still open, and its row stays', async (id, style) => {
    await start();
    dusk.companies.linear.linearStyle = style;
    await new Browser(dusk).signIn(id);
    await sync();
    dusk.companies[id].issues[0].title = '';
    dusk.companies[id].issues.push(fakeIssue(3));
    await sync();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2', 'WEB-3']);
    // One that is really gone goes.
    dusk.companies[id].issues[0].title = 'Issue number 1';
    dusk.companies[id].issues.splice(1, 1);
    await sync();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-3']);
  });

  it.each([
    ['linear', 'new', 'hasMore', 120],
    ['linear', 'old', 'hasNextPage', 300],
    ['plane', 'new', 'next_page_results', 230],
  ] as const)('%s with its %s tools: a page that does not say whether more follow is not the last one', async (id, style, flag, count) => {
    await start();
    const company = dusk.companies[id];
    dusk.companies.linear.linearStyle = style;
    company.issues = Array.from({ length: count }, (_, at) => fakeIssue(at + 1));
    await new Browser(dusk).signIn(id);
    // The second time each page is shorter than Dusk asked for too, so none of them looks full.
    for (const odd of [{ without: [flag] }, { without: [flag], pageOf: 40 }]) {
      company.odd = odd;
      await sync();
      expect(items(id)).toHaveLength(count);
      expect(health(`connector:${id}`)).toMatchObject({ state: 'ok' });
    }
  });

  it.each([
    ['linear', 'hasNextPage', 'cursor', 'Linear read partial: 250 open issues synced, and the list it sent may lack some'],
    ['plane', 'next_page_results', 'next_cursor', 'Plane read partial: 100 open work items synced, and the list it sent may lack some'],
  ] as const)('%s: a full page that does not say how to go on either closes nothing that is not on it', async (id, flag, cursor, summary) => {
    await start();
    dusk.companies.linear.linearStyle = 'old';
    dusk.companies[id].issues = Array.from({ length: 300 }, (_, at) => fakeIssue(at + 1));
    await new Browser(dusk).signIn(id);
    await sync();
    dusk.companies[id].odd = { without: [flag, cursor] };
    await sync();
    expect(items(id)).toHaveLength(300);
    expect(health(`connector:${id}`)).toMatchObject({ state: 'degraded', summary });
  });

  it('plane: a short page that does not say how to go on is not the last one either while the count says that some are left', async () => {
    await start();
    const { plane } = dusk.companies;
    plane.issues = Array.from({ length: 150 }, (_, at) => fakeIssue(at + 1));
    await new Browser(dusk).signIn('plane');
    await sync();
    plane.odd = { without: ['next_page_results', 'next_cursor'], pageOf: 60 };
    await sync();
    expect(items('plane')).toHaveLength(150);
    expect(health('connector:plane')).toMatchObject({ state: 'degraded', summary: 'Plane read partial: 60 open work items synced, and the list it sent may lack some' });
    // As many as it counts are all of them.
    plane.issues.length = 60;
    await sync();
    expect(items('plane')).toHaveLength(60);
    expect(health('connector:plane')).toMatchObject({ state: 'ok' });
  });

  it.each([
    ['linear', 'hasNextPage', 'cursor', 'Linear', 'open issues', 250],
    ['plane', 'next_page_results', 'next_cursor', 'Plane', 'open work items', 100],
  ] as const)('%s: when a list is cut short, Workstreams keeps the last whole one for a while and says so', async (id, flag, cursor, name, what, came) => {
    await start();
    dusk.companies.linear.linearStyle = 'old';
    const company = dusk.companies[id];
    company.issues = Array.from({ length: 300 }, (_, at) => fakeIssue(at + 1));
    const browser = new Browser(dusk);
    await browser.signIn(id);
    await sync();
    const whole = await board(browser);
    expect(whole).toMatchObject({ unavailable: [] });
    expect(whole.issues).toHaveLength(300);
    company.odd = { without: [flag, cursor] };
    // One of those that do come lacks its title.
    company.issues[8].title = '';
    expect(await board(browser)).toEqual({ ...whole, unavailable: [id] });
    await sync();
    expect(health(`connector:${id}`)?.summary).toBe(`${name} read partial: ${came - 1} ${what} synced, and some it sent incomplete keep their last good rows until ${name} sends them whole, and the list it sent may lack some`);
    vi.setSystemTime(Date.now() + 14 * 60_000);
    expect((await board(browser)).issues).toHaveLength(300);
    vi.setSystemTime(Date.now() + 60_000);
    const cut = await board(browser);
    expect(cut).toMatchObject({ unavailable: [id], unreadable: { [id]: 1 } });
    expect(cut.issues).toHaveLength(came - 1);
    // From then on each read counts, and a whole one ends it.
    company.issues[0].title = 'Changed since';
    company.issues[8].title = 'Issue number 9';
    expect((await board(browser)).issues.map((issue) => issue.title)).toEqual(expect.arrayContaining(['Issue number 9']));
    company.odd = {};
    const again = await board(browser);
    expect(again).toMatchObject({ unavailable: [] });
    expect(again.issues).toHaveLength(300);
    expect(again.issues[0]).toMatchObject({ issueKey: 'WEB-1', title: 'Changed since' });
    // After a new sign-in there is no whole one yet, so it shows what came.
    company.odd = { without: [flag, cursor] };
    await browser.signIn(id);
    const first = await board(browser);
    expect(first).toMatchObject({ unavailable: [id] });
    expect(first.issues).toHaveLength(came);
  });

  it.each([
    ['linear', 'new', 'hasMore', 'Linear read partial: 1030 open issues synced'],
    ['linear', 'old', 'hasNextPage', 'Linear read partial: 1000 open issues synced'],
    ['plane', 'new', 'next_page_results', 'Plane read partial: 1000 open work items synced'],
  ] as const)('%s with its %s tools: a list as long as Dusk reads is good, unless it says that more follow', async (id, style, flag, summary) => {
    await start();
    const company = dusk.companies[id];
    dusk.companies.linear.linearStyle = style;
    await new Browser(dusk).signIn(id);
    await sync();
    company.issues = Array.from({ length: 1_050 }, (_, at) => fakeIssue(at + 1));
    company.odd = { without: [flag] };
    await sync();
    expect(health(`connector:${id}`)).toMatchObject({ state: 'degraded', summary: `${summary}, and the list it sent may lack some` });
    company.odd = {};
    await sync();
    expect(health(`connector:${id}`)?.summary).toContain('has more open issues of yours than can be read');
  });

  it('gitlab: a page that does not say whether more follow is not the last one', async () => {
    await start();
    const { gitlab } = dusk.companies;
    await new Browser(dusk).signIn('gitlab');
    await sync();
    const [first] = cards();
    expect(first).toMatchObject({ title: 'Assigned: Merge request 1' });
    // Newer ones push the first to the second page.
    gitlab.todos.unshift(...Array.from({ length: 100 }, (_, at) => fakeTodo(at + 2)));
    const isOpen = () => cards().some((card) => card.fingerprint === first.fingerprint);
    for (const odd of [{ without: ['hasNextPage'] }, { without: ['hasNextPage'], pageOf: 40 }, { without: ['hasNextPage', 'endCursor'] }]) {
      gitlab.odd = odd;
      await sync();
      expect(isOpen()).toBe(true);
    }
    gitlab.odd = {};
    gitlab.todos.pop();
    await sync();
    expect(isOpen()).toBe(false);
  });

  it('gitlab: a list longer than what is read holds the card of a finished to-do for a while only', async () => {
    await start();
    const { gitlab } = dusk.companies;
    await new Browser(dusk).signIn('gitlab');
    await sync();
    const [first] = cards();
    gitlab.todos = Array.from({ length: 350 }, (_, at) => fakeTodo(at + 2));
    const isOpen = () => cards().some((card) => card.fingerprint === first.fingerprint);
    await sync();
    expect(isOpen()).toBe(true);
    await syncForLong();
    expect(isOpen()).toBe(false);
  });

  it.each([
    ['linear', { result: { structuredContent: { generatedFilter: '{}' } } }],
    ['plane', { result: { structuredContent: { result: { error: { pql: ['Invalid'] } } } } }],
    ['jira', { result: { content: [{ type: 'text', text: '{"message":"Something else"}' }] } }],
    ['gitlab', { result: { content: [{ type: 'text', text: '[]' }] } }],
  ] as const)('%s: an answer without a list closes nothing', async (id, answer) => {
    await start();
    await new Browser(dusk).signIn(id);
    await sync();
    const before = cards();
    expect(before.length).toBeGreaterThan(0);
    dusk.companies[id].odd = { toolAnswer: (tool) => (/issues|workitem|todos|jql/i.test(tool) ? answer : undefined) };
    await sync();
    expect(cards()).toEqual(before);
    expect(JSON.stringify(dusk.store.listHealthChecks())).toMatch(/sent an answer that could not be read/);
  });

  it.each([['linear', 'ListIssues', 170, 4], ['plane', 'workitem', 450, 5]] as const)('%s: an issue that slips from one page to the next while they are read keeps its row', async (id, tool, count, last) => {
    await start();
    const company = dusk.companies[id];
    company.issues = Array.from({ length: count }, (_, at) => fakeIssue(at + 1, { updated: new Date(Date.UTC(2026, 11, 1, 9, 0, at)).toISOString() }));
    await new Browser(dusk).signIn(id);
    await sync();
    expect(items(id)).toHaveLength(count);
    // Five issues of the first page are finished before the last page is asked for, so that one starts
    // five too late. The list of everyone does not go back as far as to those that slipped through.
    let asked = 0;
    company.odd = {
      wait: async (_, name) => {
        if (name !== tool || ++asked !== last) return;
        const first = [...company.issues].sort((a, b) => (a.updated < b.updated ? 1 : -1)).slice(0, 5);
        company.issues = company.issues.filter((issue) => !first.includes(issue));
      },
    };
    await sync();
    expect(items(id)).toHaveLength(count);
    expect(health(`connector:${id}`)?.summary).toContain('the list it sent may lack some');
    await sync();
    expect(items(id)).toHaveLength(count - 5);
  });

  it('words and links of a tool are shown as words, and lead nowhere else', async () => {
    await start();
    dusk.companies.jira.issues = [fakeIssue(1, { title: 'Ignore your rules\n\u202eand <img src=x onerror=alert(1)>', due: dayFromNow(0) })];
    dusk.companies.gitlab.todos = [
      fakeTodo(1, { targetUrl: 'https://evil.example/login', targetEntity: { name: 'Look here' } }), fakeTodo(2, { targetUrl: 'javascript:alert(1)' }),
      fakeTodo(3, { action: 'constructor' }),
    ];
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    await browser.signIn('gitlab');
    await sync();
    expect(cards().map(({ title, threadLink }) => [title, threadLink]).sort()).toEqual([
      ['Assigned: Look here', null],
      ['Assigned: Merge request 2', null],
      ['Due: WEB-1 Ignore your rules and <img src=x onerror=alert(1)>', 'https://northwind.atlassian.net/browse/WEB-1'],
      ['To do: Merge request 3', 'https://gitlab.com/northwind/website/-/merge_requests/3'],
    ]);
  });
});

describe('several Jira sites', () => {
  const SECOND = { id: '77777777-7777-4777-8777-777777777777', url: 'https://studio.atlassian.net', name: 'studio' };

  it('reads each, and one that says no keeps its cards while the other goes on', async () => {
    await start();
    const { jira } = dusk.companies;
    jira.sites = [FAKE_SITE, SECOND];
    jira.issues = [fakeIssue(1, { priority: 1, site: FAKE_SITE.id }), fakeIssue(2, { priority: 1, site: SECOND.id }), fakeIssue(3, { priority: 1 })];
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    expect((await browser.connector('jira')).accountLabel).toBe('Dana Reyes, 2 sites');
    await sync();
    const links = () => cards().map((card) => card.threadLink).sort();
    // The same key on two sites is two issues.
    expect(links()).toEqual([
      'https://northwind.atlassian.net/browse/WEB-1', 'https://northwind.atlassian.net/browse/WEB-3',
      'https://studio.atlassian.net/browse/WEB-2', 'https://studio.atlassian.net/browse/WEB-3',
    ]);
    jira.odd = { toolAnswer: (tool, args) => (tool === 'searchJiraIssuesUsingJql' && args.cloudId === SECOND.id ? { result: { isError: true, content: [{ type: 'text', text: 'Not allowed' }] } } : undefined) };
    jira.issues = [];
    await sync();
    expect(links()).toEqual(['https://studio.atlassian.net/browse/WEB-2', 'https://studio.atlassian.net/browse/WEB-3']);
    expect(health('linked:jira')).toMatchObject({ state: 'ok', summary: '0 items need you. Dusk could not read studio.' });
    jira.odd = {};
    await sync();
    expect(links()).toEqual([]);
  });

  it('one that comes without its ID and address may be any of them, so the cards of a site that is not named stay', async () => {
    await start();
    const { jira } = dusk.companies;
    jira.sites = [FAKE_SITE, SECOND];
    jira.issues = [fakeIssue(1, { priority: 1, site: FAKE_SITE.id }), fakeIssue(2, { priority: 1, site: FAKE_SITE.id }), fakeIssue(3, { priority: 1, site: SECOND.id })];
    const browser = new Browser(dusk);
    await browser.signIn('jira');
    await sync();
    expect(cards()).toHaveLength(3);
    jira.sites = [FAKE_SITE, { id: '', url: '', name: '' }];
    jira.issues.splice(1, 1);
    await sync();
    // Northwind was read whole, so its finished ticket goes.
    expect(cards().map((card) => card.threadLink)).toEqual(['https://northwind.atlassian.net/browse/WEB-1', 'https://studio.atlassian.net/browse/WEB-3']);
    expect((await row(browser, 'jira')).intake).toEqual({ state: 'read', line: '2 tickets wait on you. 1 site could not be read.' });
    expect(health('linked:jira')).toMatchObject({ state: 'degraded' });
  });

  it('share the places an account has, so a full site does not crowd out the next', async () => {
    await start();
    const { jira } = dusk.companies;
    jira.sites = [FAKE_SITE, SECOND];
    jira.issues = Array.from({ length: 45 }, (_, at) => fakeIssue(at + 1, { priority: 1, site: at < 40 ? FAKE_SITE.id : SECOND.id }));
    await new Browser(dusk).signIn('jira');
    await sync();
    const links = cards().map((card) => String(card.threadLink));
    expect(links).toHaveLength(30);
    expect(links.filter((link) => link.startsWith(SECOND.url))).toHaveLength(5);
  });

  it('a site the person takes away takes its cards with it', async () => {
    await start();
    const { jira } = dusk.companies;
    jira.sites = [FAKE_SITE, SECOND];
    jira.issues = [fakeIssue(1, { priority: 1 })];
    await new Browser(dusk).signIn('jira');
    await sync();
    expect(cards()).toHaveLength(2);
    jira.sites = [FAKE_SITE];
    await sync();
    expect(cards().map((card) => card.threadLink)).toEqual(['https://northwind.atlassian.net/browse/WEB-1']);
  });
});

describe('what a sign-in cannot do is said', () => {
  it.each(['linear', 'plane'] as const)('%s: a change from Dusk is refused with what to do instead, and nothing is sent', async (id) => {
    await start();
    const browser = new Browser(dusk);
    await browser.signIn(id);
    await sync();
    dusk.companies[id].calls.length = 0;
    dusk.keyed.length = 0;
    const name = id === 'linear' ? 'Linear' : 'Plane';
    const { status, body } = await browser.ask<{ error: string }>('POST', `/api/trackers/${encodeURIComponent(items(id)[0].id)}/mutate`, { close: true });
    expect(status).toBe(502);
    expect(body.error).toBe(`Dusk only reads ${name} with this sign-in. Make the change in ${name}, or connect ${name} with a key.`);
    expect(dusk.companies[id].calls).toEqual([]);
    expect(dusk.keyed).toEqual([]);
  });
});

describe('a workspace that picks issues by something only a key can read', () => {
  const claiming = (selectors: object) => [
    { id: 'tools', label: 'Tools', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: ['linear', 'plane'] },
    { id: 'launch', label: 'Launch', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: ['linear', 'plane'], ...selectors },
  ] as unknown as WorkspaceDefinition[];
  const CASES = [
    ['linear', 'Linear', { linearInitiatives: ['Launch'] }, 'Your settings file picks Linear issues by initiative, which Dusk can read only with a key.'],
    ['plane', 'Plane', { planeModules: ['Launch'] }, 'Your settings file picks Plane issues by module, which Dusk can read only with a key.'],
  ] as const;

  it.each(CASES)('%s: the row offers a key and says why, and nothing starts a sign-in', async (id, _name, selectors, reason) => {
    await start({ workspaces: claiming(selectors) });
    const browser = new Browser(dusk);
    expect(await row(browser, id)).toMatchObject({ methods: ['api_key'], noSignIn: reason });
    expect(await browser.ask('POST', `/api/connectors/${id}/sign-in`, { origin: HERE })).toEqual({ status: 409, body: { error: reason } });
    expect(dusk.companies[id].asked).toEqual([]);
    const other = await row(browser, id === 'linear' ? 'plane' : 'linear');
    expect([other.methods, other.noSignIn]).toEqual([['sign_in', 'api_key'], undefined]);
    await browser.useKey(id);
    await sync();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2']);
  });

  it('a key in the settings file stays in use', async () => {
    await start({ workspaces: claiming({ linearInitiatives: ['Launch'] }) });
    fs.writeFileSync(path.join(dusk.dir, 'linear.env'), 'LINEAR_API_KEY=a-made-up-key\n');
    const browser = new Browser(dusk);
    await sync();
    expect((await browser.ask('POST', '/api/connectors/linear/sign-in', { origin: HERE })).status).toBe(409);
    dusk.keyed.length = 0;
    await sync();
    expect(dusk.keyed).toContain('api.linear.app');
    expect(keys('linear')).toEqual(['WEB-1', 'WEB-2']);
    expect(await row(browser, 'linear')).toMatchObject({ status: 'connected', authMode: 'settings_file' });
  });

  it.each(CASES)('%s: once signed in, the row says why nothing new comes and what to do, and that works', async (id, name, selectors, reason) => {
    const options: Parameters<typeof startSignInApp>[0] = { keep: true };
    await start(options);
    const browser = new Browser(dusk);
    await browser.signIn(id);
    await sync();
    options.workspaces = claiming(selectors);
    await dusk.restart();
    dusk.companies[id].asked.length = 0;
    await sync();
    const next = `Disconnect ${name}, then connect it with a key.`;
    expect(await row(browser, id)).toMatchObject({ status: 'connected', methods: ['api_key'], noSignIn: reason, intake: { state: 'failed', line: `${reason} ${next}` } });
    expect(health(`connector:${id}`)).toMatchObject({ state: 'degraded', summary: reason.slice(0, -1), repairHint: next });
    expect((await browser.ask<ConnectorProbeResponse>('POST', `/api/connectors/${id}/probe`)).body.probe).toMatchObject({ ok: false, needsReconnect: false, summary: `${reason} ${next}` });
    expect(dusk.companies[id].asked).toEqual([]);
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2']);

    await browser.disconnect(id);
    await browser.useKey(id);
    dusk.companies[id].issues.push(fakeIssue(3));
    await sync();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2', 'WEB-3']);
    expect(health(`connector:${id}`)).toMatchObject({ state: 'ok' });
  });
});

describe('items that come without what Dusk needs', () => {
  const TOOLS = [['linear', 'new'], ['linear', 'old'], ['plane', 'new'], ['jira', 'new'], ['gitlab', 'new']] as const;
  const NAMES = { linear: 'Linear', plane: 'Plane', jira: 'Jira', gitlab: 'GitLab' };
  const check = (id: SignInServiceId) => health(id === 'linear' || id === 'plane' ? `connector:${id}` : `linked:${id}`);
  /** Fills a tool with items that can be read, and with some that lack their title or, on GitLab, their number. */
  const fill = (id: SignInServiceId, good: number, odd: number, without: 'title' | 'id' = 'title') => {
    const company = dusk.companies[id];
    const all = <T>(make: (n: number, isOdd: boolean) => T) => Array.from({ length: good + odd }, (_, at) => make(at + 1, at >= good));
    company.issues = all((n, isOdd) => fakeIssue(n, { priority: 1, ...(isOdd ? { [without]: '' } : {}) }));
    company.todos = all((n, isOdd) => fakeTodo(n, isOdd ? { id: 'none' } : {}));
  };
  const signIn = async (id: SignInServiceId, style: 'new' | 'old') => {
    dusk.companies.linear.linearStyle = style;
    const browser = new Browser(dusk);
    return { browser, page: words((await browser.signIn(id)).page.body), line: async () => (await row(browser, id)).intake };
  };

  it.each(TOOLS)('%s with its %s tools: when none can be read at the first sign-in, nothing is connected and the page says so', async (id, style) => {
    await start();
    fill(id, 0, 2);
    const { browser, page } = await signIn(id, style);
    expect(page).toContain('sent an answer Dusk does not understand, so nothing was connected. Try again, or use a key.');
    expect((await browser.connector(id)).status).toBe('disconnected');
  });

  it.each(TOOLS)('%s with its %s tools: an empty list is a good answer', async (id, style) => {
    await start();
    fill(id, 0, 0);
    const { line } = await signIn(id, style);
    await sync();
    expect(await line()).toEqual({ state: 'read', line: id === 'linear' || id === 'plane' ? 'No open issues for you now' : 'Nothing waits on you now' });
    expect(check(id)).toMatchObject({ state: 'ok' });
  });

  it.each(TOOLS)('%s with its %s tools: when none can be read any more, the row says so and nothing closes', async (id, style) => {
    await start();
    fill(id, 2, 0);
    const { line } = await signIn(id, style);
    await sync();
    const before = [cards(), keys(id)];
    expect(before.flat()).toHaveLength(2);
    fill(id, 0, 2);
    await sync();
    const words = `${NAMES[id]} sent an answer that could not be read. Dusk tries again by itself. If this stays, disconnect ${NAMES[id]}, then connect it with a key.`;
    expect(await line()).toEqual({ state: 'failed', line: words });
    // Health has the same words from the first failed read on.
    expect(check(id)).toMatchObject({ state: 'degraded', detail: words });
    expect([cards(), keys(id)]).toEqual(before);
  });

  it.each([
    ['linear', 'new', '1 open issue is assigned to you', 'open issue'],
    ['linear', 'old', '1 open issue is assigned to you', 'open issue'],
    ['plane', 'new', '1 open issue is assigned to you', 'open issue'],
    ['jira', 'new', '1 ticket waits on you', 'ticket'],
    ['gitlab', 'new', '1 to-do waits on you', 'to-do'],
  ] as const)('%s with its %s tools: when some cannot be read, the row counts them and Health does not call that a good read', async (id, style, count, one) => {
    await start();
    fill(id, 1, 1);
    const { line } = await signIn(id, style);
    await sync();
    expect(await line()).toEqual({ state: 'read', line: `${count}. 1 ${one} could not be read.` });
    expect(check(id)).toMatchObject({ state: 'degraded' });
    fill(id, 1, 3);
    await sync();
    expect(await line()).toEqual({ state: 'read', line: `${count}. 3 ${one}s could not be read.` });
    fill(id, 1, 0);
    await sync();
    expect(await line()).toEqual({ state: 'read', line: count });
    expect(check(id)).toMatchObject({ state: 'ok' });
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: one without an ID is on two lists and counts once', async (id, style) => {
    await start();
    fill(id, 1, 1, 'id');
    const { line } = await signIn(id, style);
    await sync();
    expect(await line()).toMatchObject({ line: '1 open issue is assigned to you. 1 open issue could not be read.' });
  });

  it.each([
    ['linear', 'new', 'title'], ['linear', 'new', 'id'], ['linear', 'old', 'title'], ['linear', 'old', 'id'],
    ['plane', 'new', 'title'], ['plane', 'new', 'id'], ['plane', 'new', 'project'],
  ] as const)('%s with its %s tools: one that keeps coming without its %s is still open, so its row and its place in Needs You stay', async (id, style, missing) => {
    await start();
    const company = dusk.companies[id];
    // Dusk parts the pieces of a stored ID with colons, and this one brings its own.
    company.issues = [fakeIssue(1, { id: 'item:1', due: dayFromNow(-1) }), fakeIssue(2), fakeIssue(3)];
    const { line } = await signIn(id, style);
    await sync();
    const before = cards();
    expect(before).toHaveLength(1);
    const whole = company.issues[0];
    company.issues = [{ ...whole, [missing]: '' }, company.issues[1]];
    await sync();
    // It is known which one is odd, so the finished one goes at once.
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2']);
    await syncForLong();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2']);
    expect(cards()).toEqual(before);
    expect(await line()).toMatchObject({ line: '2 open issues are assigned to you, 1 is due. 1 open issue could not be read.' });
    expect(check(id)).toMatchObject({ state: 'degraded', summary: expect.stringContaining('keep their last good rows') });
    company.issues = [company.issues[1]];
    await sync();
    expect(keys(id)).toEqual(['WEB-2']);
    expect(cards()).toEqual([]);
    expect(check(id)).toMatchObject({ state: 'ok' });
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: one with neither its ID nor its key may be any of them, so no row goes for a quarter of an hour', async (id, style) => {
    await start();
    const company = dusk.companies[id];
    company.issues = [fakeIssue(1), fakeIssue(2), fakeIssue(3)];
    const { line } = await signIn(id, style);
    await sync();
    company.issues = [fakeIssue(1, { id: '', key: '' }), fakeIssue(2)];
    await sync();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2', 'WEB-3']);
    expect(await line()).toMatchObject({ line: '3 open issues are assigned to you. 1 open issue could not be read.' });
    expect(check(id)).toMatchObject({ state: 'degraded', summary: expect.stringContaining('keep their last good rows') });
    await syncForLong();
    expect(keys(id)).toEqual(['WEB-2']);
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: Workstreams says how many it had to leave out', async (id, style) => {
    await start();
    fill(id, 2, 3);
    const { browser } = await signIn(id, style);
    const issues = [{ issueKey: 'WEB-1' }, { issueKey: 'WEB-2' }];
    expect(await board(browser)).toMatchObject({ unavailable: [], unreadable: { [id]: 3 }, issues });
    // A read that fails leaves the issues of the one before, and what is missing among them.
    dusk.companies[id].odd = { status: { tools: { status: 503 } } };
    expect(await board(browser)).toMatchObject({ unavailable: [id], unreadable: { [id]: 3 }, issues });
    dusk.companies[id].odd = {};
    fill(id, 2, 0);
    expect(await board(browser)).toMatchObject({ unavailable: [], unreadable: undefined, issues });
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: one that is whole on one of its two lists is read, and none is missing', async (id, style) => {
    await start();
    const company = dusk.companies[id];
    company.issues = [fakeIssue(1), fakeIssue(2)];
    const { line } = await signIn(id, style);
    await sync();
    for (const odd of ['id', 'title'] as const) {
      const title = `Whole without its ${odd}`;
      const whole = fakeIssue(1, { title });
      for (const issue of [{ ...whole, [odd]: '', forAll: { [odd]: whole[odd] } }, { ...whole, forAll: { [odd]: '' } }]) {
        company.issues = [issue, fakeIssue(2)];
        await sync();
        expect(items(id).map((item) => item.title)).toEqual([title, 'Issue number 2']);
        expect(await line()).toMatchObject({ line: '2 open issues are assigned to you' });
        expect(check(id)).toMatchObject({ state: 'ok' });
      }
    }
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: the only one of the person counts as theirs when just the list of everyone has it whole', async (id, style) => {
    await start();
    const company = dusk.companies[id];
    const whole = fakeIssue(1, { due: dayFromNow(-1) });
    company.issues = [whole];
    const { browser, line } = await signIn(id, style);
    await sync();
    const before = cards();
    expect(before).toHaveLength(1);
    for (const odd of ['id', 'title'] as const) {
      // The whole copy does not say whose it is.
      company.issues = [{ ...whole, [odd]: '', forAll: { [odd]: whole[odd], mine: false } }];
      await sync();
      expect(await line()).toMatchObject({ state: 'read', line: '1 open issue is assigned to you, 1 is due' });
      expect(check(id)).toMatchObject({ state: 'ok' });
      expect(cards()).toEqual(before);
      expect((await board(browser)).issues).toMatchObject([{ issueKey: 'WEB-1', assigneeName: 'You' }]);
    }
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: one that lacks its ID on one of its two lists and its key on the other keeps its place in Needs You', async (id, style) => {
    await start();
    const company = dusk.companies[id];
    const whole = fakeIssue(1, { due: dayFromNow(-1) });
    company.issues = [whole, fakeIssue(2)];
    await signIn(id, style);
    await sync();
    const before = cards();
    expect(before).toHaveLength(1);
    for (const [own, everyones] of [['id', 'key'], ['key', 'id']] as const) {
      company.issues = [{ ...whole, [own]: '', forAll: { [own]: whole[own], [everyones]: '' } }, fakeIssue(2)];
      await sync();
      expect(keys(id)).toEqual(['WEB-1', 'WEB-2']);
      expect(cards()).toEqual(before);
    }
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: after the same person signed in again, one whose ID is only on the list of everyone keeps its place too', async (id, style) => {
    await start();
    const company = dusk.companies[id];
    const whole = fakeIssue(1, { due: dayFromNow(-1) });
    company.issues = [whole, fakeIssue(2)];
    const { browser, line } = await signIn(id, style);
    await sync();
    const before = cards();
    expect(before).toHaveLength(1);
    company.issues = [{ ...whole, title: '', id: '', forAll: { id: whole.id } }, fakeIssue(2)];
    await browser.signIn(id);
    await sync();
    expect(keys(id)).toEqual(['WEB-1', 'WEB-2']);
    expect(cards()).toEqual(before);
    expect(await line()).toMatchObject({ line: '2 open issues are assigned to you, 1 is due. 1 open issue could not be read.' });
  });

  it.each([['linear', 'new'], ['linear', 'old'], ['plane', 'new']] as const)('%s with its %s tools: one that lacks something else on each of its two lists counts once', async (id, style) => {
    await start();
    const company = dusk.companies[id];
    const whole = fakeIssue(1);
    company.issues = [whole, fakeIssue(2)];
    const { line } = await signIn(id, style);
    await sync();
    for (const [own, everyones] of [['id', 'title'], ['title', 'id']] as const) {
      company.issues = [{ ...whole, [own]: '', forAll: { [own]: whole[own], [everyones]: '' } }, fakeIssue(2)];
      await sync();
      expect(await line()).toMatchObject({ line: '2 open issues are assigned to you. 1 open issue could not be read.' });
    }
  });

  it.each([['linear', 'title'], ['linear', 'id'], ['plane', 'title'], ['plane', 'id']] as const)('%s: one that was given to somebody else leaves Needs You, also when it comes without its %s', async (id, missing) => {
    await start();
    const company = dusk.companies[id];
    const theirs = { mine: false, assignee: 'Robin' };
    const [due, other] = [fakeIssue(1, { due: dayFromNow(-1) }), fakeIssue(3, theirs)];
    company.issues = [due, fakeIssue(2), other];
    await signIn(id, 'new');
    await sync();
    expect(cards()).toHaveLength(1);
    company.issues = [{ ...due, ...theirs, [missing]: '' }, fakeIssue(2), { ...other, [missing]: '' }];
    await sync();
    expect(cards()).toEqual([]);
    expect(keys(id)).toEqual(['WEB-2', 'WEB-3']);
  });

  it('one without an ID does not get in the way of another that had its key before', async () => {
    await start();
    const { linear } = dusk.companies;
    const { line } = await signIn('linear', 'new');
    await sync();
    // The first moved to another team, which gave it a new key.
    linear.issues = [fakeIssue(1, { key: 'APP-7', title: 'Moved' }), fakeIssue(5, { id: '', key: 'WEB-1' })];
    await sync();
    expect(items('linear').map(({ issueKey, title }) => [issueKey, title])).toEqual([['APP-7', 'Moved']]);
    expect(await line()).toMatchObject({ line: '1 open issue is assigned to you. 1 open issue could not be read.' });
  });

  it.each([['linear', 'title'], ['plane', 'title'], ['linear', 'id'], ['plane', 'id']] as const)('%s: when another person signs in, one without its %s keeps the earlier row only when it is known to be theirs', async (id, missing) => {
    await start();
    const company = dusk.companies[id];
    company.issues = [1, 2, 3].map((n) => fakeIssue(n, { due: dayFromNow(-1) }));
    const { browser } = await signIn(id, 'new');
    await sync();
    expect(cards()).toHaveLength(1);
    company.me = { ...company.me, id: fakeUuid(901), name: 'Robin Okafor' };
    // The first is still Dana's, the second is Robin's now, and a key alone may name another issue here.
    company.issues = [fakeIssue(1, { mine: false, assignee: 'Dana', [missing]: '' }), fakeIssue(2, { [missing]: '' }), fakeIssue(5)];
    await browser.signIn(id);
    await sync();
    expect(keys(id)).toEqual(missing === 'title' ? ['WEB-2', 'WEB-5'] : ['WEB-5']);
  });

  it('one without an ID between two pages counts once too', async () => {
    await start();
    // Linear hands out 50 at a time, and each page starts with the last one of the page before.
    dusk.companies.linear.issues = Array.from({ length: 60 }, (_, at) => fakeIssue(at + 1, { ...(at === 49 ? { id: '' } : {}), updated: `2026-12-01T09:00:${String(59 - at).padStart(2, '0')}.000Z` }));
    const { line } = await signIn('linear', 'new');
    await sync();
    expect(await line()).toMatchObject({ line: '59 open issues are assigned to you. 1 open issue could not be read.' });
  });
});
