import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupOf } from '@dusk/shared/groups';
import { card, installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { emptyDraft, groupIn, type DecisionDraft } from '@/components/decision/logic';
import { changeDraft } from '@/components/decision/useDecisionDraft';
import { askedOn } from '@/lib/card-request';
import { noteSpeaking } from '@/lib/dictation';
import {
  appendVoiceTranscriptToStoredCardDraft, clearAllScopedDrafts, draftStorageKey, fileKey, getStagedCardAttachments, hasUnsentComposerInput, readCardDraft,
  setStagedCardAttachments, updateStagedUpload,
} from '@/lib/draft-store';
import { askOf, change, nextOf, outgoing, send, sendAgain, subscribeOutgoing, take, type Outgoing } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { nextAskOf } from '../card-actions';
import { deleteUnsent, leftBehind, syncUnsentGroups, unsentOn, useFollowAsks, useKeptEnds, useNotSent, type GroupScope, type NotSentCard } from '../unsent';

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
/** The part of the Inbox that looks after what was written. `served` are the server's cards, where the page still shows other ones. */
function Inbox({ cards, served = cards, nowMs = Date.parse(at(10)), scope }: { cards: InboxCard[]; served?: InboxCard[]; nowMs?: number; scope?: GroupScope }) {
  useKeptEnds(served, cards);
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
    // Nor does any of it come back once newer closed cards took their place, also after a reload.
    await show(open);
    expect(listed()).toEqual(left);
    await on(() => root.render(null));
    await show(open);
    expect(listed()).toEqual(left);
  });

  it('is all of it when this browser never saw how the card ended', async () => {
    await fill();
    await show(open);
    expect(listed()).toEqual([SENT, TYPED]);
  });

  it('leaves the words in the box of a card that opens again, and lists them when the person then puts it away', async () => {
    await fill();
    await show(...end('cleared_at_source'), open);
    await show(open);
    await show(typed, sent, open);
    expect([listed(), box('typed'), words('sent')]).toEqual([[], ['Defer this', undefined], ['Take blue']]);
    await show(...end('marked_done_in_inbox'), open);
    await show(open);
    expect(listed()).toEqual([SENT, TYPED]);
  });

  it('is of one card just what was sent, and Delete takes nothing else', async () => {
    await show(typed, open);
    await stop(mail(typed, 'Take blue'));
    await write(typed, 'And bold');
    await on(() => setStagedCardAttachments('typed', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    await show(closed(typed, 'answered_in_t3'), open);
    expect(notSent).toEqual([{ id: 'typed', group: 'ws-alpha', title: 'Alpha', text: 'Take blue', files: [], mayHaveArrived: false }]);
    let undo!: () => void;
    await on(() => { undo = deleteUnsent('typed', [closed(typed, 'answered_in_t3'), open]); });
    expect([notSent, box('typed'), getStagedCardAttachments('typed')?.files.length, words('typed')]).toEqual([[], ['And bold', undefined], 1, []]);
    await on(() => undo());
    expect([listed(), box('typed')]).toEqual([[['typed', 'Take blue']], ['And bold', undefined]]);
  });

  it('is noted as over while another view is open, and not while the words wait to go to a newer ask', async () => {
    await write(first, 'Blue');
    await on(() => syncUnsentGroups([closed(first, 'cleared_at_source')]));
    await show(open);
    expect(notSent).toEqual([]);
    await on(() => syncUnsentGroups([closed(first), second]));
    await show(open);
    expect(listed()).toEqual([['first', 'Blue']]);
  });

  it('stays in the browser for good, and stands in the box when the card opens again', async () => {
    await fill();
    await write(sent, 'And bold');
    await on(() => setStagedCardAttachments('typed', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    await show(...end('cleared_at_source'), open);
    for (const days of [1, 31, 400]) await showAt(Date.parse(at(5)) + days * 86_400_000, open);
    expect([listed(), box('typed'), box('sent'), words('sent')]).toEqual([[], ['Defer this', undefined], ['And bold', undefined], ['Take blue']]);
    await show(typed, sent, open);
    expect([box('typed'), getStagedCardAttachments('typed')?.files.length, hasUnsentComposerInput()]).toEqual([['Defer this', undefined], 1, true]);
    await show(open);
    expect(listed()).toEqual([['sent', 'And bold\n\nTake blue'], TYPED]);
  });

  it('is what came after an end, whichever window wrote it, and not what was there before', async () => {
    await fill();
    await show(...end('cleared_at_source'), open);
    await show(open);
    expect(listed()).toEqual([]);
    // Another window had the card open again, with new words. This one never saw that.
    await on(() => window.localStorage.setItem(draftStorageKey('typed'), JSON.stringify({ note: 'Newer', rows: {}, askMessageId: null })));
    let green!: string;
    await on(() => { green = mail(sent, 'Take green'); });
    await stop(green);
    expect(listed()).toEqual([['sent', 'Take green'], ['typed', 'Newer']]);
    // Delete takes what the list shows.
    await on(() => deleteUnsent('sent', [open]));
    expect([listed(), words('sent')]).toEqual([[['typed', 'Newer']], ['Take blue']]);
    // The older one waits as well once the person sends it again.
    await on(() => sendAgain(outgoing()[0].id));
    await stop(outgoing()[0].id);
    expect(listed()).toEqual([['sent', 'Take blue'], ['typed', 'Newer']]);
  });

  it('is not changed by a window that has an older state of the card', async () => {
    const seen = (cards: InboxCard[], minute: number) => cards.map((one) => ({ ...one, updatedAt: at(minute) }));
    await fill();
    await show(...seen([typed, sent], 3), open);
    await show(...seen(end('cleared_at_source'), 5), open);
    // It still has the cards open.
    await on(() => syncUnsentGroups(seen([typed, sent], 3)));
    await show(open);
    expect(listed()).toEqual([]);
    await show(...seen([typed, sent], 7), open);
    await write(typed, 'Newer');
    let green!: string;
    await on(() => { green = mail(sent, 'Take green'); });
    await stop(green);
    await show(...seen(end('marked_done_in_inbox'), 8), open);
    // It still has them closed as before.
    await on(() => syncUnsentGroups(seen(end('cleared_at_source'), 5)));
    await show(open);
    expect(listed()).toEqual([['sent', 'Take blue\n\nTake green'], ['typed', 'Newer']]);
  });

  it('follows what another window saw of a card that this one does not have', async () => {
    await fill();
    await show(open);
    expect(listed()).toEqual([SENT, TYPED]);
    await on(() => syncUnsentGroups(end('answered_in_t3')));
    expect(listed()).toEqual([SENT]);
  });

  it('leaves out words that come to a card after it closed', async () => {
    await show(typed, open);
    const finish = noteSpeaking('typed');
    await show(closed(typed, 'cleared_at_source'), open);
    await on(() => { appendVoiceTranscriptToStoredCardDraft('typed', null, 'Use blue', null, 'Alpha', 'ws-alpha'); finish(); });
    await show(open);
    expect([listed(), box('typed')]).toEqual([[], ['Use blue', undefined]]);
  });

  it('knows the end of a card that the page keeps open for the person', async () => {
    const page = (cards: InboxCard[], served: InboxCard[]) => on(() => root.render(<Inbox cards={cards} served={served} />));
    await show(typed, open);
    await write(typed, 'Defer');
    const gone = closed(typed, 'answered_in_t3');
    await page([typed, open], [gone, open]);
    await write(typed, 'Defer this');
    await on(() => setStagedCardAttachments('typed', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    // Its file is in use here, also when another window has long let go of the card.
    expect([listed(), hasUnsentComposerInput()]).toEqual([[], true]);
    await on(() => syncUnsentGroups([gone, open]));
    expect(hasUnsentComposerInput()).toBe(true);
    // Newer closed cards push it out of the server's list, and then the person is done with it.
    await page([typed, open], [open]);
    expect([listed(), hasUnsentComposerInput()]).toEqual([[], true]);
    await show(open);
    expect([listed(), hasUnsentComposerInput(), box('typed')]).toEqual([[], false, ['Defer this', undefined]]);
  });

  it('holds no new version back with the name of a file that a reload lost, unless its card is open', async () => {
    await show(typed, open);
    const end = { as: 'at_source', at: at(5) };
    // The page after a reload has read nothing of it yet.
    window.sessionStorage.setItem('ci.staged.typed', JSON.stringify({ ask: null, lane: null, attachments: [{ name: 'plan.pdf', status: 'ready' }], end }));
    expect(hasUnsentComposerInput()).toBe(true);
    await show(open);
    expect(hasUnsentComposerInput()).toBe(false);
    window.sessionStorage.setItem('ci.staged.typed', JSON.stringify({ ask: null, lane: null, attachments: [], end: { as: 'yesterday', at: 1 } }));
    expect(hasUnsentComposerInput()).toBe(true);
  });

  it('holds no new version of the page back with files that left it', async () => {
    const attach = (id: string) => on(() => setStagedCardAttachments(id, { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    await show(typed, sent, open);
    await attach('typed');
    expect(hasUnsentComposerInput()).toBe(true);
    await show(...end('cleared_at_source'), open);
    expect(hasUnsentComposerInput()).toBe(false);
    await show(open);
    expect(hasUnsentComposerInput()).toBe(false);
    // Another card still does, and so does this one once it is open again.
    await attach('open');
    expect(hasUnsentComposerInput()).toBe(true);
    await on(() => setStagedCardAttachments('open', null));
    await show(typed, sent, open);
    expect(hasUnsentComposerInput()).toBe(true);
    await show(...end('marked_done_in_inbox'), open);
    expect(hasUnsentComposerInput()).toBe(true);
  });

  it('holds it back with a file on a card that opened again after what it held was gone', async () => {
    await show(typed, open);
    await write(typed, 'Defer this');
    await show(closed(typed, 'cleared_at_source'), open);
    await on(() => deleteUnsent('typed'));
    await show(typed, open);
    // No newer list of cards comes between this and the look.
    await on(() => setStagedCardAttachments('typed', { ask: null, files: [new File([''], 'plan.pdf')], uploads: {}, lane: null }));
    expect(hasUnsentComposerInput()).toBe(true);
  });

  it('is not held back by the note of an end that the browser has no room for', async () => {
    await show(typed, open);
    await write(typed, 'Defer this');
    const set = window.localStorage.setItem.bind(window.localStorage);
    const full = vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
      if (value.includes('at_source')) throw new Error('full');
      set(key, value);
    });
    await show(closed(typed, 'cleared_at_source'), open);
    full.mockRestore();
    expect([hasUnsentComposerInput(), listed()]).toEqual([false, []]);
  });

  it('holds it back with the files of a message as long as the list has that message', async () => {
    await show(sent, open);
    await stop(mail(sent, 'See the file', {}, [new File([''], 'plan.pdf')]));
    await show(...end('answered_in_t3').slice(1), open);
    expect([listed().length, hasUnsentComposerInput()]).toEqual([1, true]);
    await show(...end('cleared_at_source').slice(1), open);
    expect([listed().length, hasUnsentComposerInput()]).toEqual([0, false]);
  });
});
