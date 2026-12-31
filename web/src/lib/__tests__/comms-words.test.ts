import { describe, expect, it } from 'vitest';
import { plainWords } from '@dusk/shared/markdown';
import { buildThreads, threadToOpen, type PeopleDirectory } from '@/lib/comms-people';
import { aboutLine, excerptOf, startOf, factWords, fullMoment, momentWords, onChannel, plainLine, plannedWords, readWords, shortAge, shortName, sinceWords, standingOf, whenWords, type StandingContext } from '@/lib/comms-words';
import type { CommsItem } from '@/lib/types';
import { ago, chat, closedMeanwhile, DAY, directoryOf, draft, HOUR, NOW } from './comms-builders';

/** The line above the messages of the only person in these conversations. */
function lineFor(items: CommsItem[] | PeopleDirectory, context?: StandingContext, waitingSince?: string): string {
  const { people, items: known } = Array.isArray(items) ? directoryOf(items) : items;
  const person = waitingSince ? { ...people[0]!, waitingSince } : people[0]!;
  const { lead, detail } = standingOf(person, threadToOpen(buildThreads(person, known), 'all')!, NOW, context);
  return `${lead}. ${detail}`;
}

describe('whose turn it is, in one line', () => {
  const asked = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[3 * HOUR, 'them', 'Thursday?']] });

  it('says who wrote and that no answer went out', () => {
    expect(lineFor([asked])).toBe('Your turn. Dana wrote 3 hours ago. No answer yet.');
    expect(lineFor([asked, draft({ id: 'answer', contact: 'Dana Reyes' })])).toBe('Your turn. Dana wrote 3 hours ago. An answer is drafted below.');
  });

  it('names the start of the wait when they wrote again since', () => {
    expect(lineFor([asked], {}, ago(2 * DAY))).toBe('Your turn. Dana wrote 3 hours ago. No answer since Monday.');
  });

  it('says when you wrote since, and what they said is still open', () => {
    const sent = (writtenAt: number) => draft({ id: 'answer', contact: 'Dana Reyes', minutesAgo: writtenAt, state: 'approved', updatedAt: ago(HOUR) });
    // Written before their message came
    expect(lineFor([asked, sent(4 * HOUR)])).toBe('Your turn. Dana wrote 3 hours ago. You wrote since, but this is still open.');
    expect(lineFor([asked, sent(2 * HOUR)])).toBe('Their turn. You wrote 1 hour ago. No answer yet.');
    const half = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[3 * HOUR, 'them', 'Thursday? And who has the keys?'], [HOUR, 'me', 'Thursday works.']], waits: true });
    expect(lineFor([half])).toContain('You wrote since, but this is still open.');
    expect(lineFor([half, draft({ id: 'answer', contact: 'Dana Reyes' })])).toContain('You wrote since, and an answer is drafted below.');
  });

  it('names who wrote in a group', () => {
    const group = chat({ id: 'crew', contact: 'Launch crew', conversationKey: 'whatsapp-mac:1@g.us', lines: [[DAY, 'Tom Becker', 'I have the keys'], [5, 'Mira Holt', 'Who brings the badges?']] });
    expect(lineFor([group])).toContain('Mira wrote 5 minutes ago.');
  });

  it('says that nothing was sent while a draft waits', () => {
    expect(lineFor([draft({ id: 'first', contact: 'Tom Becker', minutesAgo: 30 })])).toBe('Draft to check. An agent wrote it 30 minutes ago. Nothing was sent.');
  });

  it('says that the other side has the next move', () => {
    expect(lineFor([chat({ id: 'mine', contact: 'Mira Holt', lines: [[DAY, 'me', 'Sent.']] })])).toMatch(/^Their turn\. You wrote yesterday at \d\d:\d\d\. No answer yet\.$/);
    expect(lineFor([asked], { answeredAt: ago(0) })).toBe('Their turn. You answered just now.');
    expect(lineFor([asked], { answeredAt: ago(3 * HOUR) })).toBe('Their turn. You answered 3 hours ago.');
    expect(lineFor([asked], { answeredAt: ago(3 * HOUR), status: 'archived' })).toBe('Archived. You answered 3 hours ago.');
  });

  it('claims no turn in a channel, where an answer shows only when it names the operator', () => {
    const channel = chat({ id: 'room', contact: 'Mira Holt', channel: 'Slack', conversationKey: 'C1', subject: '#launch-room', lines: [[HOUR, 'them', 'Both languages?', { external: false }]] });
    expect(lineFor([channel])).toBe('Your turn. Mira wrote 1 hour ago. No answer yet.');
    expect(lineFor([channel], { answeredAt: ago(0) })).toBe('Answered. You answered just now.');
  });

  it('names a draft that is left after the operator answered', () => {
    const left = [asked, draft({ id: 'answer', contact: 'Dana Reyes' })];
    expect(lineFor(left, { answeredAt: ago(1) })).toBe('Draft to check. You answered 1 minute ago. The draft below was not sent.');
  });

  it('asks about a draft that closed meanwhile, and names it when another one waits', () => {
    const copied = draft({ id: 'copied', contact: 'Dana Reyes', threadId: 'thread-1', text: 'Hi Dana,\nThursday works for us, and we keep Friday free.' });
    const newer = draft({ id: 'newer', contact: 'Dana Reyes', threadId: 'thread-1', minutesAgo: 1 });
    expect(lineFor(closedMeanwhile(copied, []))).toBe('Draft closed. Say below whether you sent it.');
    expect(lineFor(closedMeanwhile(copied, [newer]))).toBe('Draft closed. Say below whether you sent “Hi Dana, Thursday works for us, and we…”.');
    expect(lineFor(closedMeanwhile(copied, [asked]))).toBe('Your turn. Dana wrote 3 hours ago. A draft closed. Say below whether you sent it.');
    expect(lineFor(closedMeanwhile(copied, [asked]), { answeredAt: ago(1) })).toBe('Draft closed. You answered 1 minute ago. Say below whether you sent it.');
    // As it last looked it asks nothing any more
    expect(lineFor(closedMeanwhile(copied, []), { status: 'gone' })).toBe('Closed. This is how it last looked.');
  });

  it('says why a conversation needs no answer, for every reason the reader knows', () => {
    const reasons: Record<string, string> = {
      automated: 'An automated message came 2 hours ago. It needs no answer.',
      acknowledged: 'Dana closed it with thanks 2 hours ago.',
      call: 'A call took place 2 hours ago.',
      unparsed: 'A note was filed 2 hours ago.',
      archive_backfill: 'Older messages, the last one came 2 hours ago.',
      bridge_stub: 'A system notice came 2 hours ago. It needs no answer.',
      handled_by_team: 'A teammate answered. The last message came 2 hours ago.',
      resolved_by_reconciler: 'It was answered already. The last message came 2 hours ago.',
      for_someone_else: 'The last message came 2 hours ago. It was for somebody else.',
    };
    for (const [waitReason, line] of Object.entries(reasons)) {
      const quiet = chat({ id: waitReason, contact: 'Dana Reyes', lines: [[2 * HOUR, 'them', 'x']], waits: false, direction: 'inbound', waitReason: waitReason as CommsItem['waitReason'] });
      expect(lineFor([quiet]), waitReason).toBe(`Nothing open. ${line}`);
    }
  });

  it('says that a conversation closed, in place of whose turn it was', () => {
    expect(lineFor([asked], { status: 'gone' })).toBe('Closed. This is how it last looked.');
    expect(lineFor([asked], { status: 'archived' })).toBe('Archived. It was put away 3 hours ago.');
  });
});

describe('how fresh the messages are', () => {
  it('says when they were last checked', () => {
    expect(readWords(ago(0), NOW)).toBe('Last checked just now');
    expect(readWords(ago(2), NOW)).toBe('Last checked 2 min ago');
    expect(readWords(ago(3 * HOUR), NOW)).toBe('Last checked 3 hours ago');
    // A server that has not read anything yet
    for (const never of [null, '', new Date(0).toISOString()]) expect(readWords(never, NOW)).toBe('Not checked yet');
  });
});

describe('moments', () => {
  it('are said as people say them', () => {
    expect([ago(0), ago(1), ago(59), ago(3 * HOUR), ago(3 * DAY), ago(30 * DAY)].map((at) => whenWords(at, NOW))).toEqual([
      'just now', '1 minute ago', '59 minutes ago', '3 hours ago', 'on Sunday', 'on 16 Nov',
    ]);
    expect(whenWords(ago(-DAY), NOW)).toMatch(/^tomorrow at \d\d:\d\d$/);
    // The page's clock is a little behind what just came in. A call that starts now keeps its time
    expect([whenWords(ago(-1), NOW), momentWords(ago(-1), NOW)]).toEqual(['just now', 'just now']);
    expect(plannedWords(ago(-1), NOW)).toMatch(/^today at \d\d:\d\d$/);
    expect(momentWords(ago(3 * DAY), NOW)).toBe('Sunday');
    expect(sinceWords(ago(DAY), NOW)).toBe('since yesterday');
    expect([ago(0), ago(12), ago(3 * HOUR), ago(2 * DAY), ago(30 * DAY)].map((at) => shortAge(at, NOW))).toEqual(['now', '12m', '3h', '2d', '16 Nov']);
    expect([whenWords(null, NOW), sinceWords('x', NOW), shortAge('', NOW)]).toEqual(['', '', '']);
  });
});

describe('a day without a time, as a call record gives it', () => {
  const days = ['2026-12-16', '2026-12-15', '2026-12-13', '2026-11-16', '2026-12-17'];

  it('is said without a clock, and is the same day in every time zone', () => {
    expect(days.map((day) => whenWords(day, NOW))).toEqual(['today', 'yesterday', 'on Sunday', 'on 16 Nov', 'tomorrow']);
    expect(days.map((day) => fullMoment(day))).toEqual(['Wed 16 Dec', 'Tue 15 Dec', 'Sun 13 Dec', 'Mon 16 Nov', 'Thu 17 Dec']);
    expect([plannedWords('2026-12-17', NOW), sinceWords('2026-12-16', NOW), sinceWords('2026-12-15', NOW)]).toEqual(['tomorrow', 'since today', 'since yesterday']);
  });
});

describe('a fact about someone', () => {
  it('carries the time that belongs to it, and only a day after "since"', () => {
    const say = (label: string, value: string, at?: string) => factWords({ label, value, at }, NOW);
    expect(say('Email', 'dana@northwind.example')).toBe('dana@northwind.example');
    expect(say('They last wrote', 'WhatsApp', ago(3 * HOUR))).toBe('WhatsApp, 3 hours ago');
    expect(say('They last wrote', '', ago(3 * HOUR))).toBe('3 hours ago');
    expect(say('In the list since', '', ago(3 * HOUR))).toBe('today');
    expect(say('In the list since', '', ago(30 * DAY))).toBe('16 Nov');
  });

  it('stands under the name only when it says who they are', () => {
    const line = (facts: { label: string; value: string; at?: string }[]) => aboutLine({ facts } as unknown as Parameters<typeof aboutLine>[0]);
    expect(line([
      { label: 'Channels', value: 'WhatsApp, Email' }, { label: 'Email', value: 'dana@northwind.example' }, { label: 'Phone', value: '+15550100' },
      { label: 'You answer from', value: 'studio@team.example' }, { label: 'They last wrote', value: 'Email', at: ago(5) },
    ])).toBe('dana@northwind.example · +15550100');
    expect(line([{ label: 'Who writes here', value: 'Lina Berg, Theo Marchetti' }])).toBe('Lina Berg, Theo Marchetti');
    expect([line([{ label: 'Channel', value: 'WhatsApp' }]), line([]), aboutLine(null)]).toEqual([null, null, null]);
  });
});

describe('a message in one line', () => {
  it('says what a photo or a file is, also behind the name of who sent it', () => {
    expect(['[Photo] The back door', '[Voice note]', 'Lina Berg: [Document] The plan', 'Lina Berg: [Photo]'].map(plainLine))
      .toEqual(['Photo: The back door', 'Voice note', 'Lina Berg: Document: The plan', 'Lina Berg: Photo']);
    expect(['Two things: [first] this', 'See [Photo] below', 'Who has the keys?'].map(plainLine))
      .toEqual(['Two things: [first] this', 'See [Photo] below', 'Who has the keys?']);
    expect(plainLine(plainWords('[Photo] **The back door** in `shop`'))).toBe('Photo: The back door in shop');
    expect(excerptOf('Hi Dana, here is **the new price list** in `prices.csv`.')).toBe('Hi Dana, here is the new price list in prices.csv.');
  });
});

it('takes the start of a text as it was written, and never half of an emoji', () => {
  expect(startOf('Put a <br> and `two` [three', 90)).toBe('Put a <br> and `two` [three');
  const text = `${'a'.repeat(398)}\u{1f389}\u{1f389} more`;
  expect(startOf(text, 400)).toBe(`${'a'.repeat(398)}\u{1f389}…`);
});

describe('names in a sentence', () => {
  it('uses the first name of a person, and a group or an address in full', () => {
    const name = (name: string, kind: 'person' | 'group' = 'person') => shortName({ kind, name });
    expect(['Dana Reyes', 'Reyes, Dana', 'D. Reyes', 'Dana', 'dana@northwind.example', '+15550001111'].map((one) => name(one)))
      .toEqual(['Dana', 'Dana', 'D. Reyes', 'Dana', 'dana@northwind.example', '+15550001111']);
    expect(['Launch crew', '~Launch crew~'].map((one) => name(one, 'group'))).toEqual(['Launch crew', '~Launch crew~']);
    expect(['Maria van der Berg', 'Kofi from Harbor', 'dana reyes', 'Parcel notices'].map((one) => name(one)))
      .toEqual(['Maria', 'Kofi', 'dana', 'Parcel notices']);
    // In WhatsApp: a name they gave themselves, and a chat with neither a name nor a number
    expect(['~Dana Reyes', '~dana', '~', 'Unknown contact 4321'].map((one) => name(one))).toEqual(['Dana', 'dana', '~', 'Unknown contact 4321']);
    // A call is stored under its title
    const call = chat({ id: 'call', contact: 'Weekly Planning', channel: 'Calls', lines: [[HOUR, 'them', 'Agreed on the order.']] });
    expect(shortName(directoryOf([call]).people[0]!)).toBe('Weekly Planning');
    expect(['Email', 'WhatsApp', ''].map(onChannel)).toEqual(['by email', 'in WhatsApp', 'in the channel']);
  });
});
