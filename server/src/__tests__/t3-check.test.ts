import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';
import { afterEach, describe, expect, it, vi } from 'vitest';

/* What scripts/t3-check and the rig can get wrong without a T3: what they call lost, an alert, a job. */

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts');
const load = (file: string) => import(new URL(`../../../scripts/${file}`, import.meta.url).href);
const { Scene } = await load('t3-check/lib/scene.mjs');
const { Watch } = await load('t3-check/lib/watch.mjs');
const { JOBS, lines, setupOf, setups, STATUS, verdict } = await load('t3-check/lib/jobs.mjs');
const { question } = await load('lib/github.mjs');
const { openAlert, subscription } = await load('t3-rig/lib/alerts.mjs');
const { fetchT3 } = await load('t3-rig/lib/fetch.mjs');
const { Rig } = await load('t3-rig/lib/rig.mjs');

/** A rig with one thread, "Paint the door" on Studio, that Dusk shows as `shown` says. */
async function oneThread(shows = 'card') {
  const shown = { cards: 1, workstreams: 1 };
  const alerts: object[] = [];
  const all = { cards: { id: 'c1', status: 'open', threadId: 't1' }, workstreams: { threadId: 'studio/t1' } };
  const rig = {
    machines: ['laptop', 'studio'],
    alerts: () => alerts,
    client: async () => ({ list: async () => undefined, subscribe: () => () => undefined }),
    dusk: async () => ({ cards: Array(shown.cards).fill(all.cards), workstreams: Array(shown.workstreams).fill(all.workstreams) }),
  };
  const scene = new Scene(rig);
  scene.threads.set('Paint the door', { machine: 'studio', id: 't1', shows, alerts: 1 });
  await scene.look();
  return { scene, shown, alerts };
}

describe('what counts as lost', () => {
  afterEach(() => vi.useRealTimers());
  /** Watches while `during` changes what Dusk shows, a second for each step. */
  async function watching(during: ((given: Awaited<ReturnType<typeof oneThread>>) => void)[]) {
    vi.useFakeTimers();
    const given = await oneThread();
    const watch = await new Watch(given.scene).start();
    for (const step of [() => undefined, ...during, () => undefined]) {
      step(given);
      await vi.advanceTimersByTimeAsync(1000);
    }
    const end = watch.end();
    await vi.advanceTimersByTimeAsync(1000);
    await end;
    return () => watch.nothingWentAway();
  }

  it('a card or a thread that goes away for a moment', async () => {
    const back = ({ shown }: { shown: object }) => Object.assign(shown, { cards: 1, workstreams: 1 });
    expect(await watching([({ shown }) => (shown.cards = 0), back])).toThrow(/for 1\.\d s: the card of "Paint the door" on Studio is not there/);
    expect(await watching([({ shown }) => (shown.workstreams = 2), back])).toThrow('the thread "Paint the door" on Studio is there 2 times');
  });

  it('also when it never comes back', async () => {
    expect(await watching([({ shown }) => (shown.cards = 0)])).toThrow('the card of');
  });

  it('but not one that a person changed, nor the time until it is there after a start of Dusk', async () => {
    expect(await watching([({ scene, shown }) => { scene.threads.get('Paint the door').shows = null; shown.cards = 0; }])).not.toThrow();
    expect(await watching([
      ({ scene, shown }) => { scene.running = false; shown.cards = 0; },
      ({ scene }) => { scene.starts++; scene.running = true; },
      ({ shown }) => (shown.cards = 1),
    ])).not.toThrow();
  });

  it('nor one that a person changed while a look was on its way', async () => {
    vi.useFakeTimers();
    const given = await oneThread();
    const { dusk } = given.scene.rig;
    const watch = await new Watch(given.scene).start();
    await vi.advanceTimersByTimeAsync(1000);
    // Dusk answers with the card, and before the answer is here the card is snoozed and gone.
    given.scene.rig.dusk = async () => {
      const old = await dusk();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return old;
    };
    await vi.advanceTimersByTimeAsync(550);
    given.scene.threads.get('Paint the door').shows = 'thread';
    given.shown.cards = 0;
    given.scene.rig.dusk = dusk;
    await vi.advanceTimersByTimeAsync(1000);
    const end = watch.end();
    await vi.advanceTimersByTimeAsync(1000);
    await end;
    expect(() => watch.nothingWentAway()).not.toThrow();
  });

  it('keeps holding Dusk to a card it refused to snooze', async () => {
    const { scene } = await oneThread();
    const { dusk } = scene.rig;
    scene.rig.dusk = async (route: string) => {
      if (route === '/api/snapshot') return dusk();
      // Not while the request runs, as the card may go before the answer comes.
      expect(scene.threads.get('Paint the door').shows).toBeNull();
      throw Object.assign(new Error('Card not found'), { status: 404 });
    };
    await expect(scene.put('Paint the door', 'snoozed')).rejects.toMatchObject({ status: 404 });
    expect(scene.threads.get('Paint the door').shows).toBe('card');
  });
});

describe('what Dusk has to show', () => {
  it('names each thread once, so that none is forgotten', async () => {
    const { scene } = await oneThread();
    await expect(scene.ask('laptop', 'Paint the door')).rejects.toThrow('gave the name "Paint the door" to two threads');
  });

  it('leaves out a thread that was wrong once, but not those of a machine that was not asked about', async () => {
    const { scene, shown } = await oneThread();
    shown.cards = 0;
    scene.threads.set('Fix the gate', { machine: 'laptop', id: 't2', shows: 'thread', alerts: 0 });
    await expect(scene.everything(['studio'], 0)).rejects.toThrow('the card of "Paint the door" on Studio is not there');
    expect([...scene.threads.values()].map((one) => one.shows)).toEqual([null, 'thread']);
    // With nothing left to look at, nothing is right either.
    await expect(scene.everything(['studio'], 0)).rejects.toThrow('No thread is left');
  });

  it('follows T3 for a question that was open when T3 stopped', async () => {
    const { scene } = await oneThread();
    const requests = [{ status: 'pending' }];
    Object.assign(scene.rig, { stopT3: async () => undefined, startT3: async () => undefined, client: async () => ({ thread: async () => ({ runtimeRequests: requests }) }) });
    const one = scene.threads.get('Paint the door');
    one.request = true;
    await scene.stop('studio');
    expect(one.shows).toBeNull();
    await scene.start('studio');
    expect(one.shows).toBe('card');
    requests[0].status = 'cancelled';
    await scene.start('studio');
    expect(one.shows).toBe('thread');
  });
});

describe('the alerts of a thread', () => {
  const alert = (more: object) => ({ at: '2026-12-24T01:02:03.000Z', title: 'Needs you', body: '', cardId: 'c1', ...more });

  it('are the ones of its card, or without a known card the ones that name it', async () => {
    const { scene, alerts } = await oneThread();
    expect(scene.alertFaults()).toEqual(['"Paint the door" on Studio alerted 0 times and not 1']);
    alerts.push(alert({}));
    expect(scene.alertFaults()).toEqual([]);
    alerts.push(alert({ cardId: 'an older id', body: 'Paint the door' }));
    expect(scene.alertFaults()).toEqual(['"Paint the door" on Studio alerted 2 times and not 1: 01:02:03 "Needs you", 01:02:03 "Needs you"']);
  });

  it('do not take in one that belongs to no thread, which is told on its own', async () => {
    const { scene, alerts } = await oneThread();
    alerts.push(alert({}), alert({ cardId: 'c2', title: 'Something else' }));
    expect(scene.alertFaults(['Paint the door'])).toEqual([]);
    expect(scene.alertFaults()).toEqual(['01:02:03 an alert that belongs to no thread: "Something else"']);
  });

  it('may be one or none for an ask that is older than the alerts', async () => {
    const { scene, alerts } = await oneThread();
    scene.threads.get('Paint the door').alerts = null;
    expect(scene.alertFaults()).toEqual([]);
    alerts.push(alert({}), alert({}));
    expect(scene.alertFaults()).toHaveLength(1);
  });

  it('can be read as Dusk sends them', () => {
    const wanted = subscription();
    const said = { title: 'Paint the door', body: 'Say yes or no. ✓' };
    const { body } = webpush.generateRequestDetails(wanted.body, JSON.stringify(said), {
      vapidDetails: { subject: 'mailto:dana@example.test', ...webpush.generateVAPIDKeys() },
    });
    expect(openAlert(body, wanted)).toEqual(said);
  });
});

describe('a run at GitHub', () => {
  it('does every part in both setups', () => {
    const parts = fs.readdirSync(path.join(scripts, 't3-check/parts')).map((file) => path.basename(file, '.mjs')).sort();
    for (const setup of setups) {
      expect(JOBS.filter(({ name }: { name: string }) => setupOf(name) === setup).flatMap(({ args }: { args: string }) => args.split(' ')[0].split(',')).sort()).toEqual(parts);
    }
  });

  /** What each job left: one point, "It connects", which holds unless `states` says otherwise for that job. */
  const run = (states: Record<string, string> = {}) => new Map<string, { finished: boolean; points: object[] }>(JOBS.map(({ name }: { name: string }) => (
    [name, { finished: true, points: [{ title: 'It connects', state: states[name] ?? 'ok' }] }])));
  const [here, there] = setups.map((setup: string) => JOBS.map(({ name }: { name: string }) => name).filter((name: string) => setupOf(name) === setup));

  it('has one line for a point, with the answer of each setup, and one failure is enough', () => {
    expect([...lines(run())]).toEqual([['It connects', { [setups[0]]: 'ok', [setups[1]]: 'ok' }]]);
    expect(verdict(run())).toBe('All 1 points are ok');
    // Whichever of a setup's jobs saw it.
    for (const name of [there[0], there.at(-1)]) {
      expect([...lines(run({ [name]: 'failed' }))]).toEqual([['It connects', { [setups[0]]: 'ok', [setups[1]]: 'failed' }]]);
      expect(verdict(run({ [name]: 'failed' }))).toBe('1 of 1 points failed');
    }
    expect(verdict(run(Object.fromEntries([...here, ...there].map((name) => [name, 'skipped']))))).toBe('0 points are ok, 1 could not be tried');
    // One setup's answer does not stand for the other's.
    expect(verdict(run(Object.fromEntries(there.map((name: string) => [name, 'skipped']))))).toBe('0 points are ok, 1 could not be tried');
  });

  it('counts a job that left nothing, or broke off, as failed', () => {
    const results = run();
    results.set(here[0], { finished: false, points: [] });
    results.get(there[1])!.finished = false;
    expect([...lines(results).keys()]).toEqual([`"${here[0]}" ran to its end`, 'It connects', `"${there[1]}" ran to its end`]);
    expect(verdict(results)).toBe('2 of 3 points failed');
    // Nobody saw them fail when the whole run was stopped.
    expect(new Map(lines(results, true)).get(`"${here[0]}" ran to its end`)).toEqual({ [setups[0]]: 'not reached' });
    expect(verdict(results, true)).toBe(`Stopped before its end, with 1 points ok and none failed. No answer for 2 of ${JOBS.length} jobs`);
    expect(verdict(run(), true)).toBe('All 1 points are ok');
  });

  it('is asked how it goes at no cost while nothing changes', () => {
    const [asked, answers] = [[] as string[], [
      { status: 0, stdout: 'HTTP/2.0 200 OK\r\nEtag: W/"one"\r\nServer: github.com\r\n\r\n{"status":"queued"}' },
      { status: 1, stdout: 'HTTP/2.0 304 Not Modified\r\n\r\n', stderr: 'gh: HTTP 304' },
      { status: 1, stdout: '', stderr: 'gh: API rate limit exceeded (HTTP 403)' },
      { status: 0, stdout: 'HTTP/2.0 200 OK\r\nEtag: W/"two"\r\n\r\n{"status":"completed"}' },
    ]];
    const ask = question('runs/7', (args: string[]) => {
      asked.push(args.find((one) => one.startsWith('If-None-Match'))!);
      return answers.shift();
    });
    expect([ask(), ask()]).toEqual([{ status: 'queued' }, { status: 'queued' }]);
    expect(ask).toThrow('rate limit');
    expect(ask()).toEqual({ status: 'completed' });
    expect(asked).toEqual(['If-None-Match: ', ...Array(3).fill('If-None-Match: W/"one"')]);
  });

  it('is left alone until the time GitHub names, once the calls of the login are used up', () => {
    const until = (stderr: string, ...head: string[]) => {
      try {
        return question('runs/7', () => ({ status: 1, stdout: ['HTTP/2.0 403 Forbidden', ...head, '', '{}'].join('\r\n'), stderr }))();
      } catch (error) {
        return (error as { until?: number }).until;
      }
    };
    const [none, reset, used] = ['X-Ratelimit-Remaining: 0', 'X-Ratelimit-Reset: 9000', 'gh: API rate limit exceeded (HTTP 403)'];
    expect(until(used, none, reset)).toBe(9_000_000);
    expect(until(used, none, reset, 'Retry-After: 30')! - Date.now()).toBeCloseTo(30_000, -3);
    expect(until(used, 'X-Ratelimit-Remaining: 12', reset)! - Date.now()).toBeCloseTo(60_000, -3);
    expect(until('gh: Not Found (HTTP 404)', none, reset)).toBeUndefined();
  });

  it('refuses a commit that is no full name', () => {
    const plan = (COMMIT: string) => spawnSync(process.execPath, [path.join(scripts, 't3-check/plan.mjs')], { encoding: 'utf8', env: { COMMIT } });
    expect(plan('main; rm -rf .')).toMatchObject({ status: 2, stderr: expect.stringContaining('full 40 characters') });
    expect(plan('a'.repeat(40))).toMatchObject({ status: 0, stdout: expect.stringContaining(`${JOBS.length} jobs`) });
  });

  it.each([['success', 'was checked before'], ['failure', 'was checked before'], ['pending', `${JOBS.length} jobs`]])('is planned at night as an earlier answer of "%s" asks for', (state, said) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't3-check-'));
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify({ statuses: [{ context: 'other', state: 'success' }, { context: STATUS, state }] })}'\n`, { mode: 0o755 });
    const { stdout } = spawnSync(process.execPath, [path.join(scripts, 't3-check/plan.mjs')], { encoding: 'utf8', env: { COMMIT: 'a'.repeat(40), GITHUB_EVENT_NAME: 'schedule', PATH: `${bin}:/usr/bin:/bin` } });
    fs.rmSync(bin, { recursive: true });
    expect(stdout).toContain(said);
  });
});

describe('the check on a computer', () => {
  const check = (...args: string[]) => spawnSync(process.execPath, [path.join(scripts, 't3-check/check.mjs'), ...args, '--laptop', 'none', '--studio', 'none'], { encoding: 'utf8' });

  it('refuses what would make a point say more than was checked', () => {
    expect(check('stay', '--minutes', '4m')).toMatchObject({ status: 2, stderr: expect.stringContaining('--minutes takes a number') });
    expect(check('connect,update')).toMatchObject({ status: 2, stderr: expect.stringContaining('has to come first') });
  });

  it('does not pass as skipped when the setting has a mistake in it', () => {
    const env = { ...process.env, T3_RIG_PROGRAM: '/no/such/t3' };
    expect(spawnSync(process.execPath, [path.join(scripts, 't3-check/check.mjs')], { encoding: 'utf8', env }))
      .toMatchObject({ status: 2, stderr: 'T3_RIG_PROGRAM names no T3 program: /no/such/t3\n' });
  });
});

describe('Connect, as the rig presses it', () => {
  const [button, before] = ['/api/environments/connect', '/api/environments/pair-linked'];
  /** What a Dusk with these routes is asked. It shows the linked machine at the third look, and refuses a press before that. */
  async function presses(...routes: string[]) {
    let looks = 0;
    const pressed: string[] = [];
    await Rig.prototype.connectLinked.call({
      dusk: async (route: string) => {
        if (route.endsWith('/setup-map')) return { machines: ++looks < 3 ? [] : [{ environmentId: 'studio' }] };
        pressed.push(route);
        if (looks < 3 || !routes.includes(route)) throw Object.assign(new Error('Not found'), { status: 404 });
      },
    }, 'studio');
    return pressed;
  }

  it('waits until Dusk shows the machine, and takes the older way only where there is no button', async () => {
    expect(await presses(button, before)).toEqual([button]);
    expect(await presses(before)).toEqual([button, before]);
  });
});

describe('the download of T3', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-fetch-'));
  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('finds the newest nightly also behind a page that is full of builds for phones', async () => {
    // It is there already, so nothing is downloaded.
    fs.mkdirSync(path.join(folder, '0.1.18-nightly.20261221.6587'));
    fs.writeFileSync(path.join(folder, '0.1.18-nightly.20261221.6587', 't3'), '');
    const list = (tags: string[]) => new Response(tags.map((tag) => `<link href="https://github.com/pingdotgg/t3code/releases/tag/${tag}"/>`).join(''));
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url.slice(url.indexOf('.atom')));
      return url.endsWith('?after=mobile-ios-build%2F2') ? list(['v0.1.18-nightly.20261221.6587', 'v0.1.18-nightly.20261221.6574']) : list(['mobile-ios-build%2F1', 'mobile-ios-build%2F2']);
    });
    expect(await fetchT3('nightly', folder)).toBe('0.1.18-nightly.20261221.6587');
    expect(asked).toEqual(['.atom', '.atom?after=mobile-ios-build%2F2']);
  });
});

describe('the small history reader of the rig', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't3-history-'));
  const db = path.join(folder, 'state.sqlite');
  const made = new DatabaseSync(db);
  made.exec("CREATE TABLE threads (title TEXT); INSERT INTO threads VALUES ('One'), ('Two'), ('Three')");
  made.close();
  const read = (query: string, ...more: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(scripts, 't3-rig/machine/t3-history.mjs'),
      'sql', '--json', '--db', db, ...more, query], { encoding: 'utf8' });
    return { status, stdout: stdout.trim(), stderr: stderr.trim() };
  };

  it("answers as the kit's does: rows, no rows, an error", () => {
    expect(read('SELECT title FROM threads', '--max-rows', '2')).toEqual({ status: 0, stdout: '[{"title":"One"},{"title":"Two"}]', stderr: '' });
    expect(read("SELECT title FROM threads WHERE title = 'Four'")).toEqual({ status: 1, stdout: '[]', stderr: '' });
    expect(read('SELECT colour FROM threads')).toMatchObject({ status: 2, stdout: '', stderr: 't3-history: no such column: colour' });
    expect(read('DELETE FROM threads')).toMatchObject({ status: 2, stderr: expect.stringContaining('readonly') });
    fs.rmSync(folder, { recursive: true });
  });
});
