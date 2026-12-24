import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const fixture = (name: string) => path.join(import.meta.dirname, 'fixtures', name);
const all = fs.mkdtempSync(path.join(os.tmpdir(), 'scripts-'));
afterAll(() => fs.rmSync(all, { recursive: true, force: true, maxRetries: 5 }));

/** Starts a script that opens a browser, in a temp folder and a process group of its own. */
function start(name: string, words: string[] = [], env = {}) {
  const temp = path.join(all, name);
  fs.mkdirSync(temp);
  const script = spawn(process.execPath, [fixture('browser-script.mjs'), ...words], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TMPDIR: temp, CHROME_BIN: fixture('chrome-standin.mjs'), ...env },
  });
  let printed = '';
  const ended = new Promise<{ code: number | null; printed: string }>((resolve) => {
    script.once('close', (code) => resolve({ code, printed }));
  });
  const ready = new Promise<void>((resolve) => {
    for (const stream of [script.stdout, script.stderr]) {
      stream.on('data', (chunk) => {
        printed += chunk;
        if (printed.includes('open')) resolve();
      });
    }
    void ended.then(() => resolve());
  });
  return { temp, script, ready, ended };
}

/** The processes with a folder in their command line. */
function processesOf(folder: string) {
  const rows = execFileSync('ps', ['-ww', '-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n');
  return rows.filter((row) => row.includes(`${folder}/`)).map((row) => row.trim());
}

/** Every process that a process started, and that those started. */
function below(pid: number) {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n');
  const pairs = rows.map((row) => row.trim().split(/\s+/).map(Number));
  const of = (parent: number): number[] => pairs.filter((pair) => pair[1] === parent).flatMap(([child]) => [child, ...of(child)]);
  return of(pid);
}

/** The folders go first, then the process that deleted them ends, and no folder comes back. */
async function nothingIsLeft(temp: string) {
  await vi.waitFor(() => expect(fs.readdirSync(temp)).toEqual([]), { timeout: 4000, interval: 20 });
  await vi.waitFor(() => expect(processesOf(temp)).toEqual([]), { timeout: 4000, interval: 20 });
  expect(fs.readdirSync(temp)).toEqual([]);
}

const ends: Record<string, (script: ChildProcess) => unknown> = {
  'Ctrl+C': (script) => process.kill(-script.pid!, 'SIGINT'),
  'a request to end': (script) => script.kill('SIGTERM'),
  'a kill': (script) => script.kill('SIGKILL'),
  // This is how a coding agent ends a command that it started.
  'a kill of its process group and all processes below it': (script) => {
    for (const pid of below(script.pid!)) process.kill(pid, 'SIGKILL');
    process.kill(-script.pid!, 'SIGKILL');
  },
};

describe('a script that opened a browser', () => {
  let scripts: Record<string, ReturnType<typeof start>>;

  // All at once, since each is several processes in a row.
  beforeAll(async () => {
    scripts = Object.fromEntries(Object.keys(ends).map((name) => [name, start(name)]));
    scripts.other = start('other', ['folder']);
    scripts.server = start('server', ['folder', 'server']);
    scripts.breaks = start('breaks', ['break']);
    scripts.closes = start('closes', ['folder', 'server', 'close']);
    scripts.noBrowser = start('noBrowser', [], { CHROME_BREAKS: '1' });
    await Promise.all(Object.values(scripts).map((one) => one.ready));
  }, 30_000); // openBrowser() alone gives a browser 15 seconds to start.

  afterAll(() => {
    for (const { script } of Object.values(scripts)) script.kill('SIGKILL');
    for (const row of processesOf(all)) {
      try {
        process.kill(Number.parseInt(row, 10), 'SIGKILL');
      } catch {
        // Its cleaner was quicker.
      }
    }
  });

  it.each(Object.entries(ends))('leaves nothing after %s', async (name, end) => {
    end(scripts[name].script);
    await nothingIsLeft(scripts[name].temp);
  });

  it('leaves nothing after an error', async () => {
    expect((await scripts.breaks.ended).printed).toContain('broken on purpose');
    await nothingIsLeft(scripts.breaks.temp);
  });

  it('keeps its own browser and folders when other scripts end, until it is killed too', async () => {
    const { temp, script } = scripts.other;
    const running = processesOf(temp).map((row) => /cleaner|chrome-standin|tail/.exec(row)?.[0]);
    expect(running.sort()).toEqual(['chrome-standin', 'cleaner', 'cleaner', 'tail']);
    expect(fs.readdirSync(temp).map((name) => name.slice(0, -6)).sort()).toEqual(['ci-e2e-', 'ci-e2e-chrome-', 'com.google.Chrome.']);
    script.kill('SIGKILL');
    await nothingIsLeft(temp);
  });

  it('leaves nothing when its server is busy at that moment and still writes to the folder', async () => {
    scripts.server.script.kill('SIGKILL');
    await nothingIsLeft(scripts.server.temp);
  });

  it('has nothing left when close() returns, and ends by itself', async () => {
    expect(await scripts.closes.ended).toEqual({ code: 0, printed: 'open\nleft: \n' });
  });

  it('says why the browser did not start, and leaves nothing', async () => {
    const { code, printed } = await scripts.noBrowser.ended;
    expect(code).toBe(1);
    expect(printed).toMatch(/Chrome exited prematurely: no display\s+It ended with 3/);
    await nothingIsLeft(scripts.noBrowser.temp);
  });
});

describe('a click of a script', () => {
  const [early, moved] = [{ x: 1, y: 1 }, { x: 1, y: 9 }];

  it.each([
    ['click', [null, null, true]],
    ['clickText', [null, null, true]],
    ['pointerClick', [null, null, early, moved, moved]],
    ['selectTab', [null, null, early, moved, moved]],
  ])('waits until its button is there, and the mouse until it stands still: %s', async (step, looks) => {
    const { CdpClient } = await import(new URL('../../../scripts/lib/synthetic-app.mjs', import.meta.url).href);
    const pressed: unknown[] = [];
    const send = async (_method: string, { type, y }: { type: string; y: number }) => {
      if (type !== 'mouseMoved') pressed.push([type, y]);
    };
    const page = Object.assign(Object.create(CdpClient.prototype), { evalJs: async () => looks.shift(), send });
    await page[step]('Save');
    expect(looks).toEqual([]);
    expect(pressed).toEqual(step.startsWith('click') ? [] : [['mousePressed', 9], ['mouseReleased', 9]]);
  });
});

describe('a key a script presses', async () => {
  const { CdpClient } = await import(new URL('../../../scripts/lib/synthetic-app.mjs', import.meta.url).href);

  it('is the one that writes the sign, not the one with the number of its letter code', async () => {
    const pressed: unknown[] = [];
    const page = Object.assign(Object.create(CdpClient.prototype), {
      send: async (_name: string, { type, code, windowsVirtualKeyCode, text }: Record<string, unknown>) => {
        if (type !== 'keyUp') pressed.push([code, windowsVirtualKeyCode, text]);
      },
    });
    for (const key of ['.', "'", '?', 'b', '7', 'Enter', 'ArrowUp']) await page.press(key);
    expect(pressed).toEqual([
      ['Period', 190, '.'], ['Quote', 222, "'"], ['Slash', 191, '?'], ['KeyB', 66, 'b'], ['Digit7', 55, '7'], ['Enter', 13, '\r'], ['ArrowUp', 38, undefined],
    ]);
  });
});
