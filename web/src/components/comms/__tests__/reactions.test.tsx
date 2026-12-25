import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatBubble } from '@/components/chat/ChatBubble';
import { aboutFromPage } from '@/lib/comms-about';
import { buildCommsChat, buildThreads, findThread, waitingSinceOf } from '@/lib/comms-people';
import { standingOf } from '@/lib/comms-words';
import { ago, chat, DAY, directoryOf, HOUR, NOW } from '@/lib/__tests__/comms-builders';

describe('WhatsApp reaction display in Comms', () => {
  it('renders grouped own and others reaction pills under chat bubbles with accessible labels', () => {
    const item = chat({
      id: 'wa-group',
      contact: 'Launch Crew',
      conversationKey: 'whatsapp-mac:120363000000000042@g.us',
      lines: [[10, 'them', 'The post went live.']],
    });
    item.messages![0]!.reactions = [
      { emoji: '🔥', by: 'you', at: ago(5) },
      { emoji: '🔥', by: 'other', name: 'Mira Holt', at: ago(4) },
      { emoji: '👏', by: 'other', name: 'Dana Reyes', at: ago(2) },
    ];
    const [chatMsg] = buildCommsChat(item);
    expect(chatMsg.reactions).toHaveLength(3);

    const markup = renderToStaticMarkup(
      <ChatBubble message={chatMsg} first last showSender />
    );
    expect(markup).toContain('data-message-reactions="true"');
    expect(markup).toContain('data-reaction-emoji="🔥"');
    expect(markup).toContain('data-reaction-own="true"');
    expect(markup).toContain('aria-label="You, Mira Holt reacted with 🔥"');
    expect(markup).toContain('>2</span>');
    expect(markup).toContain('data-reaction-emoji="👏"');
    expect(markup).toContain('aria-label="Dana Reyes reacted with 👏"');
  });

  it('shows "You reacted with <emoji>" with the time when present, and without a time when unknown', () => {
    const withTime = chat({
      id: 'wa-reacted-timed',
      contact: 'Mira Holt',
      state: 'waiting',
      waitReason: 'operator_reacted',
      lines: [[15, 'them', 'The post went live.']],
    });
    withTime.messages![0]!.reactions = [{ emoji: '🔥', by: 'you', at: ago(5) }];
    const dir1 = directoryOf([withTime]);
    const found1 = findThread(dir1.people, dir1.items, withTime.id)!;
    expect(standingOf(found1.person, found1.thread, NOW)).toEqual({
      turn: 'none',
      lead: 'Nothing open',
      detail: 'You reacted with 🔥 5 minutes ago.',
    });

    const withoutTime = chat({
      id: 'wa-reacted-untimed',
      contact: 'Dana Reyes',
      state: 'waiting',
      waitReason: 'operator_reacted',
      lines: [[15, 'them', 'Sent the file.']],
    });
    withoutTime.messages![0]!.reactions = [{ emoji: '👍', by: 'you', at: null }];
    const dir2 = directoryOf([withoutTime]);
    const found2 = findThread(dir2.people, dir2.items, withoutTime.id)!;
    expect(standingOf(found2.person, found2.thread, NOW)).toEqual({
      turn: 'none',
      lead: 'Nothing open',
      detail: 'You reacted with 👍.',
    });
  });

  it('starts waitingSince and aboutFromPage after an older reacted message, while keeping an earlier question open', () => {
    const afterOldReaction = chat({
      id: 'wa-old-reaction',
      contact: 'Dana Reyes',
      lines: [
        [2 * DAY, 'them', 'Morning!'],
        [20, 'them', 'Can we move Friday to 14:00?'],
      ],
    });
    afterOldReaction.messages![0]!.reactions = [{ emoji: '👋', by: 'you', at: ago(2 * DAY - 5) }];
    expect(waitingSinceOf(afterOldReaction)).toBe(ago(20));
    const dir1 = directoryOf([afterOldReaction]);
    const person1 = dir1.people[0]!;
    const about1 = aboutFromPage(person1, buildThreads(person1, dir1.items));
    expect(about1.waitingOnYou.map((p) => p.text)).toEqual(['Can we move Friday to 14:00?']);

    // Earlier open question before a reacted later statement stays open in both waitingSinceOf and aboutFromPage
    const earlierQuestion = chat({
      id: 'wa-earlier-q',
      contact: 'Dana Reyes',
      lines: [
        [3 * HOUR, 'them', 'Can you send the contract?'],
        [10, 'them', 'Lunch was great.'],
      ],
    });
    earlierQuestion.messages![1]!.reactions = [{ emoji: '❤️', by: 'you', at: ago(5) }];
    expect(waitingSinceOf(earlierQuestion)).toBe(ago(3 * HOUR));
    const dir2 = directoryOf([earlierQuestion]);
    const person2 = dir2.people[0]!;
    const about2 = aboutFromPage(person2, buildThreads(person2, dir2.items));
    expect(about2.waitingOnYou.map((p) => p.text)).toEqual(['Can you send the contract?']);

    // An emoji that touches the question mark behind a link takes nothing from the question.
    earlierQuestion.messages![0]!.text = 'Can you check https://northwind.example/doc?🙏';
    expect(waitingSinceOf(earlierQuestion)).toBe(ago(3 * HOUR));
  });
});
