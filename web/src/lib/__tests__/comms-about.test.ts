import { describe, expect, it } from 'vitest';
import { aboutFromPage, safeAboutLink, withClosedDraft } from '@/lib/comms-about';
import { buildThreads } from '@/lib/comms-people';
import type { CommsItem } from '@/lib/types';
import { ago, chat, closedMeanwhile, DAY, directoryOf, draft, HOUR } from './comms-builders';

const about = (...items: CommsItem[]) => {
  const directory = directoryOf(items);
  return aboutFromPage(directory.people[0]!, buildThreads(directory.people[0]!, directory.items));
};
const asked = chat({
  id: 'dana',
  contact: 'Dana Reyes',
  lines: [[DAY, 'me', 'It is out.'], [2 * HOUR, 'them', '[Photo] The old page'], [HOUR, 'them', 'Can we move it?\nThursday?']],
});

describe('what the page itself knows about a person', () => {
  it('names what waits on both sides, and the message each point came from', () => {
    expect(about(asked)).toMatchObject({
      status: { line: 'They wait on your answer.', since: ago(HOUR), tone: 'attention' },
      facts: [{ label: 'Channel', value: 'WhatsApp' }],
      waitingOnYou: [
        { text: 'Photo: The old page', itemId: 'dana', messageId: 'dana-m2' },
        { text: 'Can we move it? Thursday?', itemId: 'dana', messageId: 'dana-m3' },
      ],
      waitingOnThem: [],
    });
    const answered = about(chat({ id: 'dana', contact: 'Dana Reyes', lines: [[HOUR, 'them', 'Can we?'], [5, 'me', 'Which day?']] }));
    expect(answered.waitingOnYou).toEqual([]);
    expect(answered.waitingOnThem).toMatchObject([{ text: 'Which day?', messageId: 'dana-m2' }]);
  });

  it('never lists a comment of the team as something they wait for', () => {
    const missive = chat({
      id: 'dana', contact: 'Dana Reyes', channel: 'Missive', waits: true,
      lines: [[HOUR, 'them', 'Where is my order?', { external: true }], [30, 'Lina Berg', 'I look into it', { external: false }]],
    });
    expect(about(missive).waitingOnYou.map(({ text }) => text)).toEqual(['Where is my order?']);
  });

  it('says who asked in a group', () => {
    const crew = chat({
      id: 'move', contact: 'Office move',
      lines: [[HOUR, 'me', 'The van is booked.'], [30, 'Lina Berg', '[Photo] The back door'], [20, 'Theo Marchetti', 'Who has the keys?']],
    });
    expect(about(crew).waitingOnYou.map(({ text }) => text)).toEqual(['Lina Berg: Photo: The back door', 'Theo Marchetti: Who has the keys?']);
  });

  it('shows a draft that waits, and the thread it came from', () => {
    const { draft: open, work } = about(asked, draft({ id: 'answer', contact: 'Dana Reyes' }));
    expect(open).toMatchObject({ itemId: 'answer', state: 'Not sent', line: 'Hi, Thursday works for us.' });
    expect(work).toMatchObject([{ kind: 'thread', link: 't3-thread://v2/env-test/thread-answer' }]);
  });

  it('says that a closed conversation is closed, whatever waited in it', () => {
    const { people, items } = directoryOf([draft({ id: 'answer', contact: 'Dana Reyes' })]);
    const threads = buildThreads(people[0]!, items);
    expect(aboutFromPage(people[0]!, threads).status).toMatchObject({ line: 'A draft waits to be checked.', tone: 'attention' });
    expect(aboutFromPage(people[0]!, threads, 'gone').status).toEqual({ line: 'Closed. This is how it last looked.', since: null, tone: 'calm' });
  });

  it('asks about a draft that closed meanwhile, whatever the server says, and offers only the one that waits', () => {
    const copied = draft({ id: 'copied', contact: 'Dana Reyes', threadId: 'thread-1' });
    const newer = draft({ id: 'newer', contact: 'Dana Reyes', threadId: 'thread-1', minutesAgo: 1 });
    const after = (...others: CommsItem[]) => {
      const { people, items } = closedMeanwhile(copied, others);
      return withClosedDraft(aboutFromPage(people[0]!, buildThreads(people[0]!, items)), people[0]!);
    };
    expect(after(newer)).toMatchObject({ status: { line: 'A draft closed. Say in the conversation whether you sent it.', since: null, tone: 'attention' }, draft: { itemId: 'newer' } });
    expect([after().draft, after().work]).toEqual([null, []]);
    // Whoever waits comes first
    expect(after(asked).status.line).toBe('They wait on your answer.');
    const known = about(newer);
    expect(withClosedDraft(known, directoryOf([newer]).people[0]!)).toBe(known);
  });

  it('turns to their side once a draft was sent', () => {
    const { status, waitingOnYou, waitingOnThem, draft: open } =
      about(asked, draft({ id: 'answer', contact: 'Dana Reyes', state: 'approved', updatedAt: ago(5) }));
    expect(status.line).toBe('You wrote last. They have not answered yet.');
    expect(waitingOnYou).toEqual([]);
    expect(waitingOnThem).toMatchObject([{ text: 'Hi, Thursday works for us.', itemId: 'answer', messageId: 'body:answer' }]);
    expect(open).toBeNull();
  });

  it('opens web, mail, phone and T3 links and nothing else', () => {
    expect(['https://a.example/x', 'mailto:dana@northwind.example', 'tel:+15550100', 't3-thread://v2/env/thread'].map(safeAboutLink))
      .toEqual(['https://a.example/x', 'mailto:dana@northwind.example', 'tel:+15550100', 't3-thread://v2/env/thread']);
    expect(['javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,x', 'not a link', '', null].map(safeAboutLink)).toEqual(Array(6).fill(null));
  });
});
