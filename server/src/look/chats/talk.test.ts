import { describe, expect, it, vi } from 'vitest';
import { never } from '../../__tests__/fixtures/chats.js';
import { agreedPlaces, NoLongerAgreed } from '../places.js';
import { ANYWHERE, heldIn, talkPlace, type Line, type Talk, type TalkSource } from './talk.js';

/** What holds for each source alike. The first line of a talk is written at second 0, and `at` says another one. */

const QUESTION = "What's the password for the shop?";
const ANSWER = 'harbour-7-lamp for production';
const second = (n: number) => new Date(Date.UTC(2026, 2, 1) + n * 1_000).toISOString();
type Given = string | (Partial<Omit<Line, 'at'>> & { text: string; at?: number | null });
const talkOf = (given: readonly Given[], more: Partial<Talk> = {}): Talk => ({
  title: 'The shop', url: null, ...more,
  lines: given.map((one, n) => {
    const { at = n, ...line } = typeof one === 'string' ? { text: one } as Exclude<Given, string> : one;
    return { id: `m${n}`, by: 'other', who: 'Kim', at: at === null ? null : second(at), ...line };
  }),
});
const until = (n: number) => Date.parse(second(n));
const chatter = (count: number, from = 0): Given[] => Array.from({ length: count }, (_, n) => ({ text: `Lunch plan ${n}`, at: from + n }));

const sourceOf = (talk: Talk, more: Partial<TalkSource> = {}): TalkSource => ({
  find: async (words) => ({ found: heldIn(talk, words), more: false }),
  read: async (keys) => new Map(keys.map((key) => [key, { talk, at: talk.lines.findIndex(({ id }) => id === key), mayShow: () => true }])), ...more,
});
const placeOf = (source: TalkSource) => talkPlace({ id: 'made-up', name: 'Made up', holds: 'messages' }, source, 'around');
const search = (talk: Talk, words = 'production') => placeOf(sourceOf(talk)).search(words, never);
const shown = async (talk: Talk, words?: string) => (await search(talk, words)).hits.map(({ around }) => around);

describe('what stands before a message', () => {
  it('goes by time, whatever the order of the lines is', async () => {
    expect(await shown(talkOf([{ text: QUESTION, at: 5 }, ...chatter(12, 100), { text: ANSWER, at: 6 }]))).toEqual([]);
    expect(await shown(talkOf([{ text: ANSWER, at: 6 }, { text: QUESTION, at: 5 }]))).toEqual([]);
    expect(await shown(talkOf([{ text: ANSWER, at: 5 }, { text: QUESTION, at: 6 }]))).toEqual([ANSWER]);
  });

  it('holds each one of the same moment, and a line without a time counts with the next one', async () => {
    expect(await shown(talkOf([{ text: ANSWER, at: 5 }, { text: QUESTION, at: 5 }]))).toEqual([]);
    expect(await shown(talkOf([{ text: QUESTION, at: null }, { text: ANSWER, at: 5 }]))).toEqual([]);
    expect(await shown(talkOf([{ text: ANSWER, at: null }, { text: QUESTION, at: null }]))).toEqual([ANSWER]);
  });

  it('reaches as far back in the thread of a message as in all that was written', async () => {
    const thread = { strands: ['t'] };
    expect(await shown(talkOf([{ text: QUESTION, ...thread }, ...chatter(30, 1), { text: ANSWER, at: 40, ...thread }]))).toEqual([]);
    expect(await shown(talkOf([QUESTION, ...chatter(30, 1), { text: ANSWER, at: 40, ...thread }]))).toEqual([ANSWER]);
  });

  it('has to be read whole, or the message stays here', async () => {
    const lines = [...chatter(10), ANSWER, ...chatter(4, 20)];
    expect(await shown(talkOf(lines, { gaps: [{ after: -Infinity, upTo: until(0) }] }))).toEqual([ANSWER]);
    for (const gap of [{ after: -Infinity, upTo: until(1) }, { after: until(9), upTo: Infinity }, ANYWHERE]) {
      expect(await search(talkOf(lines, { gaps: [gap] }))).toMatchObject({ hits: [] });
    }
    // What is missing later on, or in another thread, does no harm.
    expect(await shown(talkOf(lines, { gaps: [{ after: until(10), upTo: Infinity }] }))).toEqual([ANSWER]);
    expect(await shown(talkOf([...chatter(10), { text: ANSWER, strands: ['t'] }], { gaps: [{ after: -Infinity, upTo: until(0), strand: 'other' }] }))).toEqual([ANSWER]);
  });

  it('is not known where the end of a text is missing', async () => {
    expect(await shown(talkOf([{ text: 'A long story', isCut: true }, ANSWER]))).toEqual([]);
    expect(await shown(talkOf([{ text: 'A long story', isCut: true }, ...chatter(10, 1), ANSWER]))).toEqual([ANSWER]);
  });

  it('counts also when it may not go out itself', async () => {
    const talk = talkOf([{ text: `${QUESTION} It is for production.`, isKept: true }, ANSWER, ...chatter(12, 2), 'Production is up.']);
    expect(await shown(talk)).toEqual(['Production is up.']);
    expect(await placeOf(sourceOf(talk)).open('m0', never)).toEqual([]);
  });

  it('says that a part is not read when it keeps a hit back', async () => {
    const talk = talkOf([ANSWER], { gaps: [ANYWHERE] });
    const source = sourceOf(talk, { find: async () => ({ found: [{ key: 'm0', at: null, held: ['production'] }], more: false }) });
    expect(await placeOf(source).search('production', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
  });
});

describe('the subject of a mail', () => {
  it.each([
    ['asks itself', `Re: ${QUESTION}`, 'Here you are.'], ['names what the text asks for', 'Re: Shop password', 'Can you send it to me today?'],
  ])('is judged with its text: it %s', async (_, subject, text) => {
    expect(await shown(talkOf([{ text, subject }, { text: ANSWER, subject: 'Hours' }]))).toEqual([]);
  });

  it('counts for every mail below it, however far down', async () => {
    const below = chatter(30, 1).map((one) => ({ ...(one as Exclude<Given, string>), subject: 'Hours' }));
    expect(await shown(talkOf([{ text: 'Hello', subject: QUESTION }, ...below, { text: ANSWER, at: 50, subject: 'Hours' }]))).toEqual([]);
  });

  it('names a code that stands in the text, and is cut off again', async () => {
    expect(await shown(talkOf([{ text: 'Production Bank\n735 918\nIt ends in ten minutes.', subject: 'Your one-time code' }]))).toEqual(['Production Bank [redacted] It ends in ten minutes.']);
    expect(await shown(talkOf([{ text: 'Your code for production:\n\n735 918', subject: 'Hello' }]))).toEqual(['Your code for production: [redacted]']);
    expect(await shown(talkOf([{ text: 'Production ran 735 918 times.', subject: 'Numbers' }]))).toEqual(['Production ran 735 918 times.']);
  });
});

describe('what may appear', () => {
  it('is looked at once more after the last wait', async () => {
    const talk = talkOf(['Production is up.']);
    let mayShow = true;
    const place = placeOf(sourceOf(talk, {
      read: async () => {
        const read = new Map([['m0', { talk, at: 0, mayShow: () => mayShow }]]);
        mayShow = false;
        return read;
      },
    }));
    expect((await place.search('production', never)).hits).toEqual([]);
    mayShow = true;
    expect(await place.open('m0', never)).toEqual([]);
  });

  it('ends with the agreement, also when that goes while a place is read', async () => {
    let isAgreed = true;
    const stop = async () => { isAgreed = false; return []; };
    const fail = async () => { isAgreed = false; throw new Error('gone'); };
    for (const open of [stop, fail]) {
      isAgreed = true;
      const [place] = agreedPlaces([() => [{ id: 'a', name: 'A', holds: 'b', search: vi.fn(), open }]], () => isAgreed)({} as never);
      await expect(place.open('m0', never)).rejects.toBeInstanceOf(NoLongerAgreed);
    }
  });
});
