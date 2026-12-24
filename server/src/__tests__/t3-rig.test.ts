import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';
import { afterEach, describe, expect, it, vi } from 'vitest';

/* What the rig with real T3 servers can get wrong without a T3. */

const rig = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/t3-rig');
const load = (file: string) => import(new URL(`../../../scripts/t3-rig/lib/${file}`, import.meta.url).href);
const { openAlert, subscription } = await load('alerts.mjs');
const { fetchT3 } = await load('fetch.mjs');
const { Rig } = await load('rig.mjs');

describe('an alert, as the browser of the rig gets it', () => {
  it('can be read as Dusk sends it', () => {
    const wanted = subscription();
    const said = { title: 'Paint the door', body: 'Say yes or no. ✓' };
    const { body } = webpush.generateRequestDetails(wanted.body, JSON.stringify(said), {
      vapidDetails: { subject: 'mailto:dana@example.test', ...webpush.generateVAPIDKeys() },
    });
    expect(openAlert(body, wanted)).toEqual(said);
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
    fs.mkdirSync(path.join(folder, '0.1.18-nightly.20261221.6587', 'client'), { recursive: true });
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
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(rig, 'machine/t3-history.mjs'),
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
