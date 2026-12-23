import { beforeEach, describe, expect, it } from 'vitest';
import { choiceKey, firstChoice, heldChoice, readOnlyLine } from '@/components/comms/Composer';
import { buildThreads, composerChoices } from '@/lib/comms-people';
import { writeReply } from '@/lib/comms-typed';
import { chat, directoryOf, draft, HOUR } from '@/lib/__tests__/comms-builders';
import type { CommsItem } from '@/lib/types';
import { installBrowser } from './harness';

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
    expect(line(mail, { answered: true })).toBe('Your answer is out. It comes back when Mira writes again.');
    expect(line(mail, { status: 'gone' })).toBe('This conversation is not stored here any more.');
    expect(line(mail, { status: 'archived', person: { kind: 'group' } })).toBe('It comes back with the next message.');
    expect(line({ ...mail, linkedReply: { ...linkedReply, connectorId: 'outlook-zoho', draftSaved: true } })).toBe('Your answer is a draft in Outlook. Open Outlook and send it there.');
  });
});
