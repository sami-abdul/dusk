import { describe, expect, it } from 'vitest';
import { buildThreads, threadToOpen } from '@/lib/comms-people';
import { momentWords, onChannel, plannedWords, readWords, shortAge, shortName, sinceWords, standingOf, whenWords, type StandingContext } from '@/lib/comms-words';
import type { CommsItem } from '@/lib/types';
import { ago, chat, DAY, directoryOf, draft, HOUR, NOW } from './comms-builders';

/** The line above the messages of the only person in these conversations. */
function lineFor(items: CommsItem[], context?: StandingContext, waitingSince?: string): string {
  const { people, items: known } = directoryOf(items);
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

describe('names in a sentence', () => {
  it('uses the first name of a person, and a group or an address in full', () => {
    const name = (name: string, kind: 'person' | 'group' = 'person') => shortName({ kind, name });
    expect(['Dana Reyes', 'Reyes, Dana', 'D. Reyes', 'Dana', 'dana@northwind.example', '+15550001111'].map((one) => name(one)))
      .toEqual(['Dana', 'Dana', 'D. Reyes', 'Dana', 'dana@northwind.example', '+15550001111']);
    expect(name('Launch crew', 'group')).toBe('Launch crew');
    expect(['Email', 'WhatsApp', ''].map(onChannel)).toEqual(['by email', 'in WhatsApp', 'in the channel']);
  });
});
