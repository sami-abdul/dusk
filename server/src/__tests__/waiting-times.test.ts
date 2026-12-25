import fs from 'node:fs';
import path from 'node:path';
import { BRAND } from '@dusk/shared/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountsBench, type AccountsBench } from './fakes/bench.js';
import { make, SERVICE_IDS, type FakeReply, type FakeRequest, type ServiceId } from './fakes/services.js';

/** Services that ask to be left alone for a while, and how often they are asked otherwise. Every one of them is made up. */

/** While `quick`, a wait in the middle of a read passes at once, on the clock that the test moves. */
const naps = vi.hoisted(() => ({ quick: false }));
vi.mock('node:timers/promises', async (original) => {
  const real = await original<typeof import('node:timers/promises')>();
  const nap = async (ms: number) => { vi.setSystemTime(Date.now() + ms); };
  return { ...real, setTimeout: (...args: Parameters<typeof real.setTimeout>) => (naps.quick ? nap(args[0] ?? 0) : real.setTimeout(...args)) };
});

let bench: AccountsBench;
afterEach(async () => {
  naps.quick = false;
  await bench?.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Starts Dusk at noon, with a clock that only the test moves. On a new day each tool is read anew. */
async function start(options?: Parameters<typeof accountsBench>[0]) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date().setHours(12, 0, 0, 0) });
  bench = await accountsBench(options);
}
/** Lets minutes go by. Then the timer reads once. */
async function later(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * 60_000);
  await bench.tick();
}

/** What a service sends whose limit is used up for so many minutes, the way that one says it. */
function limited(id: ServiceId, minutes: number): FakeReply {
  const at = Date.now() + minutes * 60_000;
  const seconds = String(Math.floor(at / 1000));
  switch (id) {
    case 'github': return { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': seconds }, body: { message: 'API rate limit exceeded for user ID 1.' } };
    case 'gitlab': return { status: 429, headers: { 'ratelimit-remaining': '0', 'ratelimit-resettime': new Date(at).toUTCString() } };
    case 'linear': return { status: 429, headers: { 'x-ratelimit-requests-remaining': '0', 'x-ratelimit-requests-reset': String(at) } };
    case 'plane': return { status: 429, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': seconds } };
    default: return { status: 429, headers: { 'retry-after': String(minutes * 60) } };
  }
}
/** From now on a service says so to every request, or to those that `when` picks. */
function limit(id: ServiceId, minutes: number, when: (req: FakeRequest) => boolean = () => true) {
  bench.services.services[id].instead = (req) => (when(req) ? limited(id, minutes) : undefined);
}
const asBefore = (id: ServiceId) => { bench.services.services[id].instead = undefined; };

const requests = () => Object.fromEntries(SERVICE_IDS.map((id) => [id, bench.services.services[id].requests.length]));
/** Whether a service gets any request while `act` goes on. */
async function isAsked(id: ServiceId, act: () => Promise<unknown>): Promise<boolean> {
  const before = requests()[id];
  await act();
  return requests()[id] > before;
}
/** What the tools' own rows say in setup and Settings. */
async function lines(): Promise<Record<string, string>> {
  const res = await bench.app.inject({ method: 'GET', url: '/api/connectors/setup' });
  const services: { id: string; intake?: { line: string } }[] = res.json().services;
  return Object.fromEntries(SERVICE_IDS.map((id) => [id, services.find((one) => one.id === id)?.intake?.line ?? '']));
}
const alerts = () => bench.openCards().filter((title) => /^(?:Nothing new from|Connect) /.test(title));
const triage = () => bench.store.listCards('open').filter((card) => card.kind === 'tracker_triage').map((card) => card.metadata.trackerItemIds);

/** Settings files that hold a key for Linear and for Plane. */
function settingsFiles() {
  const dir = fs.mkdtempSync(path.join(process.env.HOME!, 'settings-'));
  const file = (id: string) => path.join(dir, `${id}.env`);
  const write = (id: 'linear' | 'plane', key: string) => fs.writeFileSync(file(id), `${id.toUpperCase()}_API_KEY=${key}\n`);
  write('linear', 'key-linear');
  write('plane', 'key-plane');
  const config = { linearEnvFile: file('linear'), planeEnvFile: file('plane'), planeBaseUrl: 'https://api.plane.so', planeWorkspaceSlug: 'northwind' };
  return { config, write };
}

describe('a service whose limit is used up', () => {
  it('is not asked before that is over, also after a restart, and is asked as soon as it is', async () => {
    await start();
    bench.services.fill();
    for (const id of SERVICE_IDS) await bench.connect(id);
    await bench.tick();
    const cards = bench.openCards().sort();
    const before = requests();
    for (const id of SERVICE_IDS) limit(id, 40);
    await later(1);
    const refused = requests();
    expect(SERVICE_IDS.filter((id) => refused[id] === before[id])).toEqual([]);
    await later(10);
    await bench.restart();
    await later(10);
    await later(18);
    expect(requests()).toEqual(refused);
    expect(bench.openCards().sort()).toEqual(cards);
    for (const line of Object.values(await lines())) {
      expect(line.replace(/^\w+/, 'It')).toBe(`It asks to be read less often for a while. ${BRAND.name} tries again by itself.`);
    }
    SERVICE_IDS.forEach(asBefore);
    await later(3);
    const again = requests();
    expect(SERVICE_IDS.filter((id) => again[id] === refused[id])).toEqual([]);
    expect(Object.values(await lines()).filter((line) => /less often|Reading/.test(line))).toEqual([]);
    expect(bench.openCards().sort()).toEqual(cards);
  });

  it('has its work on the card of a new day all the same', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 23, 40) });
    bench = await accountsBench();
    bench.services.linear.mine.push(make.linearIssue(1, { dueDate: '2026-12-24' }));
    await bench.connect('linear');
    await bench.tick();
    expect(triage()).toEqual([]);
    limit('linear', 40);
    await later(1);
    await bench.restart();
    await later(30);
    expect(triage()).toEqual([['linear:linear-issue-1']]);
  });

  it('is asked when the person wants to know', async () => {
    await start();
    await bench.connect('github');
    await bench.tick();
    limit('github', 40);
    await later(1);
    expect(await isAsked('github', () => bench.sync.syncNow(true))).toBe(false);
    expect(await isAsked('github', () => bench.sync.checkAgain('linked:github'))).toBe(true);
    // The check of the key meets the same limit, which says nothing about the key.
    const { probe } = (await bench.app.inject({ method: 'POST', url: '/api/connectors/github/probe' })).json();
    expect([probe.status, probe.needsReconnect, alerts()]).toEqual(['error', false, []]);
    // Nor does a request that fails in another way say that the wait is over, or that GitHub fails for long.
    const noAnswer = () => { throw new TypeError('fetch failed'); };
    for (const fails of [() => ({ status: 502 }), noAnswer]) {
      bench.services.services.github.instead = fails;
      await bench.sync.checkAgain('linked:github');
      expect(await isAsked('github', () => later(1))).toBe(false);
    }
    expect((await lines()).github).toContain('asks to be read less often for a while');
    expect(await isAsked('github', () => later(40))).toBe(true);
    expect(alerts()).toEqual([]);
    asBefore('github');
    await bench.app.inject({ method: 'POST', url: '/api/connectors/github/probe' });
    expect(await bench.until(() => bench.health('linked:github')?.state === 'ok')).toBe(true);
    expect((await lines()).github).toBe('Nothing waits on you now');
  });

  it('is an alert only once that goes on for two hours', async () => {
    await start();
    await bench.connect('github');
    await bench.tick();
    limit('github', 60);
    await later(1);
    expect(await isAsked('github', () => later(61))).toBe(true);
    expect(alerts()).toEqual([]);
    await later(61);
    expect(alerts()).toEqual(['Nothing new from GitHub for a while']);
  });

  it('says nothing about another account there', async () => {
    await start();
    await bench.connect('github');
    await bench.tick();
    limit('github', 40);
    await later(1);
    asBefore('github');
    bench.services.github.review.push(make.githubPull(1));
    await bench.connect('github', { apiKey: 'key-of-lee' });
    expect(await bench.until(() => bench.openCards().some((title) => title.includes('Pull request 1')))).toBe(true);
  });

  it('says nothing about another key that the person puts into the settings file', async () => {
    const files = settingsFiles();
    await start({ configOverride: files.config });
    await bench.tick();
    limit('linear', 40);
    await later(1);
    expect(await isAsked('linear', () => later(1))).toBe(false);
    files.write('linear', 'key-of-lee');
    expect(await isAsked('linear', () => later(1))).toBe(true);
  });

  it('does not make another tool the one at fault when this computer loses its network', async () => {
    await start();
    for (const id of ['github', 'linear'] as const) await bench.connect(id);
    await bench.tick();
    limit('github', 40);
    await later(1);
    bench.services.services.linear.instead = () => { throw new TypeError('fetch failed'); };
    for (let round = 0; round < 6; round++) await later(5);
    expect(alerts()).toEqual([]);
    // GitHub answers again and Linear still does not, so now it is Linear.
    asBefore('github');
    for (const minutes of [10, 8, 8]) await later(minutes);
    expect(alerts()).toEqual(['Nothing new from Linear for a while']);
  });

  it('is not asked because of a change to an item either, which shows at once', async () => {
    await start();
    bench.services.linear.mine.push(make.linearIssue(1), make.linearIssue(2));
    await bench.connect('linear');
    await bench.tick();
    limit('linear', 40, ({ body }) => body.includes('myIssues'));
    await later(1);
    const reads = () => bench.services.services.linear.requests.filter(({ body }) => body.includes('myIssues')).length;
    const before = reads();
    const res = await bench.app.inject({ method: 'POST', url: '/api/trackers/linear:linear-issue-1/mutate', payload: { close: true } });
    expect(res.statusCode).toBe(200);
    // The read that follows a change waits for a moment first.
    expect(await bench.until(() => reads() > before, 2000)).toBe(false);
    expect(triage()).toEqual([['linear:linear-issue-2']]);
  });

  it('keeps what it sent before that, and is asked for the rest once it is over', async () => {
    await start();
    bench.services.linear.mine = Array.from({ length: 150 }, (_, n) => make.linearIssue(n + 1));
    limit('linear', 40, ({ body }) => /"after":"\d+"/.test(body));
    await bench.connect('linear');
    await bench.tick();
    await bench.restart();
    expect(await isAsked('linear', () => later(20))).toBe(false);
    expect((await lines()).linear).toBe(`100 open issues are assigned to you, 100 are due. ${BRAND.name} could not read the whole list, so more may wait.`);
    asBefore('linear');
    await later(21);
    expect((await lines()).linear).toBe('150 open issues are assigned to you, 150 are due');
  });

  it('is asked again after the clock of this computer was set back', async () => {
    await start();
    await bench.connect('github');
    limit('github', 40);
    await later(1);
    expect(await isAsked('github', () => later(-24 * 60))).toBe(true);
  });
});

it('a service that is out of order and says when to come back is asked then, and is an alert after fifteen minutes', async () => {
  await start();
  await bench.connect('jira');
  await bench.tick();
  bench.services.services.jira.instead = () => ({ status: 503, headers: { 'retry-after': '600' } });
  await later(1);
  expect(await isAsked('jira', () => later(9))).toBe(false);
  expect(await isAsked('jira', () => later(2))).toBe(true);
  expect(alerts()).toEqual([]);
  await later(11);
  expect(alerts()).toEqual(['Nothing new from Jira for a while']);
});

describe('Plane, which takes sixty requests a minute', () => {
  const projects = (count: number) => Array.from({ length: count }, (_, n) => make.planeProject(n + 1, [make.planeIssue(n + 1)]));

  it('is read by the timer at a third of that, and at once when the person reads again', async () => {
    await start();
    bench.services.plane.projects = projects(20);
    await bench.connect('plane');
    await bench.tick();
    const { length } = bench.services.services.plane.requests;
    expect(length).toBeGreaterThan(40);
    expect(await isAsked('plane', () => later(1))).toBe(false);
    expect(await isAsked('plane', () => later((length * 3) / 60 - 1))).toBe(true);
    expect(await isAsked('plane', () => bench.tick())).toBe(false);
    expect(await isAsked('plane', () => bench.sync.syncNow(true))).toBe(true);
  });

  it('is read again after ten minutes, however many requests that takes', async () => {
    await start();
    bench.services.plane.projects = projects(250);
    await bench.connect('plane');
    await bench.tick();
    expect(await isAsked('plane', () => later(9))).toBe(false);
    expect(await isAsked('plane', () => later(1.5))).toBe(true);
  });

  it('is read at once on a new day, so what is due then is on its card', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 23, 58) });
    bench = await accountsBench();
    bench.services.plane.projects = projects(40);
    await bench.connect('plane');
    await bench.tick();
    expect(await isAsked('plane', () => later(1))).toBe(false);
    expect(await isAsked('plane', () => later(1.5))).toBe(true);
  });

  it('is read at once with another key in the settings file', async () => {
    const files = settingsFiles();
    await start({ configOverride: files.config });
    bench.services.plane.projects = projects(40);
    await bench.tick();
    expect(await isAsked('plane', () => later(1))).toBe(false);
    files.write('plane', 'key-of-lee');
    expect(await isAsked('plane', () => later(1))).toBe(true);
  });

  it('lets go of an issue that is gone, also when its list never comes whole and every read takes minutes', async () => {
    await start();
    const all = projects(170);
    // Without its ID, this one can be any of those that did not come.
    all[0].issues.push(make.planeIssue(900, { id: null }));
    bench.services.plane.projects = all;
    bench.services.services.plane.instead = () => { vi.setSystemTime(Date.now() + 1000); return undefined; };
    await bench.connect('plane');
    await bench.tick();
    expect(bench.store.listTrackerItems()).toHaveLength(170);
    all[1].issues = [];
    for (let read = 0; read < 3; read++) await later(10.5);
    expect(bench.store.listTrackerItems()).toHaveLength(169);
  });

  it('is read twice a minute while that takes few requests', async () => {
    await start();
    bench.services.plane.projects = projects(3);
    await bench.connect('plane');
    await bench.tick();
    expect(await isAsked('plane', () => later(0.5))).toBe(true);
  });

  it('is waited for when its limit is reached in the middle of a read, so a large workspace comes whole', async () => {
    bench = await accountsBench();
    bench.services.plane.projects = projects(4);
    const second = { ends: 0, left: 0 };
    bench.services.services.plane.instead = () => {
      if (performance.now() >= second.ends) Object.assign(second, { ends: performance.now() + 1000, left: 8 });
      return second.left-- > 0 ? undefined : { status: 429, headers: { 'retry-after': '1' } };
    };
    await bench.connect('plane');
    await bench.tick();
    expect(await bench.until(() => bench.store.listTrackerItems().length > 0, 10_000)).toBe(true);
    expect((await lines()).plane).toBe('4 open issues are assigned to you, 4 are due');
  }, 15_000);

  it('comes whole also when its limit counts the last minute, so a request has to wait for an earlier one', async () => {
    await start();
    naps.quick = true;
    bench.services.plane.projects = projects(110);
    const taken: number[] = [];
    let sent = 0;
    bench.services.services.plane.instead = () => {
      const now = Date.now();
      // Every seventh request is a slow one.
      vi.setSystemTime(now + (++sent % 7 === 0 ? 3000 : 100));
      while (taken[0] <= now - 60_000) taken.shift();
      if (taken.length >= 60) return { status: 429, headers: { 'retry-after': String(Math.floor((taken[0] + 60_000 - now) / 1000)) } };
      taken.push(now);
      return undefined;
    };
    await bench.connect('plane');
    await bench.tick();
    expect((await lines()).plane).toBe('110 open issues are assigned to you, 110 are due');
  });
});

describe('GitHub asked through its own program', () => {
  /** A made-up `gh` that prints what the file `answer` holds, and ends like the real one without a network when there is none. */
  function installGh() {
    const dir = fs.mkdtempSync(path.join(process.env.HOME!, 'fake-gh-'));
    const file = path.join(dir, 'answer');
    fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\necho x >> '${dir}/runs'\n[ -e '${file}' ] || { echo 'error connecting to api.github.com' >&2; exit 1; }\ncat '${file}'\n`, { mode: 0o755 });
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
    return {
      answers: (status: string, headers: string[], body: unknown) => fs.writeFileSync(file, [`HTTP/2.0 ${status}`, ...headers, '', JSON.stringify(body)].join('\r\n')),
      noNetwork: () => fs.rmSync(file, { force: true }),
      runs: () => fs.readFileSync(path.join(dir, 'runs'), 'utf8').length / 2,
    };
  }
  const connect = () => bench.app.inject({ method: 'POST', url: '/api/connectors/github/connect', payload: { method: 'gh_cli' } });
  const NOTHING = { login: 'dana-reyes', total_count: 0, items: [] };

  it('is left alone until its limit starts again', async () => {
    const gh = installGh();
    gh.answers('200 OK', [], NOTHING);
    await start();
    await connect();
    await bench.tick();
    expect(bench.health('linked:github')?.state).toBe('ok');
    const reset = Math.floor(Date.now() / 1000) + 40 * 60;
    gh.answers('403 Forbidden', ['X-Ratelimit-Remaining: 0', `X-Ratelimit-Reset: ${reset}`], { message: 'API rate limit exceeded for user ID 1.' });
    await later(1);
    const runs = gh.runs();
    await later(30);
    expect(gh.runs()).toBe(runs);
    gh.answers('200 OK', [], NOTHING);
    await later(10);
    expect(bench.health('linked:github')?.state).toBe('ok');
  });

  it('is no fault of GitHub, nor of another tool, while this computer has no network', async () => {
    const gh = installGh();
    gh.answers('200 OK', [], NOTHING);
    await start();
    await connect();
    await bench.connect('linear');
    await bench.tick();
    gh.noNetwork();
    bench.services.services.linear.instead = () => { throw new TypeError('fetch failed'); };
    for (let round = 0; round < 3; round++) await later(8);
    expect(bench.health('linked:github')).toMatchObject({ state: 'degraded', summary: 'GitHub could not be read. Its cards stay as they were.' });
    expect(alerts()).toEqual([]);
  });
});
