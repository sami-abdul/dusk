import { act, useMemo } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupOf } from '@dusk/shared/groups';
import { card, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { draftOfRow, emptyDraft, groupIn, parseStoredDraft, type DecisionDraft } from '@/components/decision/logic';
import { changeDraft, wordsAsked } from '@/components/decision/useDecisionDraft';
import { api } from '@/lib/api';
import { askedOn } from '@/lib/card-request';
import { askForCards } from '@/lib/closed-cards';
import { noteSpeaking } from '@/lib/dictation';
import {
  appendVoiceTranscriptToStoredCardDraft, clearAllScopedDrafts, draftStorageKey, fileKey, getStagedCardAttachments, hasUnsentComposerInput, readCardDraft,
  setStagedCardAttachments, updateStagedUpload,
} from '@/lib/draft-store';
import { askOf, change, nextOf, outgoing, send, subscribeOutgoing, take, type Outgoing } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { rowsOfCard } from '@/lib/urgency';
import { nextAskOf } from '../card-actions';
import { deleteUnsent, leftBehind, syncUnsentGroups, unsentOn, useClosedCards, useFollowAsks, useNotSent, type GroupScope, type NotSentCard } from '../unsent';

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
/** What the server answers about cards that the page does not have. At first it does not answer. */
let server: (ids: readonly string[]) => ReturnType<typeof api.closedCards>;
const questions: (readonly string[])[] = [];
const noAnswer = () => Promise.reject(new Error('HTTP 500'));
const has = (...cards: InboxCard[]) => (ids: readonly string[]) =>
  Promise.resolve({ cards: cards.filter(({ id }) => ids.includes(id)), gone: ids.filter((id) => !cards.some((one) => one.id === id)) });
/** The page forgets what it asked, as a reload does. */
const forgetAnswers = () => askForCards([], new Set(questions.splice(0).flat()));
/** The part of the Inbox that looks after what was written. */
function Inbox({ cards, nowMs = Date.parse(at(10)), scope, connected = true }: { cards: InboxCard[]; nowMs?: number; scope?: GroupScope; connected?: boolean }) {
  useClosedCards(useMemo(() => ({ ...scope, cards }) as Parameters<typeof useClosedCards>[0], [cards, scope]), connected);
  useFollowAsks(cards, nowMs, scope);
  notSent = useNotSent(cards, scope);
  return null;
}
const on = (what: () => unknown) => act(async () => void what());
const show = (...cards: InboxCard[]) => on(() => root.render(<Inbox cards={cards} />));
const showScoped = (scope: GroupScope, ...cards: InboxCard[]) => on(() => root.render(<Inbox cards={cards} scope={scope} />));
const showAt = (nowMs: number, ...cards: InboxCard[]) => on(() => root.render(<Inbox cards={cards} nowMs={nowMs} />));
const write = (one: InboxCard, note: string, more: Partial<DecisionDraft> = {}) => on(() => changeDraft(one, (now) => ({ ...now, note, ...more })));
const box = (id: string) => {
  const { note, askChanged } = JSON.parse(readCardDraft(draftStorageKey(id)) ?? 'null') ?? {};
  return note === undefined ? null : [note, askChanged];
};
const mail = (one: InboxCard, text: string, more: Partial<Outgoing> = {}, files: File[] = []) => send({
  cardId: one.id, title: `About ${one.id}`, group: groupOf(one), machine: null, ask: askOf(one), text, draft: JSON.stringify({ ...emptyDraft(one.askMessageId ?? null), note: text }),
  request: { to: 'reply', message: text, options: { expectedAskMessageId: one.askMessageId ?? null } }, ...more,
}, files);
const stop = (id: string, more: Partial<Outgoing> = {}) => on(() => change(id, (one) => ({ ...one, stopped: true, reason: 'This card is no longer open.', ...more })));
const words = (id: string) => outgoing().filter(({ cardId }) => cardId === id).map(({ text }) => text);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  installSessionStorage();
  server = noAnswer;
  vi.spyOn(api, 'closedCards').mockImplementation((ids) => { questions.push(ids); return server(ids); });
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
});
afterEach(async () => {
  await on(() => root.unmount());
  for (const { id } of outgoing()) take(id);
  clearAllScopedDrafts();
  forgetAnswers();
  vi.restoreAllMocks();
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

  it('goes to the row of the next ask that opens, with its files and its mark', async () => {
    const day = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const next = asks('second', 5, { items: [
      { ...item('Which day?'), needed: { day, at: null, is: 'by', quote: day, messageId: 'm', saidBy: 'agent' } }, item('Red or blue?'),
    ] as InboxCard['items'] });
    const [now, later] = rowsOfCard(next);
    expect([now.part?.first, later.part?.first]).toEqual([1, 0]);
    await write(first, 'Blue', { note: '', notes: { 1: { note: 'Blue', askChanged: 'reply' } } });
    await on(() => setStagedCardAttachments('first', { ask: askOf(first), files: [new File(['plan'], 'plan.pdf')], uploads: {}, lane: null }));
    await show(closed(first), next);
    const draft = parseStoredDraft(readCardDraft(draftStorageKey('second')), next.askMessageId ?? null, wordsAsked(next));
    expect([draftOfRow(draft, now.part).note, draftOfRow(draft, now.part).askChanged, draftOfRow(draft, later.part).note]).toEqual(['Blue', 'reply', '']);
    expect([getStagedCardAttachments('second', now.part)?.files.length, getStagedCardAttachments('second', later.part)]).toEqual([1, null]);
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
    await show(closed(first, 'marked_done_in_inbox'), closed(other, 'marked_done_in_inbox', 6), second);
    expect(notSent).toEqual([
      { id: 'other', group: 'ws-alpha', title: 'Bravo', text: 'Thanks', files: ['plan.pdf'], mayHaveArrived: false },
      { id: 'first', group: 'ws-alpha', title: 'Alpha', text: 'Blue', files: [], mayHaveArrived: false },
    ]);
    // One that is put off gets its box back.
    await show(closed(first, 'marked_done_in_inbox'), { ...other, status: 'snoozed' });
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
    expect(notSent.slice(1)).toEqual([{ id: 'other', group: 'ws-alpha', title: 'About other', text: 'Thanks', files: [], mayHaveArrived: true }]);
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
    const gone = closed(first, 'marked_done_in_inbox');
    await write(first, 'Blue');
    await on(() => setStagedCardAttachments('first', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    const red = mail(first, 'Red');
    await stop(red);
    await show(gone);
    const before = notSent;
    expect(before).toEqual([{ id: 'first', group: 'ws-alpha', title: 'Alpha', text: 'Blue\n\nRed', files: ['plan.pdf'], mayHaveArrived: false }]);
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
    await show(closed(first, 'marked_done_in_inbox'));
    let undo!: () => void;
    await on(() => { undo = deleteUnsent('first'); });
    expect(notSent.map(({ text }) => text)).toEqual(['Older']);
    updateStagedUpload(plan, { status: 'ready', path: '/uploads/plan.pdf' });
    await on(() => undo());
    expect([notSent.map(({ text }) => text), getStagedCardAttachments('first')?.uploads[fileKey(plan)].status]).toEqual([['Newer'], 'error']);
    await on(() => deleteUnsent('first'));
    expect(notSent.map(({ text }) => text)).toEqual(['Older']);
  });

  it('hides drafts, files, voice notes, and stopped replies in hidden groups, and resolves moved or workspace-scoped groups', async () => {
    const scope = (hidden: string[], movedGroups: Record<string, string> = {}): GroupScope => ({
      workspaces: [{ id: 'ws-nw', label: 'Northwind' }, ...(hidden.includes('acme') ? [] : [{ id: 'ws-acme', label: 'Acme' }])],
      contextVisibility: {
        contexts: [
          { contextId: 'acme', label: 'Acme', description: null, workspaceIds: ['ws-acme'], hidden: hidden.includes('acme'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
          { contextId: 'northwind', label: 'Northwind', description: null, workspaceIds: ['ws-nw'], hidden: hidden.includes('northwind'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
        ],
        hiddenContextIds: hidden,
        hiddenWorkspaceIds: hidden.includes('acme') ? ['ws-acme'] : [],
        movedGroups,
      },
    });
    const acmeText = asks('acme-text', 1, { workspace: 'ws-acme', groupId: 'acme', sender: 'Acme text' });
    const acmeFile = asks('acme-file', 2, { workspace: 'ws-acme', groupId: 'acme', sender: 'Acme file' });
    const acmeMail = asks('acme-mail', 3, { workspace: 'ws-acme', groupId: 'acme', sender: 'Acme mail' });
    const acmeVoice = asks('acme-voice', 4, { workspace: 'ws-acme', groupId: 'acme', sender: 'Acme voice' });
    const nwOpen = asks('nw-open', 5, { workspace: 'ws-nw', groupId: 'northwind', sender: 'Northwind open' });
    const nwClosed = closed(asks('nw-closed', 5, { workspace: 'ws-nw', groupId: 'northwind', sender: 'Northwind closed' }), 'marked_done_in_inbox', 6);
    const nwGone = asks('nw-gone', 6, { workspace: 'ws-nw', groupId: 'northwind', sender: 'Northwind gone' });
    const movedVisible = asks('moved-nw', 7, { workspace: 'ws-old', groupId: 'old-nw', sender: 'Moved visible' });
    const movedHidden = asks('moved-acme', 8, { workspace: 'ws-old-acme', groupId: 'old-acme', sender: 'Moved hidden' });
    const wsScopedHidden = asks('ws-acme-card', 9, { workspace: 'ws-acme', sender: 'Workspace Acme' });

    await write(acmeText, 'Secret draft');
    await on(() => setStagedCardAttachments('acme-file', { ask: null, files: [new File([''], 'secret.pdf')], uploads: {}, lane: null, group: 'acme' }));
    const stoppedId = mail(acmeMail, 'Secret reply');
    await stop(stoppedId);
    await on(() => appendVoiceTranscriptToStoredCardDraft('acme-voice', 'ask-acme-voice', 'Secret voice note', null, 'Acme voice', 'acme'));
    await write(nwClosed, 'Visible closed');
    await write(nwGone, 'Visible past cap');
    await write(movedVisible, 'Followed group move');
    await write(movedHidden, 'Followed into hidden');
    await write(wsScopedHidden, 'Legacy workspace group');
    // Legacy groupless draft from before group metadata was stored.
    await on(() => window.localStorage.setItem(draftStorageKey('legacy'), JSON.stringify({ askMessageId: 'ask', note: 'Legacy note', rows: {} })));

    // Hide Acme while Northwind stays visible: only closed cards present in snapshot.cards appear under "Not sent";
    // every missing-from-snapshot entry is unverified while any group is hidden and stays hidden.
    await showScoped(scope(['acme'], { 'old-nw': 'northwind', 'old-acme': 'acme' }), nwOpen, nwClosed);
    expect(notSent.map(({ id, group }) => [id, group])).toEqual([['nw-closed', 'northwind']]);

    // When Acme is shown again (with its open cards back), its drafts/files/messages stay intact and aged-out entries return with resolved groups.
    await showScoped(scope([], { 'old-nw': 'northwind', 'old-acme': 'acme' }), acmeText, acmeFile, acmeMail, acmeVoice, nwOpen, nwClosed);
    expect(box('acme-text')).toEqual(['Secret draft', undefined]);
    expect(getStagedCardAttachments('acme-file')?.files.map(({ name }) => name)).toEqual(['secret.pdf']);
    expect(words('acme-mail')).toEqual(['Secret reply']);
    expect(box('acme-voice')).toEqual(['Secret voice note', undefined]);
    expect(notSent.map(({ id, group }) => [id, group]).sort(([a], [b]) => a!.localeCompare(b!))).toEqual([
      ['legacy', null],
      ['moved-acme', 'acme'],
      ['moved-nw', 'northwind'],
      ['nw-closed', 'northwind'],
      ['nw-gone', 'northwind'],
      ['ws-acme-card', 'acme'],
    ]);
  });

  it('keeps choice-only drafts on hidden-group cards across hide and unhide, and cleans up aged-out choices once all groups are visible', async () => {
    const scope = (hidden: string[], movedGroups: Record<string, string> = {}): GroupScope => ({
      workspaces: [{ id: 'ws-nw', label: 'Northwind' }, ...(hidden.includes('acme') ? [] : [{ id: 'ws-acme', label: 'Acme' }])],
      contextVisibility: {
        contexts: [
          { contextId: 'acme', label: 'Acme', description: null, workspaceIds: ['ws-acme'], hidden: hidden.includes('acme'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
          { contextId: 'northwind', label: 'Northwind', description: null, workspaceIds: ['ws-nw'], hidden: hidden.includes('northwind'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
        ],
        hiddenContextIds: hidden,
        hiddenWorkspaceIds: hidden.includes('acme') ? ['ws-acme'] : [],
        movedGroups,
      },
    });
    const acmeOpen = asks('acme-open', 1, { workspace: 'ws-acme', groupId: 'acme' });
    const acmeSnoozed = asks('acme-snoozed', 2, { workspace: 'ws-acme', groupId: 'acme', status: 'snoozed' });
    const acmeMoved = asks('acme-moved', 3, { workspace: 'ws-old', groupId: 'old-acme' });
    const nwOpen = asks('nw-open', 4, { workspace: 'ws-nw', groupId: 'northwind' });
    const nwClosed = closed(asks('nw-closed', 4, { workspace: 'ws-nw', groupId: 'northwind' }), 'answered_in_t3', 6);
    const nwAgedOut = asks('nw-aged-out', 5, { workspace: 'ws-nw', groupId: 'northwind' });

    await write(acmeOpen, '', { rows: { 0: { choice: 'default', text: '' } } });
    await write(acmeSnoozed, '', { rows: { 0: { choice: 'default', text: '' } } });
    await write(acmeMoved, '', { rows: { 0: { choice: 'default', text: '' } } });
    await write(nwClosed, '', { rows: { 0: { choice: 'default', text: '' } } });
    await write(nwAgedOut, '', { rows: { 0: { choice: 'default', text: '' } } });
    await on(() => window.localStorage.setItem(draftStorageKey('legacy-choice'), JSON.stringify({ askMessageId: 'ask', note: '', rows: { 0: { choice: 'default', text: '' } }, reopened: [] })));

    // Hide Acme while Northwind stays visible: closed visible card in snapshot is cleaned up, while all missing-from-snapshot choice-only drafts survive.
    await showScoped(scope(['acme'], { 'old-acme': 'acme' }), nwOpen, nwClosed);
    expect(readCardDraft(draftStorageKey('nw-closed'))).toBeNull();
    expect(readCardDraft(draftStorageKey('acme-open'))).not.toBeNull();
    expect(readCardDraft(draftStorageKey('acme-snoozed'))).not.toBeNull();
    expect(readCardDraft(draftStorageKey('acme-moved'))).not.toBeNull();
    expect(readCardDraft(draftStorageKey('legacy-choice'))).not.toBeNull();
    expect(readCardDraft(draftStorageKey('nw-aged-out'))).not.toBeNull();

    // Unhide Acme: its open and snoozed cards still have their staged choices, while truly aged-out choices are now cleaned up.
    await showScoped(scope([], { 'old-acme': 'acme' }), acmeOpen, acmeSnoozed, nwOpen);
    expect(readCardDraft(draftStorageKey('acme-open'))).not.toBeNull();
    expect(readCardDraft(draftStorageKey('acme-snoozed'))).not.toBeNull();
    expect(readCardDraft(draftStorageKey('nw-aged-out'))).toBeNull();
    expect(readCardDraft(draftStorageKey('legacy-choice'))).toBeNull();
  });

  it('does not leak or delete drafts when a card moves from a visible group to a hidden group while the old group stays visible', async () => {
    const scope = (hidden: string[]): GroupScope => ({
      workspaces: [
        { id: 'ws-acme', label: 'Acme' },
        ...(hidden.includes('cedar') ? [] : [{ id: 'ws-cedar', label: 'Cedar' }]),
      ],
      contextVisibility: {
        contexts: [
          { contextId: 'acme', label: 'Acme', description: null, workspaceIds: ['ws-acme'], hidden: hidden.includes('acme'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
          { contextId: 'cedar', label: 'Cedar', description: null, workspaceIds: ['ws-cedar'], hidden: hidden.includes('cedar'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
        ],
        hiddenContextIds: hidden,
        hiddenWorkspaceIds: hidden.includes('cedar') ? ['ws-cedar'] : [],
      },
    });
    const acmeStay = asks('acme-stay', 1, { workspace: 'ws-acme', groupId: 'acme' });
    const movedText = asks('moved-text', 2, { workspace: 'ws-acme', groupId: 'acme', sender: 'Moved text' });
    const movedFile = asks('moved-file', 3, { workspace: 'ws-acme', groupId: 'acme', sender: 'Moved file' });
    const movedMail = asks('moved-mail', 4, { workspace: 'ws-acme', groupId: 'acme', sender: 'Moved mail' });
    const movedChoice = asks('moved-choice', 5, { workspace: 'ws-acme', groupId: 'acme', sender: 'Moved choice' });

    await write(movedText, 'Draft written while in Acme');
    await on(() => setStagedCardAttachments('moved-file', { ask: null, files: [new File([''], 'moved.pdf')], uploads: {}, lane: null, group: 'acme' }));
    const stoppedId = mail(movedMail, 'Stopped while in Acme');
    await stop(stoppedId);
    await write(movedChoice, '', { rows: { 0: { choice: 'default', text: '' } } });

    // 1. Direct move into already-hidden Cedar while Acme stays visible (stored group is still stale "acme"):
    // nothing leaks into "Not sent" and the choice-only draft survives.
    await showScoped(scope(['cedar']), acmeStay);
    expect(notSent).toEqual([]);
    expect(readCardDraft(draftStorageKey('moved-choice'))).not.toBeNull();

    // 2. When Cedar is visible and snapshot.cards carries the moved cards with groupId "cedar",
    // App-level syncUnsentGroups refreshes ci.draft.*, ci.staged.*, and ci.message.* to "cedar".
    const inCedar = [movedText, movedFile, movedMail, movedChoice].map((one) => ({ ...one, workspace: 'ws-cedar', groupId: 'cedar' }));
    await on(() => syncUnsentGroups([acmeStay, ...inCedar]));
    expect(groupIn(readCardDraft(draftStorageKey('moved-text')))).toBe('cedar');
    expect(groupIn(readCardDraft(draftStorageKey('moved-choice')))).toBe('cedar');
    expect(getStagedCardAttachments('moved-file')?.group).toBe('cedar');
    expect(outgoing().find(({ id }) => id === stoppedId)?.group).toBe('cedar');

    // Once all groups are visible and the cards age past the snapshot cap, their resolved group is "cedar" (not stale "acme").
    await showScoped(scope([]), acmeStay);
    expect(notSent.map(({ id, group }) => [id, group]).sort(([a], [b]) => a!.localeCompare(b!))).toEqual([
      ['moved-file', 'cedar'],
      ['moved-mail', 'cedar'],
      ['moved-text', 'cedar'],
    ]);
  });

  it('stores the outer card group for a request card with an embedded ask in another group', async () => {
    const scope = (hidden: string[]): GroupScope => ({
      workspaces: [
        { id: 'ws-nw', label: 'Northwind' },
        ...(hidden.includes('acme') ? [] : [{ id: 'ws-acme', label: 'Acme' }]),
      ],
      contextVisibility: {
        contexts: [
          { contextId: 'acme', label: 'Acme', description: null, workspaceIds: ['ws-acme'], hidden: hidden.includes('acme'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
          { contextId: 'northwind', label: 'Northwind', description: null, workspaceIds: ['ws-nw'], hidden: hidden.includes('northwind'), backgroundSyncActive: true, activeItemCount: 0, updatedAt: null },
        ],
        hiddenContextIds: hidden,
        hiddenWorkspaceIds: hidden.includes('acme') ? ['ws-acme'] : [],
      },
    });
    const nwOpen = asks('nw-open', 1, { workspace: 'ws-nw', groupId: 'northwind' });
    const nwAsk = asks('ask-in-nw', 2, { workspace: 'ws-nw', groupId: 'northwind', sender: 'Northwind ask' });
    const acmeRequest = asks('req-in-acme', 2, {
      workspace: 'ws-acme',
      groupId: 'acme',
      sender: 'Acme request',
      request: { state: 'asks', ask: nwAsk } as InboxCard['request'],
    });
    const acmeChoiceRequest = asks('req-choice-acme', 3, {
      workspace: 'ws-acme',
      groupId: 'acme',
      sender: 'Acme choice request',
      request: { state: 'asks', ask: asks('ask-in-nw-2', 3, { workspace: 'ws-nw', groupId: 'northwind' }) } as InboxCard['request'],
    });

    // Write via askedOn(card), the exact card passed to useDecisionDraft / useCardReply / PromptComposer in CardDetail.
    const embeddedText = askedOn(acmeRequest);
    const embeddedChoice = askedOn(acmeChoiceRequest);
    await write(embeddedText, 'Reply to embedded ask');
    await write(embeddedChoice, '', { rows: { 0: { choice: 'default', text: '' } } });
    expect(groupIn(readCardDraft(draftStorageKey('req-in-acme')))).toBe('acme');
    expect(groupIn(readCardDraft(draftStorageKey('req-choice-acme')))).toBe('acme');

    // Hiding Acme keeps the request card out of "Not sent" and preserves its choice-only draft.
    await showScoped(scope(['acme']), nwOpen);
    expect(notSent).toEqual([]);
    expect(readCardDraft(draftStorageKey('req-choice-acme'))).not.toBeNull();

    // Even with all groups visible when aged past the snapshot cap, the stored group is "acme" (never "northwind").
    await showScoped(scope([]), nwOpen);
    expect(notSent.map(({ id, group }) => [id, group])).toEqual([['req-in-acme', 'acme']]);
  });
});

describe('what "Not sent" lists of a closed card', () => {
  /** Words that were typed, and a message that stopped, on one card each. */
  const typed = asks('typed', 1, { threadId: 'one' });
  const sent = asks('sent', 2, { threadId: 'two' });
  const open = asks('open', 3, { threadId: 'three' });
  const listed = () => notSent.map(({ id, text }) => [id, text]).sort();
  async function fill() {
    await show(typed, sent, open);
    await write(typed, 'Defer this');
    await stop(mail(sent, 'Take blue'));
    expect(listed()).toEqual([]);
  }
  const end = (note: string | null, status: 'done' | 'hidden' = 'done') =>
    [typed, sent].map((one) => ({ ...one, status, resolutionNote: note, resolvedAt: at(5) }) as InboxCard);
  const reload = async () => { await on(() => root.render(null)); forgetAnswers(); };
  const attach = (id: string) => on(() => setStagedCardAttachments(id, { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
  /** An answer that comes when it is told to. */
  function slow() {
    const waiting: (() => void)[] = [];
    let says: typeof server = noAnswer;
    server = (ids) => new Promise((resolve) => { waiting.push(() => resolve(says(ids))); });
    return (cards: InboxCard[]) => on(() => { says = has(...cards); for (const go of waiting.splice(0)) go(); });
  }
  const TYPED = ['typed', 'Defer this'];
  const SENT = ['sent', 'Take blue'];

  it.each<[string | null, 'done' | 'hidden', string[][]]>([
    ...['cleared_at_source', 'pr_merged', 'pr_closed', 'all_due_items_cleared', 'run_recovered', 'recovered_automatically', 'machine_connected', 'no_longer_linked',
      'machine_removed', 'comms_closed', 'confirmed_sent_in_comms', 'draft_archived_in_comms']
      .map((note): [string, 'done', string[][]] => [note, 'done', []]),
    ...['answered_in_t3', 'superseded_in_t3', 'asked_again_later', 'superseded_duplicate', 'settled_in_t3', 'archived_or_deleted', 'agent_wrote: It is merged.',
      't3_request_completed', 't3_request_expired', 'answered_in_dusk', 'no_operator_action_needed', 'Take the green one.', 'a_reason_of_a_later_version']
      .map((note): [string, 'done', string[][]] => [note, 'done', [SENT]]),
    ['marked_done_in_inbox', 'done', [SENT, TYPED]], ['batch_done_in_inbox', 'done', [SENT, TYPED]], [null, 'done', [SENT, TYPED]],
    ['hidden_by_operator', 'hidden', [SENT, TYPED]], ['suppressed_by_rule', 'hidden', [SENT, TYPED]], ['cleared_at_source', 'hidden', [SENT, TYPED]],
  ])('after "%s" (%s)', async (note, status, left) => {
    await fill();
    await show(...end(note, status), open);
    expect(listed()).toEqual(left);
    // The closed cards have all of it, whatever the list says.
    expect([unsentOn('typed')?.text, unsentOn('sent')?.text]).toEqual(['Defer this', 'Take blue']);
    // The same holds once newer closed cards took their place, also after a reload.
    server = has(...end(note, status));
    await show(open);
    expect(listed()).toEqual(left);
    await reload();
    await show(open);
    expect(listed()).toEqual(left);
  });

  it('is what was sent when Dusk has the card no more', async () => {
    await fill();
    server = has();
    await show(open);
    expect([listed(), notSent[0].title]).toEqual([[SENT], 'About sent']);
    // The words are still in the browser.
    expect(box('typed')).toEqual(['Defer this', undefined]);
    // It may have stood last in a group that is hidden now.
    await showScoped({ workspaces: [], contextVisibility: { contexts: [], hiddenContextIds: ['another'], hiddenWorkspaceIds: [] } } as unknown as GroupScope, open);
    expect(listed()).toEqual([]);
  });

  it('is all of it when the server cannot say, and nothing while a group is hidden, because the card may stand there', async () => {
    const scope = (...hidden: string[]) => ({ workspaces: [], contextVisibility: { contexts: [], hiddenContextIds: hidden, hiddenWorkspaceIds: [] } }) as unknown as GroupScope;
    await fill();
    await showScoped(scope(), open);
    expect(listed()).toEqual([SENT, TYPED]);
    await showScoped(scope('another'), open);
    expect(listed()).toEqual([]);
  });

  it('is nothing until the server has said how the card ended', async () => {
    await fill();
    const answer = slow();
    await show(open);
    expect([listed(), hasUnsentComposerInput()]).toEqual([[], false]);
    await attach('typed');
    // A file is safe meanwhile.
    expect(hasUnsentComposerInput()).toBe(true);
    await answer(end('marked_done_in_inbox'));
    expect(listed()).toEqual([SENT, TYPED]);
    expect(questions).toHaveLength(1);
  });

  it('is not what the server said before the card opened again', async () => {
    await fill();
    const answer = slow();
    await show(open);
    await show(typed, sent, open);
    await answer(end('cleared_at_source'));
    server = has(...end('marked_done_in_inbox'));
    await show(open);
    expect(listed()).toEqual([SENT, TYPED]);
    await show(typed, sent, open);
    expect([listed(), box('typed'), words('sent')]).toEqual([[], ['Defer this', undefined], ['Take blue']]);
    server = has(...end('cleared_at_source'));
    await show(open);
    expect(listed()).toEqual([]);
  });

  it('is asked for once, and again after the connection was lost', async () => {
    const page = (connected: boolean) => on(() => root.render(<Inbox cards={[open]} connected={connected} />));
    await fill();
    server = has(...end('marked_done_in_inbox'));
    await page(true);
    await show(open);
    await write(typed, 'Defer this too');
    expect([questions, listed()]).toEqual([[['typed', 'sent']], [SENT, ['typed', 'Defer this too']]]);
    await page(false);
    expect(questions).toHaveLength(1);
    // Until the new answer is there the old one counts, also when there is none.
    server = noAnswer;
    await page(true);
    expect([questions.length, listed().length]).toEqual([2, 2]);
    await page(false);
    server = has(...end('cleared_at_source'));
    await page(true);
    expect([questions.length, listed()]).toEqual([3, []]);
  });

  it('has the title and the group that the card has now, and shows nothing of a hidden group', async () => {
    const scope = (...hidden: string[]) => ({
      workspaces: [], contextVisibility: { hiddenContextIds: hidden, hiddenWorkspaceIds: [], contexts: ['cedar', 'maple'].map((contextId) => ({ contextId, label: contextId, workspaceIds: [], hidden: hidden.includes(contextId) })) },
    }) as unknown as GroupScope;
    await fill();
    const moved = end('marked_done_in_inbox').map((one) => ({ ...one, groupId: 'cedar', sender: `Now ${one.id}` }));
    server = has(...moved);
    await showScoped(scope(), open);
    expect(notSent.map(({ title, group }) => [title, group]).sort()).toEqual([['Now sent', 'cedar'], ['Now typed', 'cedar']]);
    // The page knows at once, and the server names neither.
    server = () => Promise.resolve({ cards: [], gone: [] });
    await showScoped(scope('cedar'), open);
    expect([listed(), questions.length, hasUnsentComposerInput()]).toEqual([[], 2, false]);
    // The group is back, and the server cannot say.
    server = noAnswer;
    await showScoped(scope(), open);
    expect([listed(), questions.length]).toEqual([[SENT, TYPED], 3]);
    await showScoped(scope('cedar'), open);
    expect([listed(), questions.length]).toEqual([[], 4]);
    server = has(...moved);
    await showScoped(scope(), open);
    expect([listed(), questions.length]).toEqual([[SENT, TYPED], 5]);
  });

  it('shows nothing of a card that was filed into a hidden group since the page asked, not even until the new answer', async () => {
    const thread = (threadId: string, groupId: string) => ({ id: threadId, threadId, workspace: groupId, groupId });
    const scope = (hidden: string[], ...workstreams: object[]) => ({
      workspaces: [], workstreams, contextVisibility: { hiddenContextIds: hidden, hiddenWorkspaceIds: [], contexts: ['cedar', 'maple'].map((contextId) => ({ contextId, label: contextId, workspaceIds: [], hidden: hidden.includes(contextId) })) },
    }) as unknown as GroupScope;
    await fill();
    server = has(...end('marked_done_in_inbox').map((one) => ({ ...one, groupId: 'cedar' })));
    await showScoped(scope(['maple'], thread('two', 'cedar'), thread('one', 'cedar')), open);
    expect(listed()).toEqual([SENT, TYPED]);
    // The same cards again are no news, and neither is another order of the workstreams.
    await showScoped(scope(['maple'], thread('one', 'cedar'), thread('two', 'cedar')), open);
    expect([questions.length, listed().length]).toEqual([1, 2]);
    // With cards from the server the page asks again, and the list does not flicker meanwhile.
    const filed = end('marked_done_in_inbox').map((one) => ({ ...one, groupId: 'cedar' }));
    const same = slow();
    await showScoped(scope(['maple'], thread('one', 'cedar'), thread('two', 'cedar')), { ...open });
    expect([questions.length, listed().length]).toEqual([2, 2]);
    await showScoped(scope(['maple'], thread('one', 'cedar'), thread('two', 'cedar')), { ...open });
    expect([questions.length, listed().length]).toEqual([2, 2]);
    await same(filed);
    expect(listed()).toEqual([SENT, TYPED]);
    // The workstream leaves the snapshot with its group. The hidden groups are the same.
    const answer = slow();
    await showScoped(scope(['maple'], thread('one', 'cedar')), open);
    expect(listed()).toEqual([]);
    await answer(filed.slice(0, 1));
    expect([questions.length, listed()]).toEqual([3, [TYPED]]);
    // Nor when the server cannot say.
    server = noAnswer;
    await showScoped(scope(['maple']), open);
    expect([questions.length, listed()]).toEqual([4, []]);
    server = has(...filed);
    await showScoped(scope(['maple']), { ...open });
    expect([questions.length, listed()]).toEqual([5, [SENT, TYPED]]);
    // A card can also be filed there without a word of it on the page.
    server = has(filed[0]);
    await showScoped(scope(['maple']), { ...open });
    expect([questions.length, listed()]).toEqual([6, [TYPED]]);
    server = noAnswer;
    await showScoped(scope(['maple']), { ...open });
    expect([questions.length, listed()]).toEqual([7, []]);
    // With no group hidden the old answer counts until there is a new one, and new cards are no reason to ask.
    server = has(...filed);
    await showScoped(scope([]), open);
    slow();
    await showScoped(scope([], thread('one', 'cedar')), open);
    await showScoped(scope([], thread('one', 'cedar')), { ...open });
    expect([questions.length, listed()]).toEqual([9, [SENT, TYPED]]);
  });

  it('is all of it while an open card of the thread is there, when the agent asked again on a newer card', async () => {
    const [gone] = end('asked_again_later');
    const again = asks('again', 4, { threadId: 'one' });
    await fill();
    await stop(mail(typed, 'Take red'));
    await attach('typed');
    server = has(gone);
    // The same for a card that the page has and for one that it had to ask for.
    for (const mine of [[gone], []]) {
      await show(...mine, sent, open, again);
      expect([listed(), notSent[0].files, hasUnsentComposerInput(), box('again')]).toEqual([[['typed', 'Defer this\n\nTake red']], ['plan.pdf'], true, null]);
      await show(...mine, sent, open, closed(again, 'answered_in_t3', 8));
      expect([listed(), notSent[0].files, hasUnsentComposerInput()]).toEqual([[['typed', 'Take red']], [], false]);
      // A card that is put off is not open, and one of another thread is none of it.
      await show(...mine, sent, open, { ...again, status: 'snoozed' });
      expect(listed()).toEqual([['typed', 'Take red']]);
    }
    // The page can name the thread of this computer in two ways.
    const here = (one: InboxCard, threadId: string) => ({ ...one, threadId, metadata: { environment: { environmentId: 'desk', threadId: 'one', thisDevice: true } } }) as unknown as InboxCard;
    server = has(here(gone, 'desk:one'));
    await reload();
    await show(sent, open, here(again, 'one'));
    expect(listed()).toEqual([['typed', 'Defer this\n\nTake red']]);
  });

  it('checks a hundred long T3 form IDs in addresses that fit, keeping the drafts off Not sent', async () => {
    const forms = Array.from({ length: 100 }, (_, i) => {
      const prefix = `@studio/checkout-${i}/runtime-request:provider:`;
      const id = (prefix + 'agent:turn:action:'.repeat(20)).slice(0, 393) + ':12345678-1234-4567-89ab-123456789abc';
      return asks(id, 1);
    });
    for (const form of forms) await write(form, 'Blue');
    server = has(...forms.map((form) => closed(form, 'cleared_at_source')));
    await show(open);
    expect(questions.flat().sort()).toEqual(forms.map(({ id }) => id).sort());
    for (const ids of questions) {
      const url = '/api/cards/closed?' + new URLSearchParams(ids.map((id) => ['id', id]));
      expect(url.length).toBeLessThanOrEqual(8192);
    }
    expect(listed()).toEqual([]);
    expect(box(forms[0].id)).toEqual(['Blue', undefined]);
  });

  it('is nothing of what somebody types for a question of Flow, which is no card', async () => {
    await write(asks('flow:ask:ask-12', 1), 'Send a copy.');
    await show(open);
    expect(questions).toEqual([]);
    expect(listed()).toEqual([]);
    expect(box('flow:ask:ask-12')).toEqual(['Send a copy.', undefined]);
  });

  it('asks about more than a hundred cards in several questions', async () => {
    for (let one = 0; one < 101; one += 1) await write(asks(`card-${one}`, 1), 'Blue');
    server = has();
    await show(open);
    expect(questions.map(({ length }) => length)).toEqual([100, 1]);
    expect(listed()).toEqual([]);
  });

  it('is of one card just what was sent, and Delete takes nothing else', async () => {
    const gone = closed(typed, 'answered_in_t3');
    server = has(gone);
    await show(typed, open);
    await stop(mail(typed, 'Take blue'));
    await write(typed, 'And bold');
    await attach('typed');
    for (const cards of [[gone, open], [open]]) {
      await show(...cards);
      expect(notSent).toEqual([{ id: 'typed', group: 'ws-alpha', title: 'Alpha', text: 'Take blue', files: [], mayHaveArrived: false }]);
      let undo!: () => void;
      await on(() => { undo = deleteUnsent('typed', cards); });
      expect([notSent, box('typed'), getStagedCardAttachments('typed')?.files.length, words('typed')]).toEqual([[], ['And bold', undefined], 1, []]);
      await on(() => undo());
      expect([listed(), box('typed')]).toEqual([[['typed', 'Take blue']], ['And bold', undefined]]);
    }
  });

  it('stays in the browser for good, and stands in the box when the card opens again', async () => {
    await fill();
    await write(sent, 'And bold');
    await attach('typed');
    server = has(...end('cleared_at_source'));
    await show(...end('cleared_at_source'), open);
    for (const days of [1, 31, 400]) await showAt(Date.parse(at(5)) + days * 86_400_000, open);
    server = has();
    await reload();
    await show(open);
    expect([listed(), box('typed'), box('sent'), words('sent')]).toEqual([[SENT], ['Defer this', undefined], ['And bold', undefined], ['Take blue']]);
    await show(typed, sent, open);
    expect([box('typed'), getStagedCardAttachments('typed')?.files.length, hasUnsentComposerInput()]).toEqual([['Defer this', undefined], 1, true]);
  });

  it('holds no new version back for files on one row of a card that is over', async () => {
    await show(typed, open);
    await act(async () => setStagedCardAttachments('typed', { ask: askOf(typed), files: [new File(['x'], 'plan.pdf')], uploads: {}, lane: null }, { first: 1, shows: [1] }));
    expect(hasUnsentComposerInput()).toBe(true);
    await show(...end('cleared_at_source'), open);
    expect([listed(), hasUnsentComposerInput()]).toEqual([[], false]);
  });

  it('writes nothing into the words when a card closes, so another window loses nothing', async () => {
    await fill();
    const wrote = vi.spyOn(window.localStorage, 'setItem');
    server = has(...end('cleared_at_source'));
    await show(...end('cleared_at_source'), open);
    await show(open);
    await on(() => syncUnsentGroups(end('cleared_at_source')));
    expect(wrote).not.toHaveBeenCalled();
  });

  it('is right in a window that is behind, once that has heard of the card', async () => {
    await fill();
    await show(...end('cleared_at_source'), open);
    expect(listed()).toEqual([]);
    // Another window had the card open again, with new words, and the person pressed Done there.
    await on(() => window.localStorage.setItem(draftStorageKey('typed'), JSON.stringify({ note: 'Newer', rows: {}, askMessageId: null })));
    await stop(mail(sent, 'Take green'));
    server = has(...end('marked_done_in_inbox'));
    await show(open);
    expect(listed()).toEqual([['sent', 'Take blue\n\nTake green'], ['typed', 'Newer']]);
  });

  it('leaves out words that come to a card after it closed', async () => {
    await show(typed, open);
    const finish = noteSpeaking('typed');
    const gone = closed(typed, 'cleared_at_source');
    server = has(gone);
    await show(gone, open);
    await on(() => { appendVoiceTranscriptToStoredCardDraft('typed', null, 'Use blue', null, 'Alpha', 'ws-alpha'); finish(); });
    await show(open);
    expect([listed(), box('typed')]).toEqual([[], ['Use blue', undefined]]);
  });

  it('goes to no newer ask from a card that the page does not have', async () => {
    await write(first, 'Blue');
    await stop(mail(first, 'Take blue'));
    server = has(closed(first));
    await show(second);
    expect([listed(), box('first'), box('second')]).toEqual([[['first', 'Take blue']], ['Blue', undefined], null]);
  });

  it('is all of it on a card that is open and not on the page, such as on a machine that is off', async () => {
    await fill();
    server = has(typed, sent);
    await show(open);
    expect(listed()).toEqual([SENT, TYPED]);
  });

  it('holds a new version of the page back with a file, unless it is over with its card', async () => {
    await show(typed, sent, open);
    await attach('typed');
    const holds = async (...cards: InboxCard[]) => { await show(...cards); return hasUnsentComposerInput(); };
    expect(hasUnsentComposerInput()).toBe(true);
    for (const [note, isHeld] of [['cleared_at_source', false], ['answered_in_t3', false], ['marked_done_in_inbox', true]] as const) {
      server = has(...end(note));
      expect([await holds(...end(note), open), await holds(open), await holds(typed, sent, open)]).toEqual([isHeld, isHeld, true]);
    }
    server = has();
    expect(await holds(open)).toBe(false);
    // Another card still does.
    await attach('open');
    expect(hasUnsentComposerInput()).toBe(true);
    await on(() => setStagedCardAttachments('open', null));
    await reload();
    server = noAnswer;
    expect(await holds(open)).toBe(true);
  });

  it('holds it back with the name of a file that a reload lost, until the server has said that its card is over', async () => {
    window.sessionStorage.setItem('ci.staged.typed', JSON.stringify({ ask: null, lane: null, attachments: [{ name: 'plan.pdf', status: 'ready' }] }));
    const answer = slow();
    await show(open);
    expect(hasUnsentComposerInput()).toBe(true);
    await answer(end('cleared_at_source'));
    expect(hasUnsentComposerInput()).toBe(false);
  });

  it('holds it back with the files of a message as long as the list has that message', async () => {
    await show(sent, open);
    await stop(mail(sent, 'See the file', {}, [new File([''], 'plan.pdf')]));
    await show(...end('answered_in_t3').slice(1), open);
    expect([listed().length, hasUnsentComposerInput()]).toEqual([1, true]);
    server = has();
    await show(open);
    expect([listed().length, hasUnsentComposerInput()]).toEqual([1, true]);
    await show(...end('cleared_at_source').slice(1), open);
    expect([listed().length, hasUnsentComposerInput()]).toEqual([0, false]);
  });
});
