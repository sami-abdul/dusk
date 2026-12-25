import { beforeEach, describe, expect, it } from 'vitest';
import { installBrowser } from '@/components/comms/__tests__/harness';
import { dropLeftText, leftReply, settleReplies } from '@/lib/comms-begun-replies';
import { buildThreads, composerChoices } from '@/lib/comms-people';
import { lockReply, markTakenBack, readReplyLock } from '@/lib/comms-reply-lock';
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

  it('offers a reply that did not go out before what was typed for that row, and leaves locks with a replyId alone', () => {
    const answered = later(
      mira(),
      [[30, 'them', 'Can you look at the sketch?'], [5, 'me', 'Done.']],
      {
        linkedReply: {
          connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'Sketch',
          outgoing: { id: 'back-on-closed', text: 'Failed reply', at: ago(2), goesAt: ago(2), state: 'back', why: 'It was answered in Slack meanwhile.' },
        },
      }
    );
    writeReply(answered, 'Other note');
    lockReply(answered.id, ago(1), { replyId: 'other-id' });
    const first = left(answered)!;
    expect(first).toMatchObject({ kind: 'reply', text: 'Failed reply', lockedAt: null, back: { id: 'back-on-closed', state: 'back' } });
    // Dropping a back notice does not touch what was typed in the box or a server lock
    dropLeftText(first);
    expect([readReply(answered), readReplyLock(answered.id)?.replyId]).toEqual(['Other note', 'other-id']);
    // Once taken back, what was typed in the box comes next, without claiming an Outlook lock
    markTakenBack('back-on-closed');
    const second = left(answered)!;
    expect(second).toMatchObject({ kind: 'reply', text: 'Other note', lockedAt: null });
    dropLeftText(second);
    expect([readReply(answered), readReplyLock(answered.id)?.replyId]).toEqual(['', 'other-id']);
  });

  it('offers an unsure reply on a closed row as locked until it is dropped', () => {
    const sentAt = ago(2);
    const unsureOnClosed = later(
      mira(),
      [[30, 'them', 'Can you look at the sketch?'], [5, 'me', 'Done.']],
      {
        linkedReply: {
          connectorId: 'missive', generation: 1, recipient: 'mira@studio.example', subject: 'Sketch',
          outgoing: { id: 'unsure-on-closed', text: 'Unsure reply', at: sentAt, goesAt: sentAt, state: 'unsure' },
        },
      }
    );
    expect(left(unsureOnClosed)).toMatchObject({
      kind: 'reply',
      text: 'Unsure reply',
      lockedAt: sentAt,
      back: { id: 'unsure-on-closed', state: 'unsure' },
    });
    markTakenBack('unsure-on-closed');
    expect(left(unsureOnClosed)).toBeNull();

    // Once the conversation itself visibly carries those exact operator words after the send, no warning is needed
    const arrivedAt = ago(1);
    const visiblyArrived = later(
      mira(),
      [[30, 'them', 'Can you look at the sketch?'], [1, 'me', 'Unsure reply']],
      {
        linkedReply: {
          connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'Sketch',
          outgoing: { id: 'unsure-arrived-visibly', text: 'Unsure reply', at: arrivedAt, goesAt: arrivedAt, state: 'unsure' },
        },
      }
    );
    expect(left(visiblyArrived)).toBeNull();
  });
});
