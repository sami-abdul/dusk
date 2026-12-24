import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { sentNote, useDraftActions } from '@/components/comms/useDraftActions';
import { CHECK_WAIT_MS, copyAfter, CopyHeld, copyDecision } from '@/components/comms/useLaterCheck';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api, ApiError } from '@/lib/api';
import { commsApi, type LaterCheck } from '@/lib/comms-api';
import { hasUnsentWork } from '@/lib/chunk-recovery';
import { endDraft, holdDraft, isDraftHeld, isSlideUnheard, readHolds } from '@/lib/comms-held-drafts';
import { rememberTyped, typedForDraft } from '@/lib/comms-typed';
import { clearAllScopedDrafts, sha256Hex } from '@/lib/draft-store';
import { draft, snapshotOf } from '@/lib/__tests__/comms-builders';
import { installBrowser, mount } from './harness';

const later: LaterCheck = { state: 'later', activity: { reason: 'user', messageId: 'later-1', excerpt: 'Wait, not Thursday.', at: null } };
let count = 0;
/** Each test gets a draft of its own, so nothing kept for one reaches the next. */
const newDraft = () => draft({ id: `draft-${(count += 1)}`, contact: 'Dana Reyes', threadId: `thread-${count}`, text: 'Hi Dana, Thursday works for us. We keep Friday free.' });

describe('a draft in the composer', () => {
  let writeText: Mock<(text: string) => Promise<void>>;
  let check: Mock<typeof commsApi.laterActivity>;
  let asked: Mock<typeof commsApi.laterAsked>;
  let confirm: Mock<typeof api.confirmComms>;

  beforeEach(() => {
    installBrowser();
    writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.spyOn(toast, 'success').mockReturnValue('ok');
    vi.spyOn(toast, 'error').mockReturnValue('error');
    vi.spyOn(toast, 'warning').mockReturnValue('warning');
    check = vi.spyOn(commsApi, 'laterActivity').mockResolvedValue({ state: 'clear' }) as unknown as typeof check;
    asked = vi.spyOn(commsApi, 'laterAsked').mockResolvedValue({}) as unknown as typeof asked;
    confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) }) as unknown as typeof confirm;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const open = async (item = newDraft()) => {
    const [onSnapshot, onConfirmed] = [vi.fn(), vi.fn()];
    const hook = await mount(() => useDraftActions({ item, stamp: '1', onSnapshot, onConfirmed }));
    return { item, onSnapshot, onConfirmed, ...hook };
  };
  const confirmation = (item: ReturnType<typeof newDraft>, more = {}) => expect.objectContaining({
    expectedBodyHash: sha256Hex(item.fullText), expectedContact: 'Dana Reyes', expectedChannel: 'WhatsApp', ...more,
  });

  it('copies the text on the screen once nothing came after it', async () => {
    const { now } = await open();
    await act(async () => now().setText('Hi Dana, Friday works.'));
    await act(() => now().copy());
    expect(writeText).toHaveBeenCalledWith('Hi Dana, Friday works.');
    expect(now().copied).toBe(true);
    expect(toast.success).toHaveBeenCalledWith('Draft copied', { description: 'Paste it into WhatsApp and send it yourself.' });
    // The clipboard holds the words from before the change
    await act(async () => now().setText('Hi Dana, Monday works.'));
    expect(now().copied).toBe(false);
  });

  it('asks before it copies a draft that something came after, and remembers the answer', async () => {
    check.mockResolvedValue(later);
    const { now, item } = await open();
    // A look alone does not tell the server that anybody was asked
    expect(asked).not.toHaveBeenCalled();
    await act(() => now().copy());
    expect(writeText).not.toHaveBeenCalled();
    expect(now().laterAsk).toEqual({ mode: 'copy', check: later });
    expect(asked.mock.calls).toEqual([[item.id]]);

    await act(async () => now().answerNo());
    expect(now().laterAsk).toBeNull();
    expect(writeText).not.toHaveBeenCalled();

    await act(() => now().copy());
    await act(async () => now().answerYes());
    expect(writeText).toHaveBeenCalledWith(item.fullText);
    // The same later message is not asked about again, neither by Copy nor by the server
    await act(() => now().copy());
    expect(writeText).toHaveBeenCalledTimes(2);
    await act(() => now().confirm());
    expect(confirm).toHaveBeenCalledWith(item.id, 'approved_sent', undefined, confirmation(item, { sendAnyway: 'later-1' }));
  });

  it('asks again when another message came after the one that was answered', async () => {
    check.mockResolvedValue(later);
    const { now, item, again } = await open();
    await act(() => now().copy());
    await act(async () => now().answerYes());
    check.mockResolvedValue({ state: 'later', activity: { ...later.activity, messageId: 'later-2' } });
    await again(() => useDraftActions({ item, stamp: '2', onSnapshot: vi.fn(), onConfirmed: vi.fn() }));
    await act(() => now().copy());
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(now().laterAsk).toMatchObject({ mode: 'copy', check: { activity: { messageId: 'later-2' } } });
  });

  it('asks before it copies a draft that is gone from T3, or that the agent knows as sent', async () => {
    for (const state of ['gone', 'sent'] as const) {
      check.mockResolvedValue({ state });
      const { now } = await open();
      await act(() => now().copy());
      expect(now().laterAsk, state).toEqual({ mode: 'copy', check: { state } });
    }
    expect(writeText).not.toHaveBeenCalled();
  });

  it('copies and says so when T3 cannot be read', async () => {
    check.mockRejectedValue(new ApiError('T3 is not running', 503));
    const { now } = await open();
    await act(() => now().copy());
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Draft copied', { description: expect.stringContaining('T3 could not be read') });
  });

  it('asks the same about a draft that the server does not have any more', async () => {
    check.mockRejectedValue(new ApiError('Comms item not found', 404));
    const { now } = await open();
    await act(() => now().copy());
    expect(now().laterAsk).toEqual({ mode: 'copy', check: { state: 'gone' } });
    expect(writeText).not.toHaveBeenCalled();
  });

  it('keeps the changes to a new draft when only the note for the one before is taken over', async () => {
    const before = newDraft();
    const item = { ...before, id: `${before.id}-new`, fullText: 'Hi Dana, Friday works.' };
    rememberTyped(before, { note: 'Mention the badges.' });
    const { now } = await open(item);
    await act(async () => now().setText('Hi Dana, Friday works for me.'));
    await act(async () => now().takeOlder());
    expect([now().text, now().note, now().older]).toEqual(['Hi Dana, Friday works for me.', 'Mention the badges.', null]);
    // The same after a reload
    const again = await open(item);
    expect([again.now().text, again.now().note]).toEqual(['Hi Dana, Friday works for me.', 'Mention the badges.']);
  });

  it('offers what was typed for a draft that goes away while this one is open', async () => {
    const before = newDraft();
    const item = { ...before, id: `${before.id}-new`, fullText: 'Hi Dana, Friday works.' };
    rememberTyped(before, { text: 'Hi Dana, Thursday, gladly.' });
    const using = (...ids: string[]) => () =>
      useDraftActions({ item, waiting: new Set(ids), stamp: '1', onSnapshot: vi.fn(), onConfirmed: vi.fn() });
    const { now, again } = await mount(using(before.id, item.id));
    expect(now().older).toBeNull();
    await again(using(item.id));
    expect(now().older).toEqual({ itemId: before.id, text: 'Hi Dana, Thursday, gladly.', note: null });
  });

  it('leaves the words of a copied draft alone until its end is known, also when the next one is confirmed', async () => {
    const before = newDraft();
    const next = () => ({ ...before, id: `${before.id}-${(count += 1)}`, fullText: 'Hi Dana, Friday works.' });
    rememberTyped(before, { text: 'Hi Dana, Thursday, gladly.' });
    holdDraft(before.id);
    const { now } = await open(next());
    expect(now().older).toBeNull();
    await act(() => now().confirm());
    expect(typedForDraft(before)?.text).toBe('Hi Dana, Thursday, gladly.');
    endDraft(before.id);
    expect((await open(next())).now().older?.text).toBe('Hi Dana, Thursday, gladly.');
  });

  it('waits three seconds for the answer and no longer', async () => {
    vi.useFakeTimers();
    check.mockReturnValue(new Promise(() => {}));
    const { now } = await open();
    let copied: Promise<void> | undefined;
    await act(async () => void (copied = now().copy()));
    await act(() => vi.advanceTimersByTimeAsync(CHECK_WAIT_MS - 50));
    expect(writeText).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(100));
    await act(async () => copied);
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  /** What the server answers when something came after the draft. */
  const question = () => Object.assign(new ApiError('Something came later', 409), { laterActivity: later.activity });

  it('is in the operator’s hands from Copy on, until the agent was told', async () => {
    const { now, item } = await open();
    expect(isDraftHeld(item.id)).toBe(false);
    await act(() => now().copy());
    expect(isDraftHeld(item.id)).toBe(true);
    confirm.mockRejectedValueOnce(new ApiError('T3 is not running', 503, true, true));
    await act(async () => void (await now().confirm().catch(() => undefined)));
    expect(isDraftHeld(item.id)).toBe(true);
    await act(() => now().confirm());
    expect(isDraftHeld(item.id)).toBe(false);
    // Sent without Copy, and the server asks first
    const other = await open();
    confirm.mockRejectedValueOnce(question());
    await act(async () => void (await other.now().confirm().catch(() => undefined)));
    await other.unmount();
    expect(isDraftHeld(other.item.id)).toBe(true);
  });

  it('keeps the page from reloading by itself while a draft is in the operator’s hands', async () => {
    for (const id of readHolds().keys()) endDraft(id);
    clearAllScopedDrafts();
    const { now, item } = await open();
    expect(hasUnsentWork()).toBe(false);
    await act(() => now().copy());
    expect(hasUnsentWork()).toBe(true);
    endDraft(item.id);
    expect(hasUnsentWork()).toBe(false);
  });

  it('waits for the end of a slide only while one has no answer', async () => {
    const { now, item } = await open();
    const slide = async (error: Error) => {
      confirm.mockRejectedValueOnce(error);
      await act(async () => void (await now().confirm().catch(() => undefined)));
      return isSlideUnheard(item.id);
    };
    const [refused, lost] = [new ApiError('T3 is not running', 503, true, true), new TypeError('Failed to fetch')];
    expect([await slide(refused), await slide(new ApiError('Excluded', 403)), await slide(question())]).toEqual([false, false, false]);
    // What the server refuses now says nothing of the slide before it
    expect([await slide(lost), await slide(refused), await slide(new ApiError('Sent already?', 409))]).toEqual([true, true, true]);
  });

  it('is held while Copy asks T3 and while its question is open, and let go when nothing was copied', async () => {
    let answer!: (value: LaterCheck) => void;
    check.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { now, item, unmount } = await open();
    let copying!: Promise<void>;
    await act(async () => void (copying = now().copy()));
    expect([now().copying, isDraftHeld(item.id)]).toEqual([true, true]);
    await act(async () => {
      answer(later);
      await copying;
    });
    expect([now().laterAsk?.mode, isDraftHeld(item.id)]).toEqual(['copy', true]);
    await act(async () => now().answerNo());
    expect(isDraftHeld(item.id)).toBe(false);
    // Whoever walks on with the question open has copied nothing either
    await act(() => now().copy());
    expect(isDraftHeld(item.id)).toBe(true);
    await unmount();
    expect(isDraftHeld(item.id)).toBe(false);
  });

  it('is held when the browser refuses to copy, because then it is copied by hand', async () => {
    const { now, item, unmount } = await open();
    writeText.mockRejectedValueOnce(new Error('Not allowed'));
    await act(() => now().copy());
    expect(toast.error).toHaveBeenCalledWith('Could not copy', { description: 'Select the text of the draft and copy it by hand.' });
    expect(now().copied).toBe(false);
    // Also once they look at somebody else
    await unmount();
    expect(isDraftHeld(item.id)).toBe(true);
    // Nobody copies by hand what is no longer on the screen
    let refuse!: (error: Error) => void;
    writeText.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
    const left = await open();
    let copying!: Promise<void>;
    await act(async () => void (copying = left.now().copy()));
    await left.unmount();
    refuse(new Error('Not allowed'));
    await copying;
    expect(toast.error).toHaveBeenLastCalledWith('Could not copy', { description: 'Open the draft for Dana Reyes and press Copy again.' });
    expect(isDraftHeld(left.item.id)).toBe(false);
  });

  it('stays in the operator’s hands when they walk away and come back', async () => {
    const { now, item, unmount } = await open();
    await act(() => now().copy());
    await unmount();
    const back = await open(item);
    check.mockResolvedValue(later);
    await back.again(() => useDraftActions({ item, stamp: '2', onSnapshot: vi.fn(), onConfirmed: vi.fn() }));
    await act(() => back.now().copy());
    expect(back.now().laterAsk?.mode).toBe('copy');
    await act(async () => back.now().answerNo());
    expect(isDraftHeld(item.id)).toBe(true);
  });

  it('is held by a change request only while that runs or asks', async () => {
    let answer!: (value: Awaited<ReturnType<typeof api.confirmComms>>) => void;
    confirm.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { now, item } = await open();
    await act(async () => void now().requestRevision('Shorter, please.'));
    expect(isDraftHeld(item.id)).toBe(true);
    await act(async () => answer({ ok: true, snapshot: snapshotOf([]) }));
    expect(isDraftHeld(item.id)).toBe(false);

    confirm.mockRejectedValue(question());
    await act(() => now().requestRevision('Shorter, please.'));
    expect([now().laterAsk?.mode, isDraftHeld(item.id)]).toEqual(['revise', true]);
    await act(async () => now().answerNo());
    expect(isDraftHeld(item.id)).toBe(false);

    confirm.mockRejectedValue(new ApiError('T3 is not running', 503, true, true));
    await act(() => now().requestRevision('Shorter, please.'));
    expect(isDraftHeld(item.id)).toBe(false);
    // Copied before, so it may be with the person all the same
    await act(() => now().copy());
    await act(() => now().requestRevision('Shorter, please.'));
    expect(isDraftHeld(item.id)).toBe(true);
    // Until the agent has the note, and changes it
    confirm.mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    await act(() => now().requestRevision('Shorter, please.'));
    expect(isDraftHeld(item.id)).toBe(false);
  });

  it('says it in a note when a question comes up after the operator walked on', async () => {
    let fail!: (error: Error) => void;
    const pending = () => new Promise<never>((_, reject) => (fail = reject));
    const { now, unmount } = await open();
    confirm.mockReturnValueOnce(pending());
    let running!: Promise<unknown>;
    await act(async () => void (running = now().confirm().catch(now().showConfirmError)));
    await unmount();
    fail(question());
    await running;
    expect(toast.warning).toHaveBeenLastCalledWith('Not confirmed yet for Dana Reyes', { description: expect.any(String) });

    const other = await open();
    confirm.mockReturnValueOnce(pending());
    await act(async () => void (running = other.now().requestRevision('Shorter, please.')));
    await other.unmount();
    fail(question());
    await running;
    expect(toast.warning).toHaveBeenLastCalledWith('Your note did not go out yet', { description: expect.any(String) });
    expect(isDraftHeld(other.item.id)).toBe(false);

    let answer!: (value: LaterCheck) => void;
    check.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const third = await open();
    await act(async () => void (running = third.now().copy()));
    await third.unmount();
    answer(later);
    await running;
    expect(toast.warning).toHaveBeenLastCalledWith('Not copied yet', { description: expect.any(String) });
    // Nobody saw the question, so the server does not give them time for it
    expect([asked.mock.calls, writeText.mock.calls, isDraftHeld(third.item.id)]).toEqual([[], [], false]);
  });

  it('says after a confirmation which draft it was', async () => {
    const { now, item, onConfirmed } = await open();
    await act(() => now().confirm());
    expect(toast.success).toHaveBeenCalledWith('Marked sent for Dana Reyes', { description: '“Hi Dana, Thursday works for us. We keep Friday free.” The agent was told.' });
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(item.id, 'approved_sent', undefined, confirmation(item));
    expect(sentNote(item, 'Sent message to Dana: “Hi Dana, Thursday”')).toBe('The agent got: Sent message to Dana: “Hi Dana, Thursday”');
    expect(sentNote({ ...item, threadId: null, fullText: `${'word '.repeat(40)}end` }, null)).toMatch(/^“word .*…”$/);
  });

  it('tells the agent once, however often it is asked to at the same time', async () => {
    let answer!: (value: Awaited<ReturnType<typeof api.confirmComms>>) => void;
    confirm.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { now, onConfirmed } = await open();
    await act(async () => {
      void now().confirm();
      void now().confirm();
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onConfirmed).not.toHaveBeenCalled();
    await act(async () => answer({ ok: true, snapshot: snapshotOf([]) }));
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('repeats an unsure confirmation under the same request ID, and moves on to nobody meanwhile', async () => {
    confirm.mockRejectedValueOnce(new ApiError('No answer', 504, true, false, true));
    const { now, item, onConfirmed } = await open();
    await act(async () => void (await now().confirm().catch(() => undefined)));
    expect(now().uncertainConfirm).toBe(true);
    expect(onConfirmed).not.toHaveBeenCalled();
    await act(() => now().retryConfirm());
    const [first, second] = confirm.mock.calls.map((call) => call[3]!);
    expect(second.clientRequestId).toBe(first!.clientRequestId);
    expect(second).toMatchObject({ confirmNotDelivered: true, expectedBodyHash: sha256Hex(item.fullText) });
    expect(now().uncertainConfirm).toBe(false);
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });

  it('shows the question of the server in place of a send, and sends after a yes', async () => {
    confirm.mockRejectedValueOnce(question());
    const { now, item, onConfirmed } = await open();
    await act(async () => void (await now().confirm().catch(now().showConfirmError)));
    expect(now().laterAsk).toMatchObject({ mode: 'send', activity: { messageId: 'later-1' } });
    expect(toast.warning).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();
    await act(async () => now().answerYes());
    expect(confirm).toHaveBeenLastCalledWith(item.id, 'approved_sent', undefined, confirmation(item, { sendAnyway: 'later-1' }));
    expect(onConfirmed).toHaveBeenCalledTimes(1);
  });
});

describe('what Copy does with an answer', () => {
  it('copies, copies unchecked, or asks', () => {
    expect([{ state: 'clear' } as const, { state: 'unknown' } as const, later, { state: 'gone' } as const, { state: 'sent' } as const].map(copyDecision))
      .toEqual(['copy', 'copy_unchecked', 'ask', 'ask', 'ask']);
  });

  it('puts nothing on the clipboard when it has to ask, also in a browser that takes a promise', async () => {
    vi.stubGlobal('ClipboardItem', class {
      constructor(readonly parts: Record<string, Promise<Blob>>) {}
    });
    const texts: string[] = [];
    const clipboard = {
      writeText: vi.fn(async () => {}),
      write: vi.fn(async (items: { parts: Record<string, Promise<Blob>> }[]) => {
        texts.push(await (await items[0]!.parts['text/plain']!).text());
      }) as unknown as Clipboard['write'],
    };
    await expect(copyAfter('Hello', Promise.resolve(later), clipboard)).rejects.toBeInstanceOf(CopyHeld);
    expect([texts, clipboard.writeText.mock.calls]).toEqual([[], []]);
    expect(await copyAfter('Hello', Promise.resolve({ state: 'clear' }), clipboard)).toBe('copy');
    expect(texts).toEqual(['Hello']);
    vi.unstubAllGlobals();
  });
});
