import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readableText } from '../long-texts.js';
import { Conversation, CONVERSATION_BOUNDS, type ThreadReader } from '../t3-host/conversation.js';
import type { ThreadPart } from '../t3-host/types.js';
import type { ThreadMessageItem } from '../types.js';

const usual = { ...CONVERSATION_BOUNDS };
beforeEach(() => { Object.assign(CONVERSATION_BOUNDS, { everyMs: 0, readBackMs: 1_000 }); });
afterEach(() => { Object.assign(CONVERSATION_BOUNDS, usual); });

const at = (minute: number) => new Date(Date.UTC(2026, 0, 5, 9, minute)).toISOString();
type Held = { id: string; text: string; role?: 'user' | 'assistant'; streaming?: boolean };
const texts = (messages: ThreadMessageItem[]) => messages.map((message) => message.text);
/** So many messages, each a minute after the one before. */
const talk = (count: number): Held[] => Array.from({ length: count }, (_, i) => ({ id: `m${i + 1}`, text: `Message ${i + 1}.` }));

/** T3 with one thread. Its newest part has the last `newest` messages, and each part before it two. */
function t3(held: Held[], newest: number) {
  const state = { newest, asked: [] as (string | null)[], part: null as ((cursor: string | null) => ThreadPart) | null };
  const minute = (message: Held) => at(held.indexOf(message));
  const entries = () => held.map((message, i) => ({
    threadId: 'launch', ordinal: i + 1, type: `${message.role ?? 'assistant'}_message`, status: 'completed', messageId: message.id,
    text: message.text, startedAt: minute(message), completedAt: minute(message), updatedAt: minute(message),
  }));
  const reader: ThreadReader = {
    newest: async () => ({
      messages: held.slice(-state.newest).map((message) => ({
        id: message.id, role: message.role ?? 'assistant', text: message.text, streaming: message.streaming ?? false,
        createdAt: minute(message), updatedAt: minute(message),
      })),
      runs: [], runtimeRequests: [],
    }),
    part: async (cursor) => {
      state.asked.push(cursor);
      if (state.part) return state.part(cursor);
      const to = cursor === null ? held.length : Number(cursor);
      const from = Math.max(0, to - (cursor === null ? state.newest : 2));
      return { entries: entries().slice(from, to), cursor: from ? String(from) : null };
    },
  };
  return { state, entries, conversation: new Conversation(reader) };
}

describe('A conversation that goes on while it is read', () => {
  it('gives a whole message in the words T3 has for it now', async () => {
    const held = talk(3);
    held[2].text = `Which one? ${'All of it. '.repeat(3_000)}The first?`;
    const { conversation } = t3(held, 3);
    expect((await conversation.page(16)).messages.at(-1)).toMatchObject({ id: 'm3', truncated: true });

    held[2].text = held[2].text.replace('The first?', 'The second?');
    expect((await conversation.message('m3'))!.text).toBe(held[2].text);
  });

  it('shows a message with the words its card has, also when that one holds hundreds of blanks in a row', async () => {
    const held = talk(3);
    held[2].text = `The table.${' '.repeat(400)}Which one?`;
    const { conversation } = t3(held, 3);
    expect((await conversation.page(16)).messages.at(-1)).toMatchObject({ text: readableText(held[2].text), truncated: true });
  });

  it('has the end of a message the agent was still writing at the last look', async () => {
    const held: Held[] = [...talk(2), { id: 'm3', text: 'It is', streaming: true }, { id: 'u4', text: 'Take your time.', role: 'user' }];
    const { state, conversation } = t3(held, 4);
    expect(texts((await conversation.page(16)).messages)).toEqual(['Message 1.', 'Message 2.', 'It is', 'Take your time.']);

    held[2] = { id: 'm3', text: 'It is done.' };
    held.push({ id: 'm5', text: 'Have a look.' });
    state.newest = 2;
    expect(texts((await conversation.page(16)).messages)).toEqual(['Message 1.', 'Message 2.', 'It is done.', 'Take your time.', 'Have a look.']);
  });
});

describe('Reading back in a conversation', () => {
  it.each<[string, (entries: ThreadPart['entries'], asked: number) => ThreadPart]>([
    ['names the same place again', () => ({ entries: [], cursor: 'place' })],
    ['brings nothing older', (entries, asked) => ({ entries: entries.slice(-2), cursor: `place ${asked}` })],
  ])('stops when a machine %s', async (_, part) => {
    const { state, entries, conversation } = t3(talk(6), 2);
    state.part = (cursor) => (cursor === null ? { entries: entries().slice(-2), cursor: 'place' } : part(entries(), state.asked.length));

    // What is known shows, and the page can ask for the rest again.
    const page = await conversation.page(16);
    expect({ more: page.more, shown: texts(page.messages) }).toEqual({ more: true, shown: ['Message 5.', 'Message 6.'] });
    expect(state.asked).toEqual([null, 'place']);
    await expect(conversation.page(16, page.messages[0])).rejects.toMatchObject({ status: 502, message: 'T3 did not give the earlier messages.' });
    await expect(conversation.message('m1')).rejects.toMatchObject({ status: 502 });
    expect(state.asked.length).toBeLessThanOrEqual(5);
  });

  it('goes on into the thread that a thread was forked from', async () => {
    const { state, entries, conversation } = t3(talk(8), 2);
    // T3 numbers the entries of each thread by themselves.
    const all = () => entries().map((entry, i) => (i < 4 ? { ...entry, threadId: 'plan', ordinal: 100 + i } : entry));
    state.part = (cursor) => {
      const from = cursor === null ? 6 : Number(cursor) - 2;
      return { entries: all().slice(from, from + 2), cursor: from ? String(from) : null };
    };
    expect(texts((await conversation.page(16)).messages)).toEqual(texts(talk(8) as ThreadMessageItem[]));
    expect(state.asked).toEqual([null, '6', '4', '2']);
  });

  it('ends where no person reads any more, and keeps no more than that', async () => {
    const held = talk(100);
    const { state, conversation } = t3(held, 4);
    const [first] = (await conversation.page(4)).messages;
    // Twenty messages are read, and forty are kept.
    Object.assign(CONVERSATION_BOUNDS, { mostRead: JSON.stringify([first]).length * 20 });
    /** How many messages before this one it gives, until there are no more, it refuses or `enough` says so. */
    const before = async (place: ThreadMessageItem, enough = () => false) => {
      for (let count = 0; ; count += 4) {
        const page = await conversation.page(4, place).catch((error: unknown) => ({ error, messages: [] }));
        if ('error' in page || !page.messages.length || enough()) return { count, ...page };
        [place] = page.messages;
      }
    };
    const { count, error } = await before(first) as { count: number; error?: unknown };
    expect(error).toMatchObject({ status: 413, message: expect.stringContaining('Open the thread in T3.') });
    expect(count).toBeGreaterThan(12);
    expect(count).toBeLessThan(24);
    // Another try does not read on.
    const asked = state.asked.length;
    expect((await before(first)).count).toBe(count);
    expect(state.asked).toHaveLength(asked);

    // What is said next shows as before, and in the end what was read long ago is forgotten.
    for (let i = 101; i <= 200; i++) {
      held.push({ id: `m${i}`, text: `Message ${i}.` });
      expect(texts((await conversation.page(4)).messages).at(-1)).toBe(`Message ${i}.`);
    }
    const [last] = (await conversation.page(4)).messages;
    const kept = await before(last, () => state.asked.length > asked);
    expect(kept.count).toBeLessThanOrEqual(44);
  });
});
