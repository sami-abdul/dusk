import { asCut, CUT_MARK } from '@dusk/shared';
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { choiceKey, Composer, firstChoice, heldChoice, readOnlyLine, type ComposerProps } from '@/components/comms/Composer';
import { DraftComposer, type DraftComposerProps } from '@/components/comms/DraftComposer';
import { LeftNotice, LeftTextNotice, type LeftNoticeProps, type LeftTextNoticeProps } from '@/components/comms/LeftTextNotice';
import { ReplyComposer } from '@/components/comms/ReplyComposer';
import { toast } from '@/components/liquid-glass/glass-toast';
import { endDraft, heldDrafts, holdDraft, readHolds } from '@/lib/comms-held-drafts';
import { buildThreads, composerChoices, withHeldDrafts } from '@/lib/comms-people';
import { lockReply, readReplyLock, unlockReply } from '@/lib/comms-reply-lock';
import {
  isReplyByAgent, markReplyByAgent, readDraftText, readReply, rememberTyped, typedForDraft, typedForOlderDraft, writeDraftText, writeReply,
} from '@/lib/comms-typed';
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
/** What the composer gets for a person with these conversations and drafts, in the one on a channel or with a key. */
function propsFor(items: CommsItem[], status: ComposerProps['status'], on: string | null = null): ComposerProps {
  const { people, items: known } = withHeldDrafts(directoryOf(items), heldDrafts(readHolds()));
  const threads = buildThreads(people[0]!, known);
  const thread = on ? threads.find(({ channelGroup, key }) => on === channelGroup || on === key) : threads[0];
  if (!thread) throw new Error(`No conversation ${on}`);
  return {
    person: people[0]!, threads, thread, status, wanted: null, answeredAt: null, offline: false, nowMs: NOW, stamp: '', next: null,
    thenNext: false, onThenNext: vi.fn(), onSnapshot: vi.fn(), onConfirmed: vi.fn(), onSentReply: vi.fn(), onUnsaved: vi.fn(),
  };
}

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

  it('is the draft the operator copied, when they come back to several', () => {
    const [copied, fresh] = [draft({ id: 'copied-first', contact: 'Mira Holt', channel: 'Slack', minutesAgo: HOUR }), draft({ id: 'later-one', contact: 'Mira Holt', channel: 'Slack', minutesAgo: 1 })];
    const choices = choicesOf([message('open', 30), copied, fresh]);
    expect(choiceKey(firstChoice(choices)!)).toBe('draft:later-one');
    holdDraft(copied.id);
    expect(choiceKey(firstChoice(choices)!)).toBe('draft:copied-first');
    endDraft(copied.id);
  });

  it('is the reply that is on its way, or that did not go out, before a draft and before a newer message', () => {
    const reply = { id: 'reply-1', text: 'Yes', at: ago(0), goesAt: ago(0) };
    const having = (state: 'waiting' | 'back' | 'unsure' | 'sent') => ({ ...message('one', 30), linkedReply: { ...linkedReply, outgoing: { ...reply, state } } });
    const others = [message('two', 5), draft({ id: 'answer', contact: 'Mira Holt', channel: 'Slack' })];
    for (const state of ['waiting', 'back', 'unsure'] as const) expect(choiceKey(firstChoice(choicesOf([having(state), ...others]))!), state).toBe('reply:one');
    expect(choiceKey(firstChoice(choicesOf([having('sent'), ...others]))!)).toBe('draft:answer');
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

/** Lets go of what a test left in the operator's hands, also when it failed halfway. */
const letGo = () => {
  for (const id of readHolds().keys()) endDraft(id);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
};

describe('words whose field is gone', () => {
  beforeEach(() => void installBrowser());
  afterEach(letGo);

  const answered = (id: string) => ({ ...message(id, 30), state: 'waiting' as const, direction: 'waiting_external' as const });
  const using = (items: CommsItem[], status: ComposerProps['status'] = 'open', on: string | null = null) => {
    const props = propsFor(items, status, on);
    return () => Composer(props);
  };
  const open = (...what: Parameters<typeof using>) => mount(using(...what));
  const noticeIn = (view: Awaited<ReturnType<typeof open>>) => {
    const props = find(view.now(), (_, kind) => kind === LeftTextNotice);
    const notice = props && find(LeftTextNotice(props as unknown as LeftTextNoticeProps), (_, kind) => kind === LeftNotice);
    return notice && LeftNotice(notice as unknown as LeftNoticeProps);
  };
  /** The message the field below answers. */
  const answering = (view: Awaited<ReturnType<typeof open>>) =>
    (find(view.now(), (_, kind) => kind === ReplyComposer)?.item as CommsItem | undefined)?.id ?? null;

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

  it('puts them into the field below, before what stands there', async () => {
    const [old, fresh] = [answered('older'), message('newer', 1)];
    writeReply(old, 'I look at it tonight');
    const view = await open([old, fresh]);
    await press(withData(noticeIn(view), 'data-use-left'));
    expect([readReply(old), readReply(fresh)]).toEqual(['', 'I look at it tonight']);
    expect([noticeIn(view), answering(view)]).toEqual([null, 'newer']);

    expect(isReplyByAgent(fresh)).toBe(false);

    writeReply(old, 'And one more thing');
    markReplyByAgent(old);
    await view.again(using([old, fresh]));
    await press(withData(noticeIn(view), 'data-use-left'));
    expect(readReply(fresh)).toBe('And one more thing\n\nI look at it tonight');
    expect(isReplyByAgent(fresh)).toBe(true);
  });

  it('never puts them where a reply may have arrived already, nor when they may have', async () => {
    const [old, fresh] = [answered('older'), message('newer', 1)];
    writeReply(old, 'I look at it tonight');
    const view = await open([old, fresh]);
    expect(withData(noticeIn(view), 'data-use-left')).not.toBeNull();
    await act(async () => void lockReply(fresh.id, ago(1)));
    expect(withData(noticeIn(view), 'data-use-left')).toBeNull();

    await act(async () => {
      lockReply(old.id, ago(5));
      unlockReply(fresh.id);
    });
    await view.again(using([old, fresh]));
    expect(withData(noticeIn(view), 'data-use-left')).toBeNull();
    expect(withData(noticeIn(view), 'data-copy-left')).not.toBeNull();
  });

  it('keeps the changes to a draft that closed elsewhere, and offers them to the field below', async () => {
    const asked = message('asked', 30);
    const answer = draft({ id: 'answer', contact: 'Mira Holt', channel: 'Slack' });
    const view = await open([asked, answer]);
    writeDraftText(answer, 'Friday is better');
    await view.again(using([asked, answer]));
    expect(noticeIn(view)).toBeNull();

    await view.again(using([asked]));
    expect(wordsOf(noticeIn(view))).toContain('The draft you changed is closed now.');
    expect(wordsOf(noticeIn(view))).toContain('Friday is better');
    await press(withData(noticeIn(view), 'data-use-left'));
    expect([noticeIn(view), readReply(asked), typedForDraft(answer)]).toEqual([null, 'Friday is better', null]);
    // An agent began them, so they keep the slide
    expect(isReplyByAgent(asked)).toBe(true);
  });

  it('finds them again when the draft closed while someone else was open', async () => {
    const asked = message('asked-before', 30);
    const answer = draft({ id: 'left-open', contact: 'Mira Holt', channel: 'Slack' });
    writeDraftText(answer, 'Monday is better');
    await open([asked, answer]);
    expect(wordsOf(noticeIn(await open([asked])))).toContain('Monday is better');
  });

  it('keeps a note about a draft that closed elsewhere, which is no answer', async () => {
    const asked = message('asked-again', 30);
    const answer = draft({ id: 'noted', contact: 'Mira Holt', channel: 'Slack' });
    const view = await open([asked, answer]);
    rememberTyped(answer, { note: 'Say it shorter' });
    await view.again(using([asked]));
    expect(wordsOf(noticeIn(view))).toContain('Say it shorter');
    expect(withData(noticeIn(view), 'data-use-left')).toBeNull();
    await press(withData(noticeIn(view), 'data-drop-left'));
    expect([noticeIn(view), typedForDraft(answer)]).toEqual([null, null]);
  });

  it('keeps the changes to a draft that closed while another one waits beside it', async () => {
    const asked = message('asked-twice', 30);
    const mine = draft({ id: 'mine', contact: 'Mira Holt', channel: 'Slack', threadId: 'thread-a', minutesAgo: 1 });
    const other = draft({ id: 'other', contact: 'Mira Holt', channel: 'Slack', threadId: 'thread-b', minutesAgo: 5, text: 'About the logo.' });
    writeDraftText(mine, 'Sunday is better');
    const view = await open([asked, mine]);
    await view.again(using([asked, mine, other]));
    expect(noticeIn(view)).toBeNull();
    await view.again(using([asked, other]));
    await view.again(using([asked, other]));
    expect(wordsOf(noticeIn(view))).toContain('Sunday is better');
    await press(withData(noticeIn(view), 'data-drop-left'));
    expect([noticeIn(view), typedForDraft(mine)]).toEqual([null, null]);
  });

  it('shows the note after the changed text, and never drops it unseen', async () => {
    const asked = message('asked-both', 30);
    const answer = draft({ id: 'both', contact: 'Mira Holt', channel: 'Slack' });
    const view = await open([asked, answer]);
    writeDraftText(answer, 'Tuesday is better');
    rememberTyped(answer, { note: 'Say why' });
    await view.again(using([asked]));
    expect(wordsOf(noticeIn(view))).toContain('Tuesday is better');
    await press(withData(noticeIn(view), 'data-use-left'));
    expect(readReply(asked)).toBe('Tuesday is better');
    expect(wordsOf(noticeIn(view))).toContain('Say why');
    await press(withData(noticeIn(view), 'data-drop-left'));
    expect([noticeIn(view), typedForDraft(answer)]).toEqual([null, null]);
  });

  it('drops the note alone, when the changed text stands below', async () => {
    const answer = draft({ id: 'gone-with-both', contact: 'Mira Holt', channel: 'Slack' });
    await open([answer]);
    writeDraftText(answer, 'Wednesday is better');
    rememberTyped(answer, { note: 'Say it shorter' });
    const view = await open([answer], 'gone');
    expect(wordsOf(withData(view.now(), 'data-closed-draft')!.children)).toBe('Wednesday is better');
    expect(wordsOf(noticeIn(view))).toContain('Say it shorter');
    await press(withData(noticeIn(view), 'data-drop-left'));
    expect([noticeIn(view), readDraftText(answer).text]).toEqual([null, 'Wednesday is better']);
  });

  it('has what is known of a draft that was cut off, and no button to copy it', async () => {
    const answer = draft({ id: 'gone-and-cut', contact: 'Mira Holt', channel: 'Slack', text: asCut('Wednesday is better, and') });
    const view = await open([answer], 'gone');
    expect(wordsOf(withData(view.now(), 'data-closed-draft')!.children)).toBe('Wednesday is better, and');
    expect(withData(view.now(), 'data-copy-closed')).toBeNull();
    // While it waits, the menu names it by the same words
    const waits = await open([message('asked', 30), answer]);
    expect(find(waits.now(), ({ label }) => String(label).endsWith('“Wednesday is better, and”'))).not.toBeNull();
    expect(find(waits.now(), ({ label }) => String(label).includes(CUT_MARK))).toBeNull();
  });

  it('holds Copy and Slide on a draft with missing links, both while open and after closing', async () => {
    const missing = {
      ...draft({ id: 'missing-link-draft', contact: 'Mira Holt', channel: 'Email', text: 'The plan is in this file (link missing).' }),
      missingLinks: true,
    };
    const openView = await open([missing], 'open');
    expect(withData(openView.now(), 'data-draft-missing-links')).not.toBeNull();
    expect(withData(openView.now(), 'data-copy-draft')).toBeNull();
    expect(withData(openView.now(), 'data-confirm-slider')).toBeNull();
    expect(wordsOf(openView.now())).toContain('The plan is in this file (link missing).');

    const goneView = await open([missing], 'gone');
    expect(wordsOf(withData(goneView.now(), 'data-closed-draft')!.children)).toBe('The plan is in this file (link missing).');
    expect(withData(goneView.now(), 'data-copy-closed')).toBeNull();
  });

  it('keeps the changes to a draft that stood alone on its channel, in the conversation that opens instead', async () => {
    const asked = message('asked-in-slack', 30);
    const mail = (id: string, minutesAgo: number) => draft({ id, contact: 'Mira Holt', channel: 'Email', threadId: 'thread-mail', minutesAgo });
    const alone = mail('alone', 10);
    await open([asked, alone], 'open', 'Email');
    writeDraftText(alone, 'Saturday is better');
    // Not while it waits, nor while the one after it offers them
    expect(noticeIn(await open([asked, alone], 'open', 'Slack'))).toBeNull();
    expect(noticeIn(await open([asked, mail('alone-again', 1)], 'open', 'Slack'))).toBeNull();
    const view = await open([asked], 'open', 'Slack');
    expect(wordsOf(noticeIn(view))).toContain('Saturday is better');
    await press(withData(noticeIn(view), 'data-use-left'));
    expect([noticeIn(view), readReply(asked)]).toEqual([null, 'Saturday is better']);
  });

  it('leaves them to a closed draft that still asks in another conversation', async () => {
    const asked = message('asked-beside', 30);
    const alone = draft({ id: 'alone-and-copied', contact: 'Mira Holt', channel: 'Email', threadId: 'thread-mail', minutesAgo: 10 });
    await open([asked, alone], 'open', 'Email');
    writeDraftText(alone, 'Sunday is better');
    holdDraft(alone.id, { mayBeOut: true });
    const [here, there] = [await open([asked], 'open', 'Slack'), await open([asked], 'open', 'Email')];
    expect([noticeIn(here), find(there.now(), (_, kind) => kind === DraftComposer)]).toMatchObject([null, { item: { id: alone.id }, closed: true }]);
    endDraft(alone.id);
    expect(wordsOf(noticeIn(await open([asked], 'open', 'Slack')))).toContain('Sunday is better');
  });

  it('still offers the words from before a closed draft, which has no place for them', async () => {
    const asked = message('asked-first', 60);
    const mail = (id: string, minutesAgo: number) => draft({ id, contact: 'Mira Holt', channel: 'Email', threadId: 'thread-mail', minutesAgo });
    const [old, copied] = [mail('old', 20), mail('copied-after-old', 10)];
    await open([asked, old], 'open', 'Email');
    writeDraftText(old, 'Tuesday was better');
    await open([asked, copied], 'open', 'Email');
    expect(noticeIn(await open([asked, copied], 'open', 'Slack'))).toBeNull();
    holdDraft(copied.id, { mayBeOut: true });
    expect(wordsOf(noticeIn(await open([asked], 'open', 'Slack')))).toContain('Tuesday was better');
    endDraft(copied.id);
    expect(wordsOf(noticeIn(await open([asked], 'open', 'Slack')))).toContain('Tuesday was better');
  });

  it('stays on offer beside the drafts of other threads, which know nothing of it', async () => {
    const mail = (id: string, subject: string) => chat({ id, contact: 'Mira Holt', channel: 'Outlook', subject, lines: [[HOUR, 'them', subject]] });
    const answer = (id: string, text: string) => draft({ id, contact: 'Mira Holt', channel: 'Outlook', threadId: `thread-${id}`, text });
    const [asked, plan, invoice] = [message('asked-too', 30), mail('plan', 'Plan'), mail('invoice', 'Invoice 42')];
    const alone = answer('names-no-mail', 'Paid today.');
    await open([asked, plan, invoice, alone], 'open', `draft:Email:${propsFor([asked, plan, invoice, alone], 'open').person.id}`);
    writeDraftText(alone, 'Paid on Monday');
    const items = [asked, plan, invoice, answer('for-plan', 'Subject: Plan\n\nLooks good.'), answer('for-invoice', 'Subject: Invoice 42\n\nSee below.')];
    for (const on of ['invoice', 'Slack']) expect(wordsOf(noticeIn(await open(items, 'open', on)))).toContain('Paid on Monday');
    // Dropped in one place, they are gone in all
    const view = await open(items, 'open', 'plan');
    await press(withData(noticeIn(view), 'data-drop-left'));
    for (const on of ['plan', 'invoice', 'Slack']) expect(noticeIn(await open(items, 'open', on))).toBeNull();
  });

  it('leaves them to the draft that asks or waits under another mail now', async () => {
    const mail = (id: string, subject: string) => chat({ id, contact: 'Mira Holt', channel: 'Outlook', subject, lines: [[HOUR, 'them', subject]] });
    const answer = (id: string, minutesAgo: number, text: string) => draft({ id, contact: 'Mira Holt', channel: 'Outlook', threadId: 'thread-mail', minutesAgo, text });
    const [plan, copied] = [mail('plan', 'Plan'), answer('copied-under-plan', 10, 'Paid today.')];
    await open([plan, copied], 'open', 'plan');
    writeDraftText(copied, 'Paid on Monday');
    // The one in its place names another mail and has them on offer there. Once that is gone too, nobody has
    const next = answer('next', 1, 'Subject: Invoice 42\n\nPaid yesterday.');
    const items = [plan, mail('invoice', 'Invoice 42'), next];
    const waits = find((await open(items, 'open', 'invoice')).now(), (_, kind) => kind === DraftComposer) as unknown as DraftComposerProps;
    expect([waits.item.id, waits.closed, typedForOlderDraft(waits.item, waits.waiting)?.text]).toEqual(['next', false, 'Paid on Monday']);
    expect(noticeIn(await open(items, 'open', 'plan'))).toBeNull();
    expect(wordsOf(noticeIn(await open(items.slice(0, 2), 'open', 'plan')))).toContain('Paid on Monday');
    // A closed one that still asks stands beside it, with its own words
    holdDraft(copied.id, { mayBeOut: true });
    const [here, there] = [await open(items, 'open', 'plan'), await open(items, 'open', 'invoice')];
    expect([noticeIn(here), find(there.now(), (_, kind) => kind === DraftComposer)]).toMatchObject([null, { item: { id: copied.id }, closed: true }]);
  });

  it('leaves them to a draft that only moved to another channel', async () => {
    const asked = message('asked-here', 30);
    const moved = draft({ id: 'moved', contact: 'Mira Holt', channel: 'Slack' });
    const view = await open([asked, moved]);
    writeDraftText(moved, 'Thursday is better');
    await view.again(using([asked, { ...moved, channel: 'WhatsApp' }], 'open', 'Slack'));
    expect([noticeIn(view), readDraftText(moved).text]).toEqual([null, 'Thursday is better']);
  });

  it('leaves them to the draft that took the place of the old one', async () => {
    const answer = draft({ id: 'answer', contact: 'Mira Holt', channel: 'Slack', threadId: 'thread-1' });
    const view = await open([message('asked', 30), answer]);
    writeDraftText(answer, 'Friday is better');
    await view.again(using([message('asked', 30), draft({ id: 'second', contact: 'Mira Holt', channel: 'Slack', threadId: 'thread-1', minutesAgo: 1, text: 'Hi Mira, Friday.' })]));
    expect(noticeIn(view)).toBeNull();
  });

  it('shows a reply that did not go out on a closed message, forgets it on the server, and keeps byAgent', async () => {
    vi.spyOn(toast, 'error').mockReturnValue('err');
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    let fail = true;
    const fetchMock = vi.fn(async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return json({ fate: 'undone' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const backItem: CommsItem = {
      ...answered('closed-back'),
      linkedReply: {
        ...linkedReply,
        outgoing: { id: 'back-closed-1', text: 'Agent words that came back', at: ago(2), goesAt: ago(2), state: 'back', why: 'It was answered in Slack meanwhile.', byAgent: true },
      },
    };
    const fresh = message('newer-after-back', 1);
    const view = await open([backItem, fresh]);
    const notice = noticeIn(view);
    expect(withData(notice, 'data-left-status')!['data-left-status']).toBe('back');
    expect(withData(notice, 'data-left-status')!['aria-label']).toBe('A reply that did not go out');
    expect(wordsOf(notice)).toContain('Your reply did not go out. It was answered in Slack meanwhile.');
    expect(wordsOf(notice)).toContain('Agent words that came back');

    // Stops when Dusk does not answer
    await press(withData(noticeIn(view), 'data-use-left'));
    expect([readReply(fresh), noticeIn(view) !== null]).toEqual(['', true]);

    // Once Dusk forgets it, puts the words into the newer field and keeps the slide
    fail = false;
    await press(withData(noticeIn(view), 'data-use-left'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect([readReply(fresh), isReplyByAgent(fresh), noticeIn(view)]).toEqual(['Agent words that came back', true, null]);

    // Dropping a back reply without a field also forgets it on the server
    const backOnly: CommsItem = {
      ...answered('closed-back-2'),
      linkedReply: {
        ...linkedReply,
        outgoing: { id: 'back-closed-2', text: 'Never went out', at: ago(2), goesAt: ago(2), state: 'back', why: 'Token expired.' },
      },
    };
    const solo = await open([backOnly]);
    expect(withData(noticeIn(solo), 'data-use-left')).toBeNull();
    await press(withData(noticeIn(solo), 'data-drop-left'));
    expect(noticeIn(solo)).toBeNull();
  });

  it('shows an unsure reply on a closed message without Use it below, and drops it with didNotArrive', async () => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const fetchMock = vi.fn(async () => json({ fate: 'undone', text: 'May have arrived' }));
    vi.stubGlobal('fetch', fetchMock);
    const sentAt = ago(2);
    const unsureItem: CommsItem = {
      ...answered('closed-unsure'),
      linkedReply: {
        ...linkedReply,
        outgoing: { id: 'unsure-closed-1', text: 'May have arrived', at: sentAt, goesAt: sentAt, state: 'unsure' },
      },
    };
    const fresh = message('newer-after-unsure', 1);
    const view = await open([unsureItem, fresh]);
    const notice = noticeIn(view);
    expect(withData(notice, 'data-left-status')!['data-left-status']).toBe('unsure');
    expect(withData(notice, 'data-left-status')!['aria-label']).toBe('A reply that may have arrived');
    expect(wordsOf(notice)).toContain('Your reply may have arrived already. Look in Slack before you use it again.');
    expect(wordsOf(notice)).toContain('May have arrived');
    expect(withData(notice, 'data-use-left')).toBeNull();
    expect(withData(notice, 'data-copy-left')).not.toBeNull();

    await press(withData(notice, 'data-drop-left'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ commsId: unsureItem.id, replyId: 'unsure-closed-1', didNotArrive: true });
    expect(noticeIn(view)).toBeNull();
  });
});

describe('a draft that closes while the operator is in the middle of it', () => {
  beforeEach(() => void installBrowser());
  afterEach(letGo);

  const composing = (items: CommsItem[], wanted: ComposerProps['wanted'] = null) => {
    const props = { ...propsFor(items, 'open'), wanted };
    return () => Composer(props);
  };
  type View = { now: () => ReactNode };
  /** The draft in the composer, and whether it says that it closed. */
  const shown = (view: View) => {
    const props = find(view.now(), (_, kind) => kind === DraftComposer) as unknown as DraftComposerProps | null;
    return props && [props.item.id, props.closed];
  };
  const pick = (view: View, words: string) => press(find(view.now(), ({ label }) => String(label).includes(words)), 'onSelect');
  const asked = message('asked-while', 30);
  const drafts = (...ids: string[]) =>
    ids.map((id, n) => draft({ id, contact: 'Mira Holt', channel: 'Slack', minutesAgo: 9 - n, text: `Version ${n}` })) as [CommsItem, CommsItem, CommsItem];

  it('stays until the operator says how it ended, and then makes room for the next one', async () => {
    const [mine, newer] = drafts('copied', 'newer');
    const view = await mount(composing([asked, mine]));
    holdDraft(mine.id);
    await view.again(composing([asked, mine]));
    expect(shown(view)).toEqual(['copied', false]);
    await view.again(composing([asked, newer]));
    expect(shown(view)).toEqual(['copied', true]);
    // Also for someone who comes back to the conversation
    expect(shown(await mount(composing([asked, newer])))).toEqual(['copied', true]);

    endDraft(mine.id);
    await view.again(composing([asked, newer]));
    expect(shown(view)).toEqual(['newer', false]);
  });

  it('comes before a newer one that a card, a link or the panel leads to, which opens after the answer', async () => {
    const [mine, wanted, newest] = drafts('copied', 'wanted', 'newest');
    const view = await mount(composing([asked, mine]));
    holdDraft(mine.id);
    const after = () => composing([asked, wanted, newest], { itemId: 'wanted', nonce: 1 });
    await view.again(after());
    expect(shown(view)).toEqual(['copied', true]);
    const back = await mount(after());
    expect(shown(back)).toEqual(['copied', true]);
    // From the menu it can be picked all the same, and stays when the closed one is answered elsewhere
    await pick(view, 'Version 2');
    expect(shown(view)).toEqual(['newest', false]);
    expect(find(view.now(), ({ label }) => String(label).startsWith('Closed draft from 9 minutes ago: “Version 0”'))).not.toBeNull();

    endDraft(mine.id);
    await view.again(after());
    expect(shown(view)).toEqual(['newest', false]);
    await back.again(after());
    expect(shown(back)).toEqual(['wanted', false]);
  });

  it('is asked about one after the other, and only then opens what was come for', async () => {
    const [first, second, wanted] = drafts('first', 'second', 'wanted');
    for (const { id } of [first, second]) {
      await mount(composing([asked, first, second], { itemId: id, nonce: 1 }));
      holdDraft(id);
    }
    const after = (itemId: string) => composing([asked, wanted], { itemId, nonce: 1 });
    // Whoever comes for one of the closed ones gets that one
    for (const { id } of [first, second]) expect(shown(await mount(after(id)))).toEqual([id, true]);
    const view = await mount(after('wanted'));
    for (const [id, closed] of [['second', true], ['first', true], ['wanted', false]] as const) {
      expect(shown(view)).toEqual([id, closed]);
      endDraft(id);
      await view.again(after('wanted'));
    }
  });

  it('opens the message that was come for after the answer, and stays with it', async () => {
    const [mine] = drafts('copied');
    const messages = [message('came-for', 30), message('beside', 20)];
    await mount(composing([...messages, mine]));
    holdDraft(mine.id);
    const after = (...more: CommsItem[]) => composing([...messages, ...more], { itemId: 'came-for', nonce: 1 });
    const view = await mount(after());
    expect(shown(view)).toEqual(['copied', true]);
    endDraft(mine.id);
    const answering = () => (find(view.now(), (_, kind) => kind === ReplyComposer) as unknown as { item: CommsItem } | null)?.item.id;
    for (const more of [[], [message('newest-of-all', 1)]]) {
      await view.again(after(...more));
      expect(answering()).toBe('came-for');
    }
  });

  it('is no field for a reply that was begun beside it', async () => {
    const [mine] = drafts('copied');
    const begun = { ...message('begun-beside', 30), state: 'waiting' as const, direction: 'waiting_external' as const };
    await mount(composing([begun, mine]));
    holdDraft(mine.id);
    writeReply(begun, 'I look at it tonight');
    const view = await mount(composing([begun]));
    expect(shown(view)).toEqual(['copied', true]);
    expect(find(view.now(), (_, kind) => kind === LeftTextNotice)).toMatchObject({ status: 'open', onUse: null });
    writeReply(begun, '');
  });

  it('leaves the draft alone that is open when another one closes', async () => {
    const [mine, open] = drafts('copied', 'open');
    await mount(composing([asked, mine]));
    const view = await mount(composing([asked, mine, open], { itemId: 'open', nonce: 1 }));
    holdDraft(mine.id);
    await view.again(composing([asked, open], { itemId: 'open', nonce: 1 }));
    expect(shown(view)).toEqual(['open', false]);
    await pick(view, 'Closed draft');
    expect(shown(view)).toEqual(['copied', true]);
  });

  it('is the way to answer once, also when its conversation came after it or the server still has it', async () => {
    const [mine] = drafts('copied');
    const view = await mount(composing([mine]));
    holdDraft(mine.id);
    await view.again(composing([asked, mine]));
    await view.again(composing([asked, { ...mine, state: 'archived' }]));
    expect(shown(view)).toEqual(['copied', true]);
    expect(withData(view.now(), 'data-composer-choices')!['data-composer-choices']).toBe(2);
  });

  it('is not kept when it was only read, nor when it was sent', async () => {
    const [read, newer] = drafts('read', 'after-read');
    const view = await mount(composing([asked, read]));
    await view.again(composing([asked, newer]));
    expect(shown(view)).toEqual(['after-read', false]);
    holdDraft(newer.id);
    await view.again(composing([asked, { ...newer, state: 'approved' }]));
    expect(shown(view)).toBeNull();
  });
});

it('opens the answer that was begun when the open one goes away, not the draft that was come for before', async () => {
  installBrowser();
  const wanted = draft({ id: 'come-for', contact: 'Mira Holt', channel: 'Slack' });
  const [first, second] = [message('first', 30), message('second', 20)];
  const composing = (...items: CommsItem[]) => {
    const props = { ...propsFor(items, 'open'), wanted: { itemId: 'come-for', nonce: 1 } };
    return () => Composer(props);
  };
  const view = await mount(composing(wanted, first, second));
  await press(find(view.now(), ({ label }) => label === 'Answer “first”'), 'onSelect');
  expect(find(view.now(), (_, kind) => kind === ReplyComposer)).toMatchObject({ item: { id: 'first' } });
  writeReply(second, 'On my way');
  await view.again(composing(wanted, second));
  expect(find(view.now(), (_, kind) => kind === ReplyComposer)).toMatchObject({ item: { id: 'second' } });
  writeReply(second, '');
  vi.unstubAllGlobals();
});
