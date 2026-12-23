import { beforeEach, describe, expect, it } from 'vitest';
import { installBrowser } from '@/components/comms/__tests__/harness';
import { leftReply, settleReplies } from '@/lib/comms-begun-replies';
import { buildThreads, composerChoices } from '@/lib/comms-people';
import { lockReply, readReplyLock } from '@/lib/comms-reply-lock';
import { readReply, writeReply } from '@/lib/comms-typed';
import type { CommsItem } from '@/lib/types';
import { ago, chat, directoryOf } from './comms-builders';

let count = 0;
type Lines = Parameters<typeof chat>[0]['lines'];
const mira = (lines: Lines = [[30, 'them', 'Can you look at the sketch?']], more: Partial<CommsItem> = {}) =>
  chat({
    id: `begun-${(count += 1)}`,
    contact: 'Mira Holt',
    channel: 'Slack',
    lines,
    linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'Sketch' },
    ...more,
  });
/** The same conversation after a sync. */
const later = (item: CommsItem, lines: Lines, more: Partial<CommsItem> = {}) => ({ ...mira(lines, more), id: item.id });
const left = (item: CommsItem) => {
  const { people, items } = directoryOf([item]);
  const [thread] = buildThreads(people[0]!, items);
  return leftReply(thread!, item.state === 'archived' ? [] : composerChoices(thread!));
};

describe('a reply that was begun', () => {
  beforeEach(() => void installBrowser());

  it('stands in its field while somebody waits for it, and beside the messages afterwards', () => {
    const asked = mira();
    writeReply(asked, 'I look at it tonight');
    expect(left(asked)).toBeNull();
    const answered = later(asked, [[30, 'them', 'Can you look at the sketch?'], [5, 'me', 'Done, see my notes.']]);
    settleReplies([answered]);
    expect(left(answered)).toMatchObject({ text: 'I look at it tonight', lockedAt: null });
    // One that says nothing leaves nothing behind
    writeReply(answered, '');
    expect(left(answered)).toBeNull();
  });

  it('is settled when its words stand in the conversation, so it cannot go out a second time', () => {
    const asked = mira();
    writeReply(asked, 'I look at it\ntonight');
    lockReply(asked.id, ago(10));
    // It did arrive, and Mira wrote again before the next sync
    const again = later(asked, [[30, 'them', 'Can you look at the sketch?'], [10, 'me', 'I look at it tonight'], [1, 'them', 'Great. And the second one?']]);
    settleReplies([again]);
    expect([readReply(asked), readReplyLock(asked.id)]).toEqual(['', null]);
  });

  it('stays locked while nobody knows whether it arrived, also after the conversation was answered', () => {
    const asked = mira();
    writeReply(asked, 'I look at it tonight');
    lockReply(asked.id, ago(10));
    // The same words from before the send say nothing
    const answered = later(asked, [[60, 'me', 'I look at it tonight'], [30, 'them', 'Can you look at the sketch?'], [5, 'me', 'Done.']]);
    settleReplies([answered]);
    expect(left(answered)).toMatchObject({ text: 'I look at it tonight', lockedAt: ago(10) });
    settleReplies([later(asked, [[30, 'them', 'Can you look at the sketch?'], [5, 'me', 'Done.'], [1, 'them', 'And the second one?']])]);
    expect(readReplyLock(asked.id)).toMatchObject({ at: ago(10) });
    // Without its text there is nothing left to guard
    writeReply(asked, '');
    settleReplies([answered]);
    expect(readReplyLock(asked.id)).toBeNull();
  });

  it('keeps the lock of a conversation that the page does not hold', () => {
    lockReply('older', ago(10));
    settleReplies([mira()]);
    expect(readReplyLock('older')).not.toBeNull();
  });
});
