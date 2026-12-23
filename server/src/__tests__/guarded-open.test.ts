import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuardedOpen, type Opened } from '../adapters/guarded-open.js';

/* macOS holds an open while its question is on the screen. Here it stays out until `allow` or `refuse`. */
const refusal = Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
let allow: () => void;
let refuse: () => void;
const open = vi.fn<() => Promise<void>>();
let check: (now?: boolean) => Promise<Opened>;

const held = () => new Promise<void>((resolve, reject) => {
  allow = resolve;
  refuse = () => reject(refusal);
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** The answer of one check, which must come within `ms`. */
async function answer(ms = 0, now?: boolean): Promise<Opened | 'no answer yet'> {
  let given: Opened | 'no answer yet' = 'no answer yet';
  void check(now).then((opened) => { given = opened; });
  await pass(ms);
  return given;
}
/** The question comes up, and the user presses Don't Allow after a few seconds. */
async function dontAllow() {
  expect(await answer(1_500)).toBe('asking');
  await pass(3_000);
  refuse();
  await pass(0);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  open.mockReset().mockImplementation(held);
  check = createGuardedOpen(open);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('opening a file that macOS may hold', () => {
  it('says that macOS asks after a moment, and shares one open between all checks', async () => {
    const both = Promise.all([check(), check()]);
    await pass(1_500);
    expect(await both).toEqual(['asking', 'asking']);
    // A later check, also one the user pressed for, does not wait again and brings no second question.
    expect(await answer()).toBe('asking');
    expect(await answer(0, true)).toBe('asking');
    expect(open).toHaveBeenCalledTimes(1);
    allow();
    await pass(0);
    open.mockResolvedValue();
    expect(await answer()).toBe('open');
  });

  it('gives an answer that comes in time to every check that waits', async () => {
    const both = Promise.all([check(), check()]);
    await pass(400);
    allow();
    expect(await both).toEqual(['open', 'open']);
  });

  it('tries again on every check when macOS refuses without a question', async () => {
    open.mockRejectedValue(refusal);
    expect(await answer()).toEqual({ error: refusal });
    expect(await answer()).toEqual({ error: refusal });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("takes no refusal for a Don't Allow because this process was busy when it came", async () => {
    vi.useRealTimers();
    open.mockImplementation(async () => {
      await fs.promises.stat('.');
      throw refusal;
    });
    const first = check();
    // Nothing else of this process runs meanwhile, as in a long read of a database.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_600);
    expect(await first).toEqual({ error: refusal });
    expect(await check()).toEqual({ error: refusal });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("leaves the file alone for a while after Don't Allow, longer each time and an hour at most", async () => {
    for (const seconds of [30, 60, 120, 240, 480, 960, 1920, 3600, 3600]) {
      open.mockClear();
      await dontAllow();
      expect(await answer()).toEqual({ error: refusal });
      await pass(seconds * 1_000 - 1);
      expect(await answer()).toEqual({ error: refusal });
      expect(open, `${seconds} seconds`).toHaveBeenCalledTimes(1);
      await pass(1);
    }
  });

  it('opens it at once when the user asks for a check, and starts over once it could', async () => {
    await dontAllow();
    await pass(30_000);
    await dontAllow();
    open.mockClear();
    open.mockResolvedValue();
    expect(await answer(0, true)).toBe('open');
    expect(await answer()).toBe('open');
    open.mockImplementation(held);
    await dontAllow();
    await pass(30_000);
    expect(await answer(1_500)).toBe('asking');
  });
});
