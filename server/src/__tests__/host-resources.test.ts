import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diskFree, processorReader } from '../adapters/host-resources.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const cpus = (count: number, user: number, idle: number) => Array.from({ length: count }, () => ({
  model: 'Example', speed: 1000, times: { user, idle, nice: 0, sys: 0, irq: 0 },
}));

describe('time spent working across all processors', () => {
  it.each([[0, 0], [1000, 32], [440, 14]])('counts %i ms of work per second', (work, busy) => {
    const read = vi.fn().mockReturnValueOnce(cpus(32, 2000, 1000)).mockReturnValue(cpus(32, 2000 + work, 2000 - work));
    const sample = processorReader(read);
    expect(sample()).toBeUndefined();
    vi.advanceTimersByTime(999);
    expect(sample()).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(sample()).toEqual({ busy, total: 32 });
    vi.advanceTimersByTime(5000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('counts only the interval since the last reading, even if the wall clock goes back', () => {
    let rows = cpus(2, 0, 0);
    const sample = processorReader(() => rows);
    sample();
    rows = cpus(2, 1000, 0);
    vi.advanceTimersByTime(1000);
    vi.setSystemTime(Date.now() - 5000);
    rows = [...cpus(1, 1000, 3000), ...cpus(1, 4000, 0)];
    vi.advanceTimersByTime(3000);
    expect(sample()).toEqual({ busy: 1, total: 2 });
  });

  it('starts again after a processor appears, counters go backwards or the system lists none', () => {
    let rows = cpus(1, 1000, 0);
    const sample = processorReader(() => rows);
    sample();
    for (const next of [cpus(2, 2000, 0), cpus(2, 1000, 2000), [], cpus(2, 1000, 2000)]) {
      rows = next;
      vi.advanceTimersByTime(1000);
      expect(sample()).toBeUndefined();
    }
    rows = cpus(2, 1000, 3000);
    vi.advanceTimersByTime(1000);
    expect(sample()).toEqual({ busy: 0, total: 2 });
  });
});

describe('the disk holding the inbox', () => {
  it('counts only blocks available to this user, even when more are free', async () => {
    const read = vi.fn(async () => ({ blocks: 100, bsize: 4096, bavail: 30, bfree: 40 }));
    expect(await diskFree('folder', read)).toBe(30 * 4096);
    expect(read).toHaveBeenCalledWith('folder');
    expect(await diskFree('folder', async () => ({ blocks: 0, bsize: 4096, bavail: 0 }))).toBeUndefined();
    expect(await diskFree('folder', async () => { throw new Error('offline'); })).toBeUndefined();
  });

  it('leaves the disk out after two seconds', async () => {
    const done = vi.fn();
    const read = vi.fn(() => new Promise<never>(() => {}));
    const result = diskFree('stalled', read).then(done);
    await vi.advanceTimersByTimeAsync(1999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(done).toHaveBeenCalledWith(undefined);
    expect(await diskFree('stalled', read)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
  });
});
