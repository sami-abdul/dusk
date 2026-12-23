import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LivePages } from '../live-pages.js';
import type { DashboardSnapshot, TimelineUpdatedEvent } from '../types.js';

/** A page's connection. A slow one keeps what it is given until the test lets it take more. */
class Connection extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  private held: { bytes: Buffer; done: () => void }[] = [];
  private taken: Buffer[] = [];

  constructor(public slow = false) {
    super();
  }

  writeHead() {
    return this;
  }

  write(bytes: Buffer, done: () => void) {
    this.held.push({ bytes: Buffer.from(bytes), done });
    if (!this.slow) queueMicrotask(() => this.take());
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

  /** The connection takes this many of the parts it holds, or all of them. */
  take(parts = this.held.length) {
    for (const { bytes, done } of this.held.splice(0, parts)) {
      this.taken.push(bytes);
      done();
    }
  }

  get waitingBytes() {
    return this.held.reduce((sum, { bytes }) => sum + bytes.length, 0);
  }

  /** What the page read since the last call. */
  messages(): { event: string; data: Record<string, unknown> }[] {
    const text = Buffer.concat(this.taken.splice(0)).toString('utf8');
    return text.split('\n\n').filter(Boolean).map((block) => {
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
  let pages: LivePages;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    builds = 0;
    text = 'x';
    pages = new LivePages(() => ({ snapshotSeq: ++builds, text }) as unknown as DashboardSnapshot);
  });

  afterEach(() => {
    pages.close();
    vi.useRealTimers();
  });

  function open(slow = false) {
    const connection = new Connection(slow);
    pages.open(new EventEmitter() as IncomingMessage, connection as unknown as ServerResponse);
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
    expect(missed[0]).toMatchObject({ event: 'snapshot', data: { text: 'now' } });
    expect(missed.slice(1)).toEqual(expect.arrayContaining([
      { event: 'timeline_updated', data: expect.objectContaining({ threadIds: ['thread-0', 'thread-1', 'thread-2', 'thread-3'] }) },
      { event: 'catalog', data: { providers: [39] } },
    ]));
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

  it('keeps a page on a slow connection that takes a part now and then', async () => {
    text = 'z'.repeat(400_000);
    const page = open(true);
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(40_000);
      page.take(1);
    }
    expect(page.destroyed).toBe(false);
    expect(pages.size).toBe(1);
  });

  it('sends long text whole, whatever letters it holds', async () => {
    text = '\u{1F4EE}\u00e9'.repeat(60_000);
    const page = open();
    await vi.advanceTimersByTimeAsync(10);
    expect(page.messages()[0].data.text).toBe(text);
  });

  it('closes without waiting for a page that stopped reading', () => {
    const [stuck, idle] = [open(true), open()];
    idle.take();
    pages.close();
    expect(stuck.destroyed).toBe(true);
    expect(idle.writableEnded).toBe(true);
    expect(pages.size).toBe(0);
  });
});
