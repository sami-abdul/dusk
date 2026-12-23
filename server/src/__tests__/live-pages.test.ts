import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LivePages } from '../live-pages.js';
import type { DashboardSnapshot, TimelineUpdatedEvent } from '../types.js';

/**
 * A page's connection. A slow one keeps what it is given until the test lets it take more. Like
 * Node's, it takes everything written in one go as one piece.
 */
class Connection extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  private held: { bytes: Buffer[]; done: (() => void)[] }[] = [];
  private open: { bytes: Buffer[]; done: (() => void)[] } | null = null;
  private taken: Buffer[] = [];

  constructor(public slow = false) {
    super();
  }

  writeHead() {
    return this;
  }

  write(bytes: Buffer, done: () => void) {
    if (!this.open) {
      this.held.push(this.open = { bytes: [], done: [] });
      queueMicrotask(() => {
        this.open = null;
        if (!this.slow) this.take();
      });
    }
    this.open.bytes.push(Buffer.from(bytes));
    this.open.done.push(done);
    return !this.slow;
  }

  end() {
    this.writableEnded = true;
    this.emit('close');
  }

  destroy() {
    this.destroyed = true;
    this.held = [];
    this.emit('close');
  }

  /** The connection takes everything it holds. */
  take() {
    this.open = null;
    for (const { bytes, done } of this.held.splice(0)) {
      this.taken.push(...bytes);
      for (const each of done) each();
    }
  }

  get waitingBytes() {
    return this.held.flatMap(({ bytes }) => bytes).reduce((sum, bytes) => sum + bytes.length, 0);
  }

  /** The messages that arrived whole since the last call. */
  wholeMessages() {
    const taken = Buffer.concat(this.taken.splice(0));
    const end = taken.lastIndexOf('\n\n') + 1;
    this.taken = [taken.subarray(end ? end + 1 : 0)];
    return this.parse(taken.subarray(0, end));
  }

  /** What the page read since the last call. */
  messages() {
    return this.parse(Buffer.concat(this.taken.splice(0)));
  }

  private parse(bytes: Buffer): { event: string; data: Record<string, unknown> }[] {
    return bytes.toString('utf8').split('\n\n').filter(Boolean).map((block) => {
      const [event, data] = block.split('\n');
      return { event: event.replace('event: ', ''), data: JSON.parse(data.replace('data: ', '')) };
    });
  }
}

const timeline = (threadIds: string[], dbChanged = false): TimelineUpdatedEvent =>
  ({ threadIds, dbChanged, updatedAt: new Date().toISOString() });

describe('open pages', () => {
  let builds: number;
  let text: string;
  let broken: boolean;
  let pages: LivePages;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    builds = 0;
    text = 'x';
    broken = false;
    pages = new LivePages(() => {
      if (broken) throw new Error('no state today');
      return { snapshotSeq: ++builds, text } as unknown as DashboardSnapshot;
    });
  });

  afterEach(() => {
    pages.close();
    vi.useRealTimers();
  });

  function open(slow = false, mayStay?: () => boolean) {
    const connection = new Connection(slow);
    pages.open(new EventEmitter() as IncomingMessage, connection as unknown as ServerResponse, mayStay);
    return connection;
  }

  it('builds nothing while no page is open', async () => {
    for (let i = 0; i < 100; i++) pages.changed();
    pages.send('timeline_updated', timeline(['a']));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(builds).toBe(0);
  });

  it('builds nothing once the last page left', async () => {
    const page = open();
    pages.changed();
    page.destroy();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(builds).toBe(1);
    expect(pages.size).toBe(0);
  });

  it('gives every page the state when it opens, and builds one state for all of them after a burst of changes', async () => {
    const all = [open(), open(), open()];
    await vi.advanceTimersByTimeAsync(0);
    for (const page of all) expect(page.messages()).toMatchObject([{ event: 'snapshot' }]);
    expect(builds).toBe(3);
    for (let i = 0; i < 50; i++) pages.changed();
    await vi.advanceTimersByTimeAsync(100);
    expect(builds).toBe(4);
    for (const page of all) expect(page.messages()).toMatchObject([{ event: 'snapshot', data: { snapshotSeq: 4 } }]);
  });

  it('sends one state a second at most while changes keep coming, and the last one too', async () => {
    const page = open();
    await vi.advanceTimersByTimeAsync(2_000);
    page.messages();
    for (let i = 0; i < 200; i++) {
      text = `change ${i}`;
      pages.changed();
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(2_000);
    const seen = page.messages();
    expect(seen.length).toBeGreaterThan(8);
    expect(seen.length).toBeLessThanOrEqual(12);
    expect(seen.at(-1)).toMatchObject({ event: 'snapshot', data: { text: 'change 199' } });
  });

  it('holds back one message for a page that stopped reading, then gives it what it missed as one of each kind', async () => {
    const page = open(true);
    const first = page.waitingBytes;
    text = 'y'.repeat(5_000);
    for (let i = 0; i < 40; i++) {
      pages.changed();
      pages.send('timeline_updated', timeline([`thread-${i % 4}`]));
      pages.send('catalog', { providers: [i] });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(page.waitingBytes).toBe(first);
    expect(builds).toBeLessThanOrEqual(41);
    text = 'now';
    page.slow = false;
    page.take();
    await vi.advanceTimersByTimeAsync(10);
    const [stale, ...missed] = page.messages();
    expect(stale).toMatchObject({ event: 'snapshot', data: { snapshotSeq: 1 } });
    expect(missed).toHaveLength(3);
    expect(missed.at(-1)).toMatchObject({ event: 'snapshot', data: { text: 'now' } });
    expect(missed.slice(0, 2)).toEqual(expect.arrayContaining([
      { event: 'timeline_updated', data: expect.objectContaining({ threadIds: ['thread-0', 'thread-1', 'thread-2', 'thread-3'] }) },
      { event: 'catalog', data: { providers: [39] } },
    ]));
  });

  it('gives a slow page its events beside the states, however often the state changes', async () => {
    text = 'z'.repeat(300_000);
    const page = open(true);
    const seen: string[] = [];
    for (let i = 0; i < 100; i++) {
      pages.changed();
      pages.send('timeline_updated', timeline([`thread-${i}`]));
      await vi.advanceTimersByTimeAsync(250);
      page.take();
      if (i % 12 === 0) seen.push(...page.wholeMessages().map(({ event }) => event));
    }
    expect(seen.filter((event) => event === 'timeline_updated').length).toBeGreaterThan(5);
    expect(seen.filter((event) => event === 'snapshot').length).toBeGreaterThan(5);
  });

  it('keeps "any thread may have changed" when events for a slow page are joined', async () => {
    const page = open(true);
    pages.send('timeline_updated', timeline(['a']));
    pages.send('timeline_updated', timeline([], true));
    pages.send('timeline_updated', timeline(['b']));
    page.slow = false;
    page.take();
    await vi.advanceTimersByTimeAsync(10);
    expect(page.messages().at(-1)).toMatchObject({ event: 'timeline_updated', data: { threadIds: [], dbChanged: true } });
  });

  it('lets go of a page that took nothing for a minute', async () => {
    const page = open(true);
    const counts: number[] = [];
    pages.onCount = () => counts.push(pages.size);
    await vi.advanceTimersByTimeAsync(80_000);
    expect(page.destroyed).toBe(true);
    expect(pages.size).toBe(0);
    expect(counts).toEqual([0]);
  });

  it('ends the page of somebody who is not let in any more, at once when told and at the next heartbeat otherwise', async () => {
    let letIn = true;
    const [theirs, slow, mine] = [open(false, () => letIn), open(true, () => letIn), open()];
    await vi.advanceTimersByTimeAsync(20_000);
    pages.letGo();
    expect(pages.size).toBe(3);
    letIn = false;
    pages.letGo();
    expect([theirs.writableEnded, slow.destroyed, mine.writableEnded]).toEqual([true, true, false]);
    letIn = true;
    const again = open(false, () => letIn);
    letIn = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(again.writableEnded).toBe(true);
    expect(pages.size).toBe(1);
  });

  it('keeps a page on a slow connection that takes a part now and then', async () => {
    text = 'z'.repeat(400_000);
    const page = open(true);
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(40_000);
      page.take();
    }
    expect(page.destroyed).toBe(false);
    expect(pages.size).toBe(1);
    expect(page.waitingBytes).toBeLessThanOrEqual(64 * 1024);
    await vi.advanceTimersByTimeAsync(80_000);
    expect(page.destroyed).toBe(true);
  });

  it('builds one state for all the pages that fell behind', async () => {
    const all = [open(true), open(true), open(true)];
    pages.changed();
    await vi.advanceTimersByTimeAsync(2_000);
    text = 'now';
    for (const page of all) {
      page.slow = false;
      page.take();
    }
    await vi.advanceTimersByTimeAsync(10);
    for (const page of all) expect(page.messages().at(-1)).toMatchObject({ event: 'snapshot', data: { text: 'now' } });
    expect(builds).toBe(4);
  });

  it('gives a page that opens, and one that catches up, the state after the last change', async () => {
    const page = open();
    await vi.advanceTimersByTimeAsync(0);
    text = 'changed, not said yet';
    expect((await opened()).data.text).toBe('changed, not said yet');
    page.slow = true;
    pages.changed();
    await vi.advanceTimersByTimeAsync(1_100);
    pages.changed();
    text = 'the last change';
    page.slow = false;
    page.take();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(page.messages().at(-1)).toMatchObject({ data: { text: 'the last change' } });

    async function opened() {
      const other = open();
      await vi.advanceTimersByTimeAsync(0);
      return other.messages()[0];
    }
  });

  it('stays up when the state cannot be built, and sends it once it can', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const counts: number[] = [];
    pages.onCount = () => counts.push(pages.size);
    const behind = open(true);
    pages.changed();
    await vi.advanceTimersByTimeAsync(100);
    broken = true;
    const late = open();
    expect(counts).toEqual([1, 2]);
    expect(() => behind.take()).not.toThrow();
    pages.changed();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(late.messages()).toEqual([]);
    expect(said).toHaveBeenCalled();
    broken = false;
    behind.slow = false;
    await vi.advanceTimersByTimeAsync(16_000);
    for (const page of [behind, late]) expect(page.messages().at(-1)).toMatchObject({ event: 'snapshot' });
    said.mockRestore();
  });

  it('sends long text whole, whatever letters it holds', async () => {
    text = '\u{1F4EE}\u00e9'.repeat(60_000);
    const page = open();
    await vi.advanceTimersByTimeAsync(10);
    expect(page.messages()[0].data.text).toBe(text);
  });

  it('closes without waiting for a page that stopped reading, and does nothing more', async () => {
    const [stuck, idle] = [open(true), open()];
    idle.take();
    const said = vi.fn();
    pages.onCount = said;
    pages.changed();
    pages.close();
    expect(stuck.destroyed).toBe(true);
    expect(idle.writableEnded).toBe(true);
    expect(pages.size).toBe(0);
    pages.changed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(builds).toBe(2);
    expect(said).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
