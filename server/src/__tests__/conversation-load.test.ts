import { afterEach, expect, it, vi } from 'vitest';
import { Conversation, type ThreadReader } from '../t3-host/conversation.js';

afterEach(() => { vi.restoreAllMocks(); });

/** One running thread. A long stretch of tool output puts all 16 messages in the twentieth part. */
function thread() {
  const clock = { ms: 0 };
  vi.spyOn(performance, 'now').mockImplementation(() => clock.ms);
  const state = { active: true, connection: 1, news: 0, silent: false, readMs: 0, partMs: 0, count: 16 };
  const reads = { newest: 0, parts: 0 };
  const messages = () => Array.from({ length: state.count }, (_, i) => ({
    id: String(i), role: 'assistant' as const, text: `Line ${i}, revision ${state.news}`, updatedAt: new Date(i).toISOString(),
  }));
  const reader: ThreadReader = {
    news: () => state.connection ? { key: `${state.connection}/${state.news}`, active: state.active } : null,
    newest: async () => {
      reads.newest++;
      if (!state.connection) throw Error('offline');
      clock.ms += state.readMs;
      return { messages: state.silent ? [] : messages(), runtimeRequests: [],
        runs: [{ id: 'run', status: state.active ? 'running' : 'completed' }] };
    },
    part: async (cursor) => {
      reads.parts++;
      clock.ms += state.partMs;
      const n = Number(cursor) + 1;
      if (n < 20 && state.silent) return { cursor: String(n), entries: [] };
      return { cursor: null, entries: messages().map(({ id, text, updatedAt }, ordinal) => ({
        threadId: 'thread', ordinal, type: 'assistant_message', messageId: id, text, updatedAt, status: 'completed',
      })) };
    },
  };
  return { clock, state, reads, reader, conversation: new Conversation(reader) };
}

it.each([
  ['quiet', 10, 0],
  ['tools', 10, 20],
  ['writing', 120, 0],
  ['500 ms', 60, 0],
  ['link returns', 15, 0],
  ['run ends', 11, 0],
  ['two pages', 10, 0],
  ['taken back', 11, 1],
] as const)('five minutes of polls every 2.5 seconds, %s', async (kind, newest, parts) => {
  const { clock, state, reads, conversation } = thread();
  state.silent = kind === 'tools';
  state.readMs = kind === '500 ms' ? 500 : 0;
  for (let i = 0; i < 120; i++) {
    clock.ms = i * 2_500;
    if (kind === 'writing' || kind === '500 ms') state.news = i;
    if (kind === 'link returns') state.connection = i < 50 ? 1 : i < 54 ? 0 : 2;
    if (i === 50 && kind === 'run ends') { state.active = false; state.news++; }
    if (i === 50 && kind === 'taken back') { state.count--; state.news++; }
    if (!state.connection) {
      await expect(conversation.page(16)).rejects.toThrow('offline');
      continue;
    }
    const pages = [conversation.page(16)];
    if (kind === 'two pages') pages.push(conversation.page(16));
    clock.ms++; // Both requests arrive before the first read starts.
    for (const page of await Promise.all(pages)) {
      expect(page.messages).toHaveLength(state.count);
      expect(Boolean(page.activeRun)).toBe(state.active);
      const revision = kind === '500 ms' ? i - i % 2 : state.news;
      expect(page.messages[0].text).toBe(`Line 0, revision ${revision}`);
    }
  }
  expect(reads).toEqual({ newest, parts });
});

it('keeps changes during a slow read and shows the end before another poll is due', async () => {
  const { clock, state, reader, conversation, reads } = thread();
  state.readMs = 500;
  const first = reader.newest;
  reader.newest = async () => {
    const page = await first();
    state.news++;
    return page;
  };
  await conversation.page(16);
  clock.ms = 4_999;
  expect((await conversation.page(16)).messages[0].text).toContain('revision 0');
  expect(clock.ms).toBe(4_999);
  clock.ms++;
  expect((await conversation.page(16)).messages[0].text).toContain('revision 1');
  state.active = false;
  expect((await conversation.page(16)).activeRun).toBeNull();
  expect(reads.newest).toBe(3);
});

it('waits ten times the cost of a silent walk and remembers news while waiting', async () => {
  const { clock, state, reads, conversation } = thread();
  state.silent = true;
  state.partMs = 250;
  await conversation.page(16);
  state.news++;
  for (const ms of [10_000, 30_000, 40_000, 49_999]) {
    clock.ms = ms;
    await conversation.page(16);
    expect(reads.parts).toBe(20);
  }
  clock.ms++;
  expect((await conversation.page(16)).messages[0].text).toContain('revision 1');
  expect(reads.parts).toBe(40);
});

it('checks after a sent reply and always reads afresh for a whole message or a plan', async () => {
  const { clock, conversation, reads } = thread();
  await conversation.page(16);
  clock.ms = 1_000;
  await conversation.page(16, undefined, 'sent');
  clock.ms += 1_000;
  await conversation.message('2');
  clock.ms += 1_000;
  await conversation.forReading(16);
  expect(reads.newest).toBe(4);
});

it('does not repeat a failed walk on each poll, but still shows new words', async () => {
  const { clock, state, reader, conversation } = thread();
  state.silent = true;
  reader.part = vi.fn(async () => { clock.ms += 5_000; throw Error('lost cursor'); });
  await expect(conversation.page(16)).rejects.toThrow('lost cursor');
  clock.ms = 30_000;
  await expect(conversation.page(16)).rejects.toThrow('lost cursor');
  expect(reader.part).toHaveBeenCalledTimes(1);
  state.news++;
  state.silent = false;
  clock.ms += 2_500;
  expect((await conversation.page(16)).messages).toHaveLength(16);
});

it('checks for words after 30 seconds even when the last read took 20 seconds', async () => {
  const { clock, state, conversation, reads } = thread();
  state.readMs = 20_000;
  await conversation.page(16);
  state.news++;
  state.readMs = 0;
  clock.ms = 29_999;
  expect((await conversation.page(16)).messages[0].text).toContain('revision 0');
  clock.ms++;
  expect((await conversation.page(16)).messages[0].text).toContain('revision 1');
  expect(reads.newest).toBe(2);
});

it('checks once immediately for each new receipt even during the wait after a slow read', async () => {
  const { state, conversation, reads } = thread();
  state.readMs = 20_000;
  await conversation.page(16);
  state.readMs = 0;
  for (const receipt of ['first', 'second']) {
    await conversation.page(16, undefined, receipt);
    await conversation.page(16, undefined, receipt);
  }
  expect(reads.newest).toBe(3);
});

it.each(['connection', 'news', 'retry'] as const)('recovers a failed walk immediately on %s', async (reason) => {
  const { clock, state, reader, conversation } = thread();
  state.silent = true;
  const part = reader.part;
  reader.part = async () => { clock.ms += 15_000; throw Error('offline'); };
  await expect(conversation.page(16)).rejects.toThrow('offline');
  reader.part = part;
  clock.ms = 18_000;
  if (reason !== 'retry') state[reason]++;
  const page = await conversation.page(16, undefined, undefined, reason === 'retry');
  expect(page.messages).toHaveLength(16);
  expect(clock.ms).toBe(18_000);
});
