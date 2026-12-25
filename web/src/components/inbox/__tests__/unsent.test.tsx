import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { card, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { emptyDraft, type DecisionDraft } from '@/components/decision/logic';
import { changeDraft } from '@/components/decision/useDecisionDraft';
import { noteSpeaking } from '@/lib/dictation';
import {
  appendVoiceTranscriptToStoredCardDraft, clearAllScopedDrafts, draftStorageKey, fileKey, getStagedCardAttachments, readCardDraft,
  setStagedCardAttachments, updateStagedUpload,
} from '@/lib/draft-store';
import { askOf, change, nextOf, outgoing, send, subscribeOutgoing, take, type Outgoing } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { nextAskOf } from '../card-actions';
import { deleteUnsent, leftBehind, unsentOn, useFollowAsks, useNotSent, type NotSentCard } from '../unsent';

const at = (minute: number) => `2026-12-20T02:${String(minute).padStart(2, '0')}:00.000Z`;
const item = (ask: string) => ({ ask, defaultAction: 'Blue', hasDefault: true, reversible: true, deadlinePkt: null });
/** One of the questions of a thread, which come one after the other. */
const asks = (id: string, minute: number, more: Partial<InboxCard> = {}): InboxCard =>
  ({ ...card(id, `ask-${id}`), threadId: 'thread', body: `Question ${id}?`, askCreatedAt: at(minute), ...more });
const closed = (one: InboxCard, resolutionNote = 'superseded_in_t3', minute = 5): InboxCard =>
  ({ ...one, status: 'done', resolutionNote, resolvedAt: at(minute) });
const first = asks('first', 1);
const second = asks('second', 4);

let root: Root;
let notSent: NotSentCard[];
/** The part of the Inbox that looks after what was written. */
function Inbox({ cards, nowMs = Date.parse(at(10)) }: { cards: InboxCard[]; nowMs?: number }) {
  useFollowAsks(cards, nowMs);
  notSent = useNotSent(cards);
  return null;
}
const on = (what: () => unknown) => act(async () => void what());
const show = (...cards: InboxCard[]) => on(() => root.render(<Inbox cards={cards} />));
const showAt = (nowMs: number, ...cards: InboxCard[]) => on(() => root.render(<Inbox cards={cards} nowMs={nowMs} />));
const write = (one: InboxCard, note: string, more: Partial<DecisionDraft> = {}) => on(() => changeDraft(one, (now) => ({ ...now, note, ...more })));
const box = (id: string) => {
  const { note, askChanged } = JSON.parse(readCardDraft(draftStorageKey(id)) ?? 'null') ?? {};
  return note === undefined ? null : [note, askChanged];
};
const mail = (one: InboxCard, text: string, more: Partial<Outgoing> = {}) => send({
  cardId: one.id, title: `About ${one.id}`, machine: null, ask: askOf(one), text, draft: JSON.stringify({ ...emptyDraft(one.askMessageId ?? null), note: text }),
  request: { to: 'reply', message: text, options: { expectedAskMessageId: one.askMessageId ?? null } }, ...more,
});
const stop = (id: string, more: Partial<Outgoing> = {}) => on(() => change(id, (one) => ({ ...one, stopped: true, reason: 'This card is no longer open.', ...more })));
const words = (id: string) => outgoing().filter(({ cardId }) => cardId === id).map(({ text }) => text);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
});
afterEach(async () => {
  await on(() => root.unmount());
  for (const { id } of outgoing()) take(id);
  clearAllScopedDrafts();
  vi.unstubAllGlobals();
});

describe('the ask that took the place of a closed card', () => {
  const later = (minute: number, more: Partial<InboxCard> = {}) => asks('later', minute, more);

  it.each<[string, InboxCard, InboxCard[], string | null]>([
    ['is the next one of its thread', closed(first), [asks('third', 5), second], 'second'],
    ['comes with the same question again', closed(first, 'superseded_duplicate'), [second], 'second'],
    ['was edited in place with the same timestamp', closed(first, 'superseded_duplicate'), [asks('edited', 1, { askMessageId: first.askMessageId })], 'edited'],
    ['was edited in place twice, skipping an earlier closed card at that timestamp', closed(first, 'superseded_duplicate', 5), [
      closed(asks('older', 1, { askMessageId: 'ask-older' }), 'answered_in_t3', 4),
      closed(asks('mid', 1, { askMessageId: first.askMessageId }), 'superseded_duplicate', 6),
      asks('edited', 1, { askMessageId: first.askMessageId }),
    ], 'edited'],
    ['does not cycle on two superseded duplicates with the same timestamp', closed(first, 'superseded_duplicate', 5), [
      closed(asks('twin', 1, { askMessageId: first.askMessageId }), 'superseded_duplicate', 5),
    ], null],
    ['does not match the same timestamp when the agent moved on', closed(first, 'superseded_in_t3'), [asks('same', 1)], null],
    ['can have closed as well', closed(first), [closed(second, 'superseded_in_t3', 6), asks('third', 6)], 'third'],
    ['can be a little younger than the end of the first one, by the clock of another computer', closed(first), [later(6)], 'later'],
    ['is not one that came long after', closed(first), [later(7)], null],
    ['is not one that was there before', closed(second), [first], null],
    ['is not one of another thread', closed(first), [{ ...second, threadId: 'other' }], null],
    ['is not there when somebody answered', closed(first, 'answered_in_t3'), [second], null],
    ['is not there when the person closed the card', closed(first, 'marked_done_in_inbox'), [second], null],
    ['is not there while the card is open', first, [second], null],
    ['is not there when the next one was answered', closed(first), [closed(second, 'answered_in_t3')], null],
    ['is none that takes no words: a form of T3', closed(first), [{ ...second, metadata: { t3RuntimeRequest: { kind: 'user-input' } } } as unknown as InboxCard], null],
    ['is none that takes no words: an alert', closed(first), [{ ...second, source: 'health', kind: 'auth_grant' } as InboxCard], null],
  ])('%s', (_what, gone, others, next) => {
    expect(nextAskOf(gone, [gone, ...others])?.id ?? null).toBe(next);
  });
});

describe('what was written for a card', () => {
  it('goes along to the ask that took its place, with the line that the ask changed', async () => {
    const two = asks('first', 1, { items: [item('Red or blue?'), item('Which day?')] });
    await show(two);
    await write(two, 'And bold', { rows: { 1: { choice: 'override', text: 'Friday' } } });
    await show(closed(two), second);
    expect([box('first'), box('second'), notSent]).toEqual([null, ['2. Friday\nAnd bold', 'text'], []]);
    // The agent asks once more.
    await show(closed(two), closed(second, 'superseded_in_t3', 8), asks('third', 7));
    expect([box('second'), box('third')]).toEqual([null, ['2. Friday\nAnd bold', 'text']]);
  });

  it('joins what stands in the next box, and only once when two windows bring it', async () => {
    await write(first, 'Blue');
    await write(second, 'Blue is what I thought');
    const before = readCardDraft(draftStorageKey('first'))!;
    await show(closed(first), second);
    const together = ['Blue is what I thought\n\nBlue', 'text'];
    expect([box('first'), box('second')]).toEqual([null, together]);
    // A window that was slower still had it.
    await on(() => window.localStorage.setItem(draftStorageKey('first'), before));
    expect([box('first'), box('second')]).toEqual([null, together]);
    // And if the person typed one more letter there before it heard the card closed, the moved tail updates rather than doubling.
    await write(first, 'Blue!');
    expect([box('first'), box('second')]).toEqual([null, ['Blue is what I thought\n\nBlue!', 'text']]);
    // Even after the person edits the next card directly, a slower window writing one more keystroke updates in place instead of doubling.
    await write(second, 'Blue is what I thought\n\nBlue! Thanks');
    await write(first, 'Blue!!');
    expect([box('first'), box('second')]).toEqual([null, ['Blue is what I thought\n\nBlue!! Thanks', 'text']]);
    // Unrelated late text (such as dictation written to the now-empty old box) still joins rather than replacing it.
    await write(first, 'And bold');
    expect([box('first'), box('second')]).toEqual([null, ['Blue is what I thought\n\nBlue!! Thanks\n\nAnd bold', 'text']]);
  });

  it('takes files, their uploads and the lane along', async () => {
    const [plan, list] = [new File(['plan'], 'plan.pdf'), new File(['list'], 'list.csv')];
    const uploads = { [fileKey(plan)]: { status: 'uploading' as const } };
    await show(first);
    await on(() => setStagedCardAttachments('first', { ask: askOf(first), files: [plan], uploads, lane: 'max' }));
    await on(() => setStagedCardAttachments('second', { ask: askOf(second), files: [list, plan], uploads: {}, lane: null }));
    await show(closed(first), second);
    expect(getStagedCardAttachments('first')).toBeNull();
    const there = () => getStagedCardAttachments('second')!;
    expect([there().files.map(({ name }) => name), there().lane, there().ask]).toEqual([['plan.pdf', 'list.csv'], 'max', askOf(first)]);
    updateStagedUpload(plan, { status: 'ready', path: '/uploads/plan.pdf' });
    expect(there().uploads[fileKey(plan)]).toMatchObject({ status: 'ready' });
  });

  it('takes along a message that stopped and those behind it, and no other', async () => {
    await show(first);
    const red = mail(first, 'Red');
    mail(first, 'And bold');
    const thursday = mail(first, 'Thursday', { ask: 'ask-other/1' });
    await stop(red, { mayHaveArrived: true });
    await show(closed(first), second);
    expect([words('first'), words('second')]).toEqual([['Thursday'], ['Red', 'And bold']]);
    expect(outgoing()[0]).toMatchObject({ ask: askOf(first), mayHaveArrived: true, title: 'Pick red or blue for the synthetic banner.' });
    // The card is closed, so this one stops as well.
    await stop(thursday);
    expect([words('first'), notSent]).toEqual([[], []]);
  });

  it('waits for the words of somebody who speaks there, and goes as one, with the lane', async () => {
    await write(first, 'Blue');
    await on(() => setStagedCardAttachments('first', { ask: null, files: [], uploads: {}, lane: 'max' }));
    let arrived!: () => void;
    await on(() => { arrived = noteSpeaking('first'); });
    await show(closed(first), second);
    expect([box('first'), box('second'), notSent]).toEqual([['Blue', undefined], null, []]);
    await on(() => { appendVoiceTranscriptToStoredCardDraft('first', 'ask-first', 'and bold'); arrived(); });
    expect([box('first'), box('second'), getStagedCardAttachments('second')?.lane]).toEqual([null, ['Blue and bold', 'text'], 'max']);
  });

  it('lets no message go out while it is on its way to the next ask, or while it goes and comes back', async () => {
    await show(first);
    const red = mail(first, 'Red');
    mail(first, 'And bold');
    await stop(red);
    // Whoever sends hears of each change at once, and another window can read localStorage after every single write.
    const loose: string[] = [];
    const check = () => { for (const id of ['first', 'second']) loose.push(...(nextOf(id) ? [nextOf(id)!.text] : [])); };
    const end = subscribeOutgoing(check);
    const set = window.localStorage.setItem.bind(window.localStorage);
    const remove = window.localStorage.removeItem.bind(window.localStorage);
    const setSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation((k, v) => { set(k, v); check(); });
    const removeSpy = vi.spyOn(window.localStorage, 'removeItem').mockImplementation((k) => { remove(k); check(); });
    await show(closed(first), second);
    expect(words('second')).toEqual(['Red', 'And bold']);
    let undo!: () => void;
    await on(() => { undo = deleteUnsent('second'); });
    expect(outgoing()).toEqual([]);
    await on(() => undo());
    expect(words('second')).toEqual(['Red', 'And bold']);
    await on(() => { take(red, true); });
    setSpy.mockRestore();
    removeSpy.mockRestore();
    end();
    expect([outgoing(), loose]).toEqual([[], []]);
  });

  it('is not sent while no other ask took its place, the card that closed last first', async () => {
    const other = asks('other', 2, { threadId: 'another', sender: 'Bravo' });
    await show(first, other);
    await write(first, 'Blue');
    await write(other, 'Thanks');
    await on(() => setStagedCardAttachments('other', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    expect(notSent).toEqual([]);
    await show(closed(first, 'answered_in_t3'), closed(other, 'answered_in_t3', 6), second);
    expect(notSent).toEqual([
      { id: 'other', title: 'Bravo', text: 'Thanks', files: ['plan.pdf'], mayHaveArrived: false },
      { id: 'first', title: 'Alpha', text: 'Blue', files: [], mayHaveArrived: false },
    ]);
    // One that is put off gets its box back.
    await show(closed(first, 'answered_in_t3'), { ...other, status: 'snoozed' });
    expect(notSent.map(({ id }) => id)).toEqual(['first']);
    await show(first, other);
    expect([notSent, box('first')]).toEqual([[], ['Blue', undefined]]);
  });

  it('is not lost with the card, and says what it was for', async () => {
    await write(first, 'Blue');
    mail(asks('other', 2), 'Thanks');
    await show();
    expect(notSent.map(({ title, text }) => [title, text])).toEqual([['Alpha', 'Blue']]);
    await stop(outgoing()[0].id, { mayHaveArrived: true });
    expect(notSent.slice(1)).toEqual([{ id: 'other', title: 'About other', text: 'Thanks', files: [], mayHaveArrived: true }]);
    // Words that were only spoken have it too.
    await on(() => appendVoiceTranscriptToStoredCardDraft('spoken', 'ask', 'Hello there', null, 'Charlie'));
    expect(notSent.find(({ id }) => id === 'spoken')).toMatchObject({ title: 'Charlie', text: 'Hello there' });
    // From before the box kept a title.
    await on(() => window.localStorage.setItem(draftStorageKey('older'), JSON.stringify({ askMessageId: 'ask', note: 'Hello', rows: {} })));
    expect(notSent.find(({ id }) => id === 'older')).toMatchObject({ title: 'A card that is no longer here', text: 'Hello' });
    // Workstreams' finished-work cards have their own panel and never appear under Inbox "Not sent" or get wiped here.
    await on(() => window.localStorage.setItem(draftStorageKey('finished:thread-1'), JSON.stringify({ askMessageId: 'done-1', note: 'Follow up', rows: {} })));
    await show(first);
    expect(notSent.find(({ id }) => id === 'finished:thread-1')).toBeUndefined();
    expect(readCardDraft(draftStorageKey('finished:thread-1'))).not.toBeNull();
  });

  it('counts only when something was typed or attached', async () => {
    await write(first, '', { rows: { 0: { choice: 'default', text: '' } } });
    await on(() => setStagedCardAttachments('second', { ask: null, files: [], uploads: {}, lane: 'max' }));
    expect([unsentOn('first'), unsentOn('second')]).toEqual([null, null]);
    await show(closed(first, 'answered_in_t3'), closed(second, 'answered_in_t3'));
    // Neither has a use on a closed card. A lane would hold back a new version of the page, and the browser keep a choice for good.
    expect([notSent, getStagedCardAttachments('second'), box('first')]).toEqual([[], null, null]);
    // When the person put a card away in another window recently, its choices stay so Undo there brings them back.
    await write(first, '', { rows: { 0: { choice: 'default', text: '' } } });
    await show(closed(first, 'marked_done_in_inbox'));
    expect(readCardDraft(draftStorageKey('first'))).not.toBeNull();
    // Once the undo window has passed, or the card leaves the snapshot, choice-only drafts are cleared instead of staying forever.
    await showAt(Date.parse(at(5)) + 61 * 60_000, closed(first, 'marked_done_in_inbox'));
    expect(readCardDraft(draftStorageKey('first'))).toBeNull();
    await write(first, '', { rows: { 0: { choice: 'default', text: '' } } });
    await show(second);
    expect(readCardDraft(draftStorageKey('first'))).toBeNull();
  });

  it('is named in the notice when the person puts its card away', async () => {
    expect(leftBehind([first, second])).toBeUndefined();
    await on(() => setStagedCardAttachments('second', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    await write(first, 'Blue');
    expect([[first], [second], [first, second]].map(leftBehind)).toEqual(['What you wrote is kept under “Not sent”.',
      'What you attached is kept under “Not sent”.', 'What you wrote is kept under “Not sent”.']);
  });

  it('goes with Delete, and is back with Undo unless something else stands there by then', async () => {
    const gone = closed(first, 'answered_in_t3');
    await write(first, 'Blue');
    await on(() => setStagedCardAttachments('first', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    const red = mail(first, 'Red');
    await stop(red);
    await show(gone);
    const before = notSent;
    expect(before).toEqual([{ id: 'first', title: 'Alpha', text: 'Blue\n\nRed', files: ['plan.pdf'], mayHaveArrived: false }]);
    let undo!: () => void;
    await on(() => { undo = deleteUnsent('first'); });
    expect([notSent, box('first'), getStagedCardAttachments('first'), outgoing()]).toEqual([[], null, null, []]);
    await on(() => undo());
    expect(notSent).toEqual(before);
    await on(() => { undo = deleteUnsent('first'); });
    await write(first, 'Green');
    await on(() => undo());
    expect([box('first'), words('first')]).toEqual([['Green', undefined], ['Red']]);
  });

  it('comes back with Undo also over what an earlier version kept, and with a file whose upload nobody heard the end of', async () => {
    const plan = new File(['plan'], 'plan.pdf');
    await on(() => window.sessionStorage.setItem(draftStorageKey('first'), JSON.stringify({ askMessageId: 'ask-first', note: 'Older', rows: {} })));
    await on(() => window.localStorage.setItem(draftStorageKey('first'), JSON.stringify({ askMessageId: 'ask-first', note: 'Newer', rows: {} })));
    await on(() => setStagedCardAttachments('first', { ask: null, files: [plan], uploads: { [fileKey(plan)]: { status: 'uploading' } }, lane: null }));
    await show(closed(first, 'answered_in_t3'));
    let undo!: () => void;
    await on(() => { undo = deleteUnsent('first'); });
    expect(notSent.map(({ text }) => text)).toEqual(['Older']);
    updateStagedUpload(plan, { status: 'ready', path: '/uploads/plan.pdf' });
    await on(() => undo());
    expect([notSent.map(({ text }) => text), getStagedCardAttachments('first')?.uploads[fileKey(plan)].status]).toEqual([['Newer'], 'error']);
    await on(() => deleteUnsent('first'));
    expect(notSent.map(({ text }) => text)).toEqual(['Older']);
  });
});
