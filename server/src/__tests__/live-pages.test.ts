import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { stateName, withChanges, type StateChanges } from '@dusk/shared/state-changes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LivePages, type PageKnows } from '../live-pages.js';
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

  end(last?: Buffer) {
    if (last) this.taken.push(last);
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

  function open(slow = false, knows: PageKnows = {}, mayStay?: () => boolean) {
    const connection = new Connection(slow);
    pages.open(new EventEmitter() as IncomingMessage, connection as unknown as ServerResponse, knows, mayStay);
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
    const [theirs, slow, mine] = [open(false, {}, () => letIn), open(true, {}, () => letIn), open()];
    await vi.advanceTimersByTimeAsync(20_000);
    pages.letGo();
    expect(pages.size).toBe(3);
    letIn = false;
    pages.letGo();
    expect([theirs.writableEnded, slow.destroyed, mine.writableEnded]).toEqual([true, true, false]);
    letIn = true;
    const again = open(false, {}, () => letIn);
    letIn = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(again.writableEnded).toBe(true);
    expect(pages.size).toBe(1);
  });

  it('tells every page as its last word that an update takes over, and speaks of none otherwise', async () => {
    const [page, slow] = [open(), open(true)];
    await vi.advanceTimersByTimeAsync(0);
    pages.close({ updating: true });
    expect(page.messages().at(-1)).toEqual({ event: 'updating', data: {} });
    expect([page.writableEnded, slow.destroyed]).toEqual([true, true]);
    const later = open();
    await vi.advanceTimersByTimeAsync(0);
    pages.close();
    expect(later.messages().map(({ event }) => event)).toEqual(['snapshot']);
    expect(later.writableEnded).toBe(true);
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

  describe('that take changes', () => {
    interface Shown { serverBootId: string; snapshotSeq: number; cards: { id: string; title: string }[]; text: string }
    let titles: string[];

    beforeEach(() => {
      titles = ['a', 'b', 'c'];
      pages = new LivePages(() => ({
        serverBootId: 'boot', snapshotSeq: ++builds, cards: titles.map((title) => ({ id: title[0], title })), text,
      }) as unknown as DashboardSnapshot);
    });

    /** What a page shows after it read `messages`, from the state it had. */
    function show(messages: { event: string; data: unknown }[], had: Shown | null = null): Shown {
      let shown = had;
      for (const { event, data } of messages) {
        if (event === 'snapshot') shown = data as Shown;
        if (event !== 'changes') continue;
        expect((data as StateChanges).from).toBe(stateName(shown!));
        shown = withChanges(shown!, data as StateChanges);
      }
      return shown!;
    }

    it('get the state once, and then only the card that changed', async () => {
      text = 'long '.repeat(1_000);
      const page = open(false, { changes: true });
      await vi.advanceTimersByTimeAsync(0);
      const first = page.messages();
      expect(first).toMatchObject([{ event: 'snapshot' }]);
      titles = ['a', 'b, changed', 'c'];
      pages.changed();
      await vi.advanceTimersByTimeAsync(100);
      const second = page.messages();
      expect(second).toEqual([{
        event: 'changes',
        data: {
          from: 'boot:1', to: 'boot:2', fields: { snapshotSeq: 2 }, lists: { cards: { put: [[1, { id: 'b', title: 'b, changed' }]] } },
        },
      }]);
      expect(show([...first, ...second])).toMatchObject({ snapshotSeq: 2, cards: [{ title: 'a' }, { title: 'b, changed' }, { title: 'c' }], text });
    });

    it('get the whole state when they come from before an update', async () => {
      const [old, page] = [open(), open(false, { changes: true })];
      await vi.advanceTimersByTimeAsync(0);
      titles = ['a'];
      pages.changed();
      await vi.advanceTimersByTimeAsync(100);
      expect(old.messages().map(({ event }) => event)).toEqual(['snapshot', 'snapshot']);
      expect(page.messages().map(({ event }) => event)).toEqual(['snapshot', 'changes']);
    });

    it('get what changed while they were away', async () => {
      const page = open(false, { changes: true });
      await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
      const had = show(page.messages());
      page.destroy();
      titles = ['x', 'a', 'c'];
      pages.changed();
      await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
      pages.changed();
      const back = open(false, { changes: true, since: stateName(had) });
      await vi.advanceTimersByTimeAsync(0);
      const missed = back.messages();
      expect(missed).toMatchObject([{ event: 'changes', data: { from: 'boot:1' } }]);
      expect(show(missed, had).cards.map(({ title }) => title)).toEqual(['x', 'a', 'c']);
    });

    it('get what changed since the state they have when the last one never arrived', async () => {
      const page = open(false, { changes: true });
      await vi.advanceTimersByTimeAsync(0);
      const had = show(page.messages());
      page.slow = true;
      titles = ['a', 'b'];
      pages.changed();
      await vi.advanceTimersByTimeAsync(1_100);
      page.destroy();
      titles = ['a', 'b', 'd'];
      const back = open(false, { changes: true, since: stateName(had) });
      await vi.advanceTimersByTimeAsync(0);
      expect(show(back.messages(), had).cards.map(({ title }) => title)).toEqual(['a', 'b', 'd']);
    });

    it('get what they missed when their connection took hundreds of states they never read', async () => {
      text = 'long '.repeat(1_000);
      const page = open(false, { changes: true });
      await vi.advanceTimersByTimeAsync(0);
      const had = show(page.messages());
      for (let i = 0; i < 300; i++) {
        titles = ['a', `b, change ${i}`, 'c'];
        pages.changed();
        await vi.advanceTimersByTimeAsync(1_000);
      }
      expect(page.messages().length).toBeGreaterThan(290);
      page.destroy();
      const back = open(false, { changes: true, since: stateName(had) });
      await vi.advanceTimersByTimeAsync(0);
      const missed = back.messages();
      expect(missed).toMatchObject([{ event: 'changes', data: { from: 'boot:1', lists: { cards: { put: [[1, { id: 'b', title: 'b, change 299' }]] } } } }]);
      expect(JSON.stringify(missed).length).toBeLessThan(300);
      expect(show(missed, had)).toMatchObject({ cards: titles.map((title) => ({ title })), text });
    });

    it('are led on rightly when an answer brought a newer state before the connection took more', async () => {
      const slow = open(true, { changes: true });
      const fast = open(false, { changes: true });
      await vi.advanceTimersByTimeAsync(0);
      titles = ['a', 'b, changed', 'c'];
      pages.changed();
      await vi.advanceTimersByTimeAsync(1_100);
      const had = show(fast.messages());
      const pressed = { serverBootId: 'boot', snapshotSeq: ++builds, cards: [{ id: 'a', title: 'a, answered' }], text };
      expect(pages.answer({ snapshot: pressed }, stateName(had))).toMatchObject({ snapshot: { from: stateName(had) } });
      titles = ['a, answered', 'c'];
      slow.slow = false;
      slow.take();
      await vi.advanceTimersByTimeAsync(0);
      let shown = show(slow.messages());
      expect(shown.cards.map(({ title }) => title)).toEqual(titles);
      titles = ['a, answered'];
      pages.changed();
      await vi.advanceTimersByTimeAsync(1_100);
      shown = show(slow.messages(), shown);
      for (const now of [shown, show(fast.messages(), had)]) expect(now.cards.map(({ title }) => title)).toEqual(titles);
    });

    it.each([['nothing', undefined], ['a state of an earlier start', 'other:1'], ['a state from long ago', 'boot:1']])(
      'get the whole state when they name %s', async (_what, since) => {
        const page = open(false, { changes: true });
        await vi.advanceTimersByTimeAsync(0);
        page.destroy();
        await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
        pages.changed();
        const back = open(false, { changes: true, since });
        await vi.advanceTimersByTimeAsync(0);
        expect(back.messages()).toMatchObject([{ event: 'snapshot' }]);
      }
    );

    it('miss nothing on a slow connection, whatever changes meanwhile', async () => {
      const page = open(true, { changes: true });
      let shown: Shown | null = null;
      for (let i = 0; i < 60; i++) {
        titles = [...'abcdefgh'].filter((_, at) => (i + at) % 3 > 0).map((id) => (i % 4 ? id : `${id}${i}`));
        text = `${i}`.repeat(i % 9 === 0 ? 100_000 : 1);
        pages.changed();
        await vi.advanceTimersByTimeAsync(700);
        page.take();
        shown = show(page.wholeMessages(), shown);
      }
      page.slow = false;
      page.take();
      await vi.advanceTimersByTimeAsync(5_000);
      shown = show(page.wholeMessages(), shown);
      expect(shown.cards.map(({ title }) => title)).toEqual(titles);
      expect(shown.text).toBe(text);
    });

    it('get only what changed in an answer too, and the whole state when they have none', async () => {
      const page = open(false, { changes: true });
      await vi.advanceTimersByTimeAsync(0);
      const had = show(page.messages());
      const after = { serverBootId: 'boot', snapshotSeq: 9, cards: [{ id: 'a', title: 'a' }], text };
      expect(pages.answer({ ok: true, snapshot: after }, stateName(had))).toEqual({
        ok: true,
        snapshot: { from: 'boot:1', to: 'boot:9', fields: { snapshotSeq: 9 }, lists: { cards: { put: [], gone: ['b', 'c'] } } },
      });
      expect(pages.answer(after, stateName(had))).toMatchObject({ from: 'boot:1', to: 'boot:9' });
      expect(pages.answer({ ok: true, snapshot: after }, 'none')).toEqual({ ok: true, snapshot: after });
      expect(pages.answer({ ok: true }, stateName(had))).toEqual({ ok: true });
      expect(pages.answer(null, stateName(had))).toBeNull();
    });

    it('may name the state of an answer when they connect', async () => {
      const state = { serverBootId: 'boot', snapshotSeq: 50, cards: [{ id: 'a', title: 'a' }], text } as unknown as DashboardSnapshot;
      builds = 50;
      const got = JSON.parse(JSON.stringify(pages.answer(state, 'none'))) as Shown;
      const page = open(false, { changes: true, since: 'boot:50' });
      await vi.advanceTimersByTimeAsync(0);
      const messages = page.messages();
      expect(messages).toMatchObject([{ event: 'changes', data: { from: 'boot:50', to: 'boot:51' } }]);
      expect(show(messages, got).cards.map(({ title }) => title)).toEqual(['a', 'b', 'c']);
    });

    it('leave no state behind in memory once they are gone for a while', async () => {
      const page = open(false, { changes: true });
      await vi.advanceTimersByTimeAsync(0);
      page.destroy();
      await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
      pages.changed();
      expect((pages as unknown as { states: { latest: unknown } }).states.latest).toBeNull();
    });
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
