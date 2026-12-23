import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { choiceKey, Composer, firstChoice, heldChoice, readOnlyLine, type ComposerProps } from '@/components/comms/Composer';
import { LeftReplyNotice, type LeftReplyNoticeProps } from '@/components/comms/LeftReplyNotice';
import { toast } from '@/components/liquid-glass/glass-toast';
import { buildThreads, composerChoices } from '@/lib/comms-people';
import { lockReply, readReplyLock } from '@/lib/comms-reply-lock';
import { readReply, writeReply } from '@/lib/comms-typed';
import { ago, chat, directoryOf, draft, HOUR, NOW } from '@/lib/__tests__/comms-builders';
import type { CommsItem } from '@/lib/types';
import { find, installBrowser, mount, press, withData, wordsOf } from './harness';

const linkedReply = { connectorId: 'slack' as const, generation: 1, recipient: 'Mira Holt', subject: 'x' };
const message = (id: string, minutesAgo: number) =>
  chat({ id, contact: 'Mira Holt', channel: 'Slack', conversationKey: 'D1', lines: [[minutesAgo, 'them', id]], linkedReply });
const threadOf = (items: CommsItem[]) => {
  const { people, items: known } = directoryOf(items);
  return buildThreads(people[0]!, known)[0]!;
};
const choicesOf = (items: CommsItem[]) => composerChoices(threadOf(items));
const free = { picked: false, focused: false };

describe('the way to answer that is open', () => {
  beforeEach(() => void installBrowser());

  it('is the draft, with the other ways in a menu', () => {
    const choices = choicesOf([message('first', 30), draft({ id: 'answer', contact: 'Mira Holt', channel: 'Slack' })]);
    expect(choices.map(choiceKey)).toEqual(['draft:answer', 'reply:first']);
    expect(choiceKey(firstChoice(choices)!)).toBe('draft:answer');
  });

  it('follows the newest message only while its field is empty and nobody picked it', () => {
    const [before, after] = [choicesOf([message('one', 30)]), choicesOf([message('one', 30), message('two', 5)])];
    const chosen = choiceKey(firstChoice(before)!);
    expect(chosen).toBe('reply:one');
    expect(choiceKey(heldChoice(after, chosen, free)!)).toBe('reply:two');
    expect(choiceKey(heldChoice(after, chosen, { ...free, picked: true })!)).toBe('reply:one');
    expect(choiceKey(heldChoice(after, chosen, { ...free, focused: true })!)).toBe('reply:one');
    writeReply({ id: 'one', workspace: 'studio' }, 'I am on it');
    expect(choiceKey(heldChoice(after, chosen, free)!)).toBe('reply:one');
    // And it is the one that opens when the operator comes back
    expect(choiceKey(firstChoice(after)!)).toBe('reply:one');
    writeReply({ id: 'one', workspace: 'studio' }, '');
  });

  it('never swaps a draft for a newer one while it is open', () => {
    const old = draft({ id: 'old', contact: 'Mira Holt', channel: 'Slack', minutesAgo: HOUR });
    const fresh = draft({ id: 'fresh', contact: 'Mira Holt', channel: 'Slack', minutesAgo: 1 });
    expect(choiceKey(heldChoice(choicesOf([old, fresh]), 'draft:old', free)!)).toBe('draft:old');
    expect(choiceKey(heldChoice(choicesOf([fresh]), 'draft:old', free)!)).toBe('draft:fresh');
  });

  it('is nothing for a conversation that can only be read, and the line says where to answer', () => {
    const line = (item: CommsItem, more: Partial<Parameters<typeof readOnlyLine>[0]> = {}) =>
      readOnlyLine({ person: { kind: 'person' }, thread: threadOf([item]), status: 'open', name: 'Mira', ...more });
    const mail = chat({ id: 'mail', contact: 'Mira Holt', channel: 'Email', lines: [[HOUR, 'them', 'Hi']] });
    expect(choicesOf([mail])).toEqual([]);
    expect(line(mail)).toBe('Answer Mira by email. This clears once your answer shows up there.');
    expect(line({ ...mail, state: 'waiting', direction: 'waiting_external' })).toBe('You can read this here. Write to Mira by email.');
    expect(line(mail, { answered: true })).toBe('Your answer is out. To add something, write to Mira by email.');
    expect(line(mail, { status: 'gone' })).toBe('This conversation is not stored here any more.');
    expect(line(draft({ id: 'answer', contact: 'Mira Holt' }), { status: 'gone' })).toMatch(/^This draft is closed\. .* Nothing was sent from here\.$/);
    expect(line(mail, { status: 'archived', person: { kind: 'group' } })).toBe('It comes back with the next message.');
    expect(line({ ...mail, linkedReply: { ...linkedReply, connectorId: 'outlook-zoho', draftSaved: true } })).toBe('Your answer is a draft in Outlook. Open Outlook and send it there.');
  });
});

describe('a reply whose field is gone', () => {
  beforeEach(() => void installBrowser());
  afterEach(() => vi.unstubAllGlobals());

  const answered = (id: string) => ({ ...message(id, 30), state: 'waiting' as const, direction: 'waiting_external' as const });
  const open = (items: CommsItem[], status: ComposerProps['status'] = 'open') => {
    const { people, items: known } = directoryOf(items);
    const props: ComposerProps = {
      person: people[0]!, thread: buildThreads(people[0]!, known)[0]!, status, wanted: null, answeredAt: null, offline: false, nowMs: NOW, stamp: '', next: null,
      thenNext: false, onThenNext: vi.fn(), onSnapshot: vi.fn(), onConfirmed: vi.fn(), onSentReply: vi.fn(), onUnsaved: vi.fn(),
    };
    return mount(() => Composer(props));
  };
  const noticeIn = (view: Awaited<ReturnType<typeof open>>) => {
    const props = find(view.now(), (_, kind) => kind === LeftReplyNotice);
    return props && LeftReplyNotice(props as unknown as LeftReplyNoticeProps);
  };

  it('stays in view, says why it cannot go out, and can be copied or dropped', async () => {
    const item = answered('left');
    writeReply(item, 'I look at it tonight');
    const view = await open([item]);
    expect(wordsOf(noticeIn(view))).toContain('Nobody waits for it any more, so it cannot go out from here.');
    expect(wordsOf(noticeIn(view))).toContain('I look at it tonight');

    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.spyOn(toast, 'success').mockReturnValue('copied');
    await press(withData(noticeIn(view), 'data-copy-left'));
    expect(writeText).toHaveBeenCalledWith('I look at it tonight');
    expect(readReply(item)).toBe('I look at it tonight');

    await press(withData(noticeIn(view), 'data-drop-left'));
    expect(noticeIn(view)).toBeNull();
    expect(readReply(item)).toBe('');
  });

  it('claims nothing about the field below, which answers a newer message', async () => {
    const old = answered('older');
    writeReply(old, 'I look at it tonight');
    const words = wordsOf(noticeIn(await open([old, message('newer', 1)])));
    expect(words).toContain('You began this reply to an earlier message.');
    expect(words).not.toContain('cannot go out');
  });

  it('warns when it may have arrived, and lets go of the lock with the text', async () => {
    const item = answered('unsure');
    writeReply(item, 'I look at it tonight');
    lockReply(item.id, ago(5));
    const view = await open([item], 'archived');
    expect(wordsOf(noticeIn(view))).toContain('Your reply may have arrived already. Look in Slack before you use it again.');
    await press(withData(noticeIn(view), 'data-drop-left'));
    expect([readReply(item), readReplyLock(item.id)]).toEqual(['', null]);
  });
});
