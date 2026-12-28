import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ComposerField } from '@/components/comms/ComposerFrame';
import { ReplyComposer, type ReplyComposerProps } from '@/components/comms/ReplyComposer';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { settleReplies } from '@/lib/comms-begun-replies';
import { isTakenBack, keepSentWords, lockReply, pruneReplyLocks, readReplyLock, readSentWords, unlockReply } from '@/lib/comms-reply-lock';
import { followReplies, openConversationsWith, takeBack } from '@/lib/comms-sending';
import { isReplyByAgent, markReplyByAgent, readReply, writeReply } from '@/lib/comms-typed';
import { sha256Hex } from '@/lib/draft-store';
import type { CommsItem, OutgoingReply } from '@/lib/types';
import { ago, chat, NOW, snapshotOf } from '@/lib/__tests__/comms-builders';
import { find, installBrowser, mount, press, withData, wordsOf } from './harness';

const WORDS = 'Looks good to me.';
let count = 0;
const asked = (connectorId: 'slack' | 'missive' | 'outlook-zoho' | 'zoho-mail' = 'slack') =>
  chat({
    id: `asked-${(count += 1)}`,
    contact: 'Mira Holt',
    channel: connectorId === 'slack' ? 'Slack' : connectorId === 'missive' ? 'Missive' : connectorId === 'zoho-mail' ? 'Email' : 'Outlook',
    lines: [[30, 'them', 'Can you look at the sketch?']],
    linkedReply: { connectorId, generation: 1, recipient: connectorId === 'slack' ? 'D1' : 'mira@studio.example', subject: 'Sketch', from: 'you@studio.example' },
  });
/** The conversation as the server knows it once it has a reply. */
const withReply = (item: CommsItem, reply: Partial<OutgoingReply> & Pick<OutgoingReply, 'state'>): CommsItem => ({
  ...item,
  linkedReply: { ...item.linkedReply!, outgoing: { id: `reply-${item.id}`, text: WORDS, at: ago(1), goesAt: ago(1), ...reply } },
});

describe('a reply in a linked account', () => {
  let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
  /** What the server answers to the press, and to Undo. */
  let answer: () => Promise<Response>;
  let fate: () => Promise<Response>;
  let opened: string[];
  let isTouch: boolean;
  let stopFollowing: (() => void) | null = null;
  let mounted: Array<{ unmount: () => Promise<void> }> = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const noAnswer = async (): Promise<Response> => { throw new TypeError('Failed to fetch'); };
  const requests = (end: string) => fetchMock.mock.calls.filter(([url]) => url.endsWith(end)).map(([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>);
  const sends = () => requests('/send');
  const undos = () => requests('/send/undo');

  beforeEach(() => {
    installBrowser();
    isTouch = false;
    const { matchMedia } = window;
    window.matchMedia = ((query: string) => (query === '(pointer: coarse)' ? { ...matchMedia(query), matches: isTouch } : matchMedia(query))) as typeof window.matchMedia;
    answer = async () => json({ allowed: true, taken: true });
    fate = async () => json({ fate: 'undone' });
    fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/confirm-token') ? json({ confirmationToken: 'token-1' }) : url.endsWith('/undo') ? fate() : answer());
    vi.stubGlobal('fetch', fetchMock);
    for (const kind of ['success', 'error', 'warning', 'dismiss'] as const) vi.spyOn(toast, kind).mockReturnValue(kind);
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf([]));
    opened = [];
    openConversationsWith((id) => void opened.push(id));
  });
  afterEach(async () => {
    stopFollowing?.();
    stopFollowing = null;
    for (const view of mounted.splice(0)) await view.unmount();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = async (item = asked(), more: Partial<ReplyComposerProps> = {}) => {
    const props = {
      item, answering: null, offline: false, nowMs: NOW, onSnapshot: vi.fn(), onTaken: vi.fn(), onSent: vi.fn(), onUnsaved: vi.fn(), ...more,
    };
    const hook = await mount(() => ReplyComposer(props));
    mounted.push(hook);
    /** A new state from the server. */
    const follow = async (next: CommsItem) => {
      props.item = next;
      await hook.again(() => ReplyComposer(props));
      await act(async () => {
        stopFollowing = followReplies([next]);
      });
    };
    return { ...props, ...hook, follow };
  };
  type View = Awaited<ReturnType<typeof open>>;
  const field = (view: View) => find(view.now(), (_, kind) => kind === ComposerField);
  const frame = (view: View) => find(view.now(), (props) => props['data-linked-reply'] !== undefined)!;
  const chip = (view: View) => (frame(view).chip as { label: string }).label;
  const button = (view: View, name: string) => withData(view.now(), name);
  const type = (view: View, text = WORDS) => press(field(view), 'onChange', { target: { value: text } });
  const key = async (view: View, more: Record<string, unknown> = {}) => {
    const event = { key: 'Enter', nativeEvent: { isComposing: false }, preventDefault: vi.fn(), ...more };
    await press(field(view), 'onKeyDown', event);
    return event.preventDefault.mock.calls.length > 0;
  };
  /** Writes a reply and presses Enter. */
  const send = async (view: View, text = WORDS) => {
    await type(view, text);
    await key(view);
  };
  const lastToast = () => vi.mocked(toast.warning).mock.calls.at(-1)?.[0];

  it('goes out with one press of Enter, and its words stay until the page shows it', async () => {
    const view = await open();
    await type(view);
    expect(await key(view)).toBe(true);
    expect(sends()).toEqual([expect.objectContaining({
      commsId: view.item.id, body: WORDS, recipient: 'D1', confirmationToken: 'token-1', humanConfirmed: true, initiator: 'human', replyId: expect.stringMatching(/^[0-9a-f]{32}$/),
    })]);
    expect(view.onTaken).toHaveBeenCalledTimes(1);
    expect(field(view)).toBeNull();
    expect(chip(view)).toBe('Sending');
    expect(view.onUnsaved).toHaveBeenLastCalledWith(false);
    expect(readReply(view.item)).toBe('');
    expect(readSentWords(view.item.id)).toMatchObject({ id: sends()[0].replyId, text: WORDS });

    await view.follow(withReply(view.item, { id: sends()[0].replyId as string, state: 'waiting' }));
    expect(readReply(view.item)).toBe('');
    expect(readSentWords(view.item.id)).toBeNull();
    expect(readReplyLock(view.item.id)).toBeNull();
    expect(chip(view)).toBe('Sending');
    expect(undos()).toEqual([]);
  });

  it('says so when only the first lines of a mail are here, and can be written all the same', async () => {
    const whole = asked('zoho-mail');
    const view = await open({ ...whole, linkedReply: { ...whole.linkedReply!, firstLines: true } });
    expect(wordsOf(withData(view.now(), 'data-first-lines')!.children)).toMatch(/only the first lines.*in Zoho/);
    expect(withData((await open(whole)).now(), 'data-first-lines')).toBeNull();
    await send(view);
    expect(sends()).toEqual([expect.objectContaining({ recipient: 'mira@studio.example', body: WORDS })]);
  });

  it('goes out with one press of the button too', async () => {
    const view = await open();
    expect(button(view, 'data-send-reply')!.disabled).toBe(true);
    await type(view);
    expect(wordsOf(button(view, 'data-send-reply')!.children)).toBe('Send');
    await press(button(view, 'data-send-reply'));
    expect(sends()).toHaveLength(1);
  });

  it('goes out once however often Enter is pressed', async () => {
    let arrive = (_: Response) => {};
    answer = () => new Promise((resolve) => (arrive = resolve));
    const view = await open();
    await type(view);
    const onKeyDown = field(view)!.onKeyDown as (event: unknown) => void;
    const event = { key: 'Enter', nativeEvent: { isComposing: false }, preventDefault: vi.fn() };
    await act(async () => {
      onKeyDown(event);
      onKeyDown(event);
    });
    expect(field(view)!.disabled).toBe(true);
    await key(view);
    await act(async () => arrive(json({ taken: true })));
    expect(sends()).toHaveLength(1);
    // Held down, it reaches the conversation that opens next, and types nothing there either
    const next = await open();
    await type(next, 'Not ready yet');
    expect(await key(next, { repeat: true })).toBe(true);
    expect(sends()).toHaveLength(1);
    expect(await key(next, { repeat: true, shiftKey: true })).toBe(false);
  });

  it('leaves Enter to a new line with Shift, with Alt, while a word is composed, and on a phone', async () => {
    const view = await open();
    await type(view);
    expect(await key(view, { shiftKey: true })).toBe(false);
    expect(await key(view, { altKey: true })).toBe(false);
    expect(await key(view, { altKey: true, ctrlKey: true })).toBe(false);
    expect(await key(view, { nativeEvent: { isComposing: true } })).toBe(false);
    expect(await key(view, { keyCode: 229 })).toBe(false);
    expect(await key(view, { nativeEvent: { isComposing: false, keyCode: 229 } })).toBe(false);
    isTouch = true;
    const phone = await open();
    await type(phone);
    expect(await key(phone)).toBe(false);
    expect(field(phone)!.enterKeyHint).toBeUndefined();
    expect(sends()).toEqual([]);
    await press(button(phone, 'data-send-reply'));
    expect(sends()).toHaveLength(1);
  });

  it('sends nothing without words, with too many, or while nobody answers', async () => {
    const view = await open();
    await key(view);
    await type(view, 'x'.repeat(4001));
    await key(view);
    const offline = await open(view.item, { offline: true });
    await type(offline);
    await key(offline);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(field(offline)!.value).toBe(WORDS);
  });

  it('comes back into the box with Undo, from the notice and from the conversation', async () => {
    const said = vi.fn();
    vi.spyOn(toast, 'success').mockImplementation(said);
    for (const from of ['notice', 'frame']) {
      const view = await open();
      await send(view);
      const { replyId } = sends().at(-1)!;
      await view.follow(withReply(view.item, { id: replyId as string, state: 'waiting' }));
      if (from === 'frame') await press(button(view, 'data-undo-reply'));
      else await act(async () => void (await takeBack(view.item, replyId as string)));
      expect(undos().at(-1)).toEqual({ commsId: view.item.id, replyId });
      await view.follow(view.item);
      expect(field(view)!.value, from).toBe(WORDS);
      expect(readReplyLock(view.item.id)).toBeNull();
      expect(opened.at(-1)).toBe(view.item.id);
    }
    expect(said).not.toHaveBeenCalled();
  });

  it('says so when it is too late for Undo, and offers the words no more', async () => {
    fate = async () => json({ fate: 'sent' });
    const view = await open();
    await send(view);
    await press(button(view, 'data-undo-reply'));
    expect(lastToast()).toBe('It went out already');
    expect(readReply(view.item)).toBe('');
    expect(opened).toEqual([]);
  });

  it('leaves what another window has typed for the same message', async () => {
    const view = await open();
    const replyId = `reply-${view.item.id}`;
    writeReply(view.item, 'And one more thing.');
    await act(async () => void lockReply(view.item.id, undefined, { replyId, step: 'taken' }));
    await view.follow(withReply(view.item, { state: 'waiting' }));
    expect([chip(view), readReply(view.item), readReplyLock(view.item.id)]).toEqual(['Sending', 'And one more thing.', null]);
    fate = async () => json({ fate: 'going' });
    await press(button(view, 'data-undo-reply'));
    expect(readReply(view.item)).toBe('And one more thing.');
    // Once more after an Undo without an answer
    fate = noAnswer;
    await press(button(view, 'data-undo-reply'));
    expect([chip(view), button(view, 'data-undo-reply')!.disabled]).toEqual(['Taking it back', true]);
    fate = async () => json({ fate: 'undone', text: WORDS });
    await view.follow(withReply(view.item, { state: 'waiting' }));
    expect(readReply(view.item)).toBe(`${WORDS}\n\nAnd one more thing.`);
  });

  it('keeps what was typed beside a reply that came back, names what it replaces, and keeps it on refusal', async () => {
    const view = await open();
    const oldId = `kept-${view.item.id}`;
    writeReply(view.item, 'And one more thing.');
    await view.follow(withReply(view.item, { id: oldId, state: 'back', why: 'x' }));
    answer = async () => json({ error: 'Someone wrote since' }, 409);
    await press(button(view, 'data-send-again'));
    expect(sends()).toEqual([expect.objectContaining({ body: WORDS, replaces: oldId })]);
    expect(readReply(view.item)).toBe('And one more thing.');
    answer = async () => json({ allowed: true, taken: true });
    await press(button(view, 'data-send-again'));
    expect(sends().at(-1)).toEqual(expect.objectContaining({ body: WORDS, replaces: oldId }));
    await view.follow(withReply(view.item, { id: sends().at(-1)!.replyId as string, state: 'waiting' }));
    expect(readReply(view.item)).toBe('And one more thing.');
  });

  it('takes nothing out of the box of a window that did not send it, and says when a retried Undo was too late', async () => {
    fate = async () => json({ fate: 'sent' });
    const view = await open();
    await type(view, 'Words of this window.');
    await act(async () => void lockReply(view.item.id, undefined, { replyId: 'from-another-window' }));
    await press(button(view, 'data-undo-reply'));
    expect([lastToast(), readReply(view.item)]).toEqual(['It went out already', 'Words of this window.']);
    // An Undo in a closed window had no answer, and the reply is out
    vi.mocked(toast.warning).mockClear();
    const oldId = `reply-${view.item.id}`;
    await act(async () => void lockReply(view.item.id, new Date(Date.now() - 10_000).toISOString(), { replyId: oldId, step: 'back' }));
    const sent = withReply(view.item, { id: oldId, text: '', state: 'sent' });
    await view.follow({ ...sent, linkedReply: { ...sent.linkedReply!, answer: { text: WORDS, at: ago(0) } } });
    expect([readReply(view.item), readReplyLock(view.item.id), lastToast()]).toEqual(['Words of this window.', null, 'It went out already']);
  });

  it('leaves an Undo in another window to that window while fresh, and a lock to the server', async () => {
    fate = async () => json({ fate: 'undone', text: WORDS });
    const view = await open();
    await act(async () => void lockReply(view.item.id, undefined, { replyId: 'from-another-window', step: 'back' }));
    await view.follow(view.item);
    await act(async () => settleReplies([withReply(view.item, { state: 'waiting' })]));
    expect(undos()).toEqual([{ commsId: view.item.id, replyId: 'from-another-window' }]);
    expect(readReplyLock(view.item.id)).not.toBeNull();
    expect(readReply(view.item)).toBe('');
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('claims no failure when the person found the reply there in another browser', async () => {
    const item = asked();
    keepSentWords(item.id, { id: 'reply-of-a-closed-page', text: WORDS, at: ago(1) });
    lockReply(item.id, new Date(Date.now() - 60_000).toISOString(), { replyId: 'reply-of-a-closed-page' });
    const view = await open(item);
    const sent = withReply(item, { id: 'reply-of-a-closed-page', text: '', state: 'sent' });
    await view.follow({ ...sent, state: 'archived', linkedReply: { ...sent.linkedReply!, answer: { text: WORDS, at: ago(0) } } });
    expect([undos(), readReply(item), readSentWords(item.id), readReplyLock(item.id)]).toEqual([[], '', null, null]);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('asks what became of it when no answer comes', async () => {
    for (const lost of [noAnswer, async () => json({ error: 'Something broke' }, 500)]) {
      answer = lost;
      const view = await open();
      await send(view);
      expect(undos().at(-1)).toEqual({ commsId: view.item.id, replyId: sends().at(-1)!.replyId });
      expect(toast.error).toHaveBeenLastCalledWith('Nothing was sent', expect.anything());
      expect(field(view)!.value).toBe(WORDS);
      expect(readReplyLock(view.item.id)).toBeNull();
      expect(readSentWords(view.item.id)).toBeNull();
      expect(view.onTaken).not.toHaveBeenCalled();
    }
    // The server had it after all, and it is out
    fate = async () => json({ fate: 'going' });
    const view = await open();
    await send(view);
    expect(view.onTaken).toHaveBeenCalledTimes(1);
    expect(readReply(view.item)).toBe('');
  });

  it('stays closed until the server answers, shows no words of a second window, and never goes out twice', async () => {
    answer = noAnswer;
    fate = noAnswer;
    const view = await open();
    await send(view);
    expect([chip(view), field(view)]).toEqual(['Sending', null]);
    expect(wordsOf(withData(view.now(), 'data-reply-text')!.children)).toBe(WORDS);
    // A second window has its own typed text, shows none of it under Sending, and waits while the press can still be under way
    await view.unmount();
    keepSentWords(view.item.id, null);
    writeReply(view.item, 'Draft of another window.');
    const other = await open(view.item);
    expect([field(other), withData(other.now(), 'data-reply-text')]).toEqual([null, null]);
    await other.follow(view.item);
    expect(undos()).toHaveLength(1);
    fate = async () => json({ fate: 'undone', text: WORDS });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 40_000 });
    await other.follow(view.item);
    expect(undos()).toHaveLength(2);
    expect(field(other)!.value).toBe(`${WORDS}\n\nDraft of another window.`);
    expect(lastToast()).toBe('Nothing was sent to Mira Holt');
    expect(sends()).toHaveLength(1);
  });

  it('is settled for a page that closed right after the press', async () => {
    const item = asked();
    keepSentWords(item.id, { id: 'reply-of-a-closed-page', text: WORDS, at: ago(0) });
    lockReply(item.id, undefined, { replyId: 'reply-of-a-closed-page' });
    const view = await open(item);
    await view.follow(withReply(item, { id: 'reply-of-a-closed-page', state: 'waiting' }));
    expect([readReply(item), readSentWords(item.id), readReplyLock(item.id), chip(view)]).toEqual(['', null, null, 'Sending']);
    expect(undos()).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says where its words are when the window that sent it is closed', async () => {
    const view = await open();
    await act(async () => void lockReply(view.item.id, new Date(Date.now() - 60_000).toISOString(), { replyId: 'of-a-closed-window' }));
    await view.follow(view.item);
    expect(toast.warning).toHaveBeenLastCalledWith('Nothing was sent to Mira Holt', expect.objectContaining({
      description: 'You wrote it in another window. When that is closed, write it again.',
    }));
    // Undo had no answer there, the window closed, and the server still has the words
    const oldId = `reply-${view.item.id}`;
    await act(async () => void lockReply(view.item.id, new Date(Date.now() - 10_000).toISOString(), { replyId: oldId, step: 'back' }));
    await view.follow(withReply(view.item, { id: oldId, state: 'back', byAgent: true }));
    expect([readReply(view.item), isReplyByAgent(view.item)]).toEqual([WORDS, true]);
    expect(toast.warning).toHaveBeenLastCalledWith('Nothing was sent to Mira Holt', expect.objectContaining({
      description: 'Your words are back in the conversation.',
    }));
  });

  it('repeats an unanswered Undo every second even on a quiet page, and holds', async () => {
    vi.useFakeTimers();
    const view = await open();
    const replyId = `quiet-${view.item.id}`;
    const waiting = withReply(view.item, { id: replyId, state: 'waiting' });
    await view.follow(waiting);
    // Five minutes without a new state from the server
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    fate = noAnswer;
    await press(button(view, 'data-undo-reply'));
    expect([chip(view), button(view, 'data-undo-reply')!.disabled, undos().length]).toEqual(['Taking it back', true, 1]);
    expect(wordsOf(frame(view).hint)).toContain('Keep this page open until then.');
    expect(toast.warning).toHaveBeenLastCalledWith('No answer from Dusk yet', expect.objectContaining({
      description: expect.stringContaining('Keep this page open until then.'),
    }));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(undos()).toHaveLength(2);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(undos()).toHaveLength(3);
    fate = async () => json({ fate: 'undone', text: WORDS });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(undos()).toHaveLength(4);
    expect([field(view)!.value, readReplyLock(view.item.id), lastToast()]).toEqual([WORDS, null, 'Nothing was sent to Mira Holt']);
    expect(toast.warning).toHaveBeenLastCalledWith('Nothing was sent to Mira Holt', expect.objectContaining({
      description: 'Your words are back in the conversation.',
    }));
  });

  it('restores words from the server in a second window before the state arrives, and checks confirmed replies without cancelling them', async () => {
    vi.useFakeTimers();
    // Pre-SSE Undo in a second window gets words and byAgent from the server
    fate = async () => json({ fate: 'undone', text: WORDS, byAgent: true });
    const second = await open();
    writeReply(second.item, 'Another note.');
    await act(async () => void lockReply(second.item.id, undefined, { replyId: 'from-first-window', step: 'taken' }));
    await press(button(second, 'data-undo-reply'));
    expect([field(second)!.value, isReplyByAgent(second.item), readReplyLock(second.item.id)]).toEqual([`${WORDS}\n\nAnother note.`, true, null]);

    // A confirmed reply waiting on the server after 10 s without SSE is checked via snapshot and never cancelled by /send/undo
    const view = await open();
    await view.follow(view.item);
    await send(view);
    const replyId = sends().at(-1)!.replyId as string;
    expect(chip(view)).toBe('Sending');
    vi.mocked(api.getSnapshot).mockResolvedValueOnce(snapshotOf([withReply(view.item, { id: replyId, state: 'waiting' })]));
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(undos()).toHaveLength(1);
    expect(chip(view)).toBe('Sending');

    // Once another device undoes it before SSE, the snapshot check settles the lock and restores words without calling /send/undo
    vi.mocked(api.getSnapshot).mockResolvedValueOnce(snapshotOf([view.item]));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(undos()).toHaveLength(1);
    expect([field(view)!.value, readReplyLock(view.item.id), readSentWords(view.item.id)]).toEqual([WORDS, null, null]);
  });

  it('does not overwrite an Undo pressed in another window while the send was in flight, even when Undo finished first', async () => {
    let arrive = (_: Response) => {};
    answer = () => new Promise((resolve) => (arrive = resolve));
    fate = async () => json({ fate: 'undone', text: WORDS });
    const view = await open();
    await type(view);
    const onKeyDown = field(view)!.onKeyDown as (event: unknown) => void;
    await act(async () => {
      onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault: vi.fn() });
    });
    const replyId = readReplyLock(view.item.id)!.replyId!;
    // Another window presses Undo before the server answers confirmReply
    await act(async () => void lockReply(view.item.id, undefined, { replyId, step: 'back' }));
    await act(async () => {
      arrive(json({ taken: true }));
    });
    expect(view.onTaken).not.toHaveBeenCalled();
    expect(undos()).toEqual([{ commsId: view.item.id, replyId }]);
    expect([field(view)!.value, readReplyLock(view.item.id)]).toEqual([WORDS, null]);

    // When another window already completed Undo (recorded in localStorage) before confirmReply returns, this window does not re-lock or duplicate words
    let arrive2 = (_: Response) => {};
    answer = () => new Promise((resolve) => (arrive2 = resolve));
    const view2 = await open();
    await type(view2);
    const onKeyDown2 = field(view2)!.onKeyDown as (event: unknown) => void;
    await act(async () => {
      onKeyDown2({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault: vi.fn() });
    });
    const replyId2 = readReplyLock(view2.item.id)!.replyId!;
    window.localStorage.removeItem(`ci.commsReplyLock.${view2.item.id}`);
    window.localStorage.setItem('ci.commsUndoneReplies', JSON.stringify([replyId2]));
    await act(async () => {
      arrive2(json({ taken: true }));
    });
    expect(view2.onTaken).not.toHaveBeenCalled();
    expect([readReplyLock(view2.item.id), readSentWords(view2.item.id), readReply(view2.item)]).toEqual([null, null, '']);
  });

  it('sees when another window removes a lock from localStorage', async () => {
    const view = await open(asked('outlook-zoho'));
    writeReply(view.item, WORDS);
    await act(async () => void lockReply(view.item.id));
    expect(withData(view.now(), 'data-reply-locked')).not.toBeNull();
    // Another window clears localStorage directly
    window.localStorage.removeItem(`ci.commsReplyLock.${view.item.id}`);
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event('storage'), { key: `ci.commsReplyLock.${view.item.id}` }));
    });
    expect(readReplyLock(view.item.id)).toBeNull();
    expect(withData(view.now(), 'data-reply-locked')).toBeNull();
  });

  it('keeps words for the sending window when a second window undoes before the server receives the send', async () => {
    // Window 2 sees the lock without having Window 1's sentWords, presses Undo, and Dusk returns undone with no text
    const item = asked();
    const replyId = `second-window-${item.id}`;
    fate = async () => json({ fate: 'undone' });
    const win2 = await open(item);
    await act(async () => void lockReply(item.id, undefined, { replyId }));
    await press(button(win2, 'data-undo-reply'));
    expect(toast.warning).toHaveBeenLastCalledWith('Nothing was sent to Mira Holt', expect.objectContaining({
      description: 'You wrote it in another window. When that is closed, write it again.',
    }));
    // Because Window 2 had no words, it must not mark the reply taken back for Window 1
    expect(isTakenBack(replyId)).toBe(false);
    await win2.unmount();

    // Window 1 still holds its sentWords and settles when its state check runs, putting the words back
    keepSentWords(item.id, { id: replyId, text: WORDS, at: new Date(Date.now() - 15_000).toISOString() });
    vi.mocked(api.getSnapshot).mockResolvedValueOnce(snapshotOf([item]));
    const win1 = await open(item);
    await win1.follow(item);
    expect(field(win1)!.value).toBe(WORDS);
    expect(isTakenBack(replyId)).toBe(true);
    expect(readSentWords(item.id)).toBeNull();
    await win1.unmount();

    // Same when Window 1's in-flight confirmReply returns 409 after Window 2 got an empty undone
    let arrive = (_: Response) => {};
    answer = () => new Promise((resolve) => (arrive = resolve));
    const view = await open();
    await type(view);
    const onKeyDown = field(view)!.onKeyDown as (event: unknown) => void;
    await act(async () => {
      onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault: vi.fn() });
    });
    const inFlightId = readReplyLock(view.item.id)!.replyId!;
    // Window 2 had no words, so it did not mark inFlightId as taken back; server returns 409 to Window 1
    window.localStorage.removeItem(`ci.commsReplyLock.${view.item.id}`);
    await act(async () => {
      arrive(json({ error: 'This reply was taken back.' }, 409));
    });
    expect(field(view)!.value).toBe(WORDS);
    expect(isTakenBack(inFlightId)).toBe(true);
    expect(readSentWords(view.item.id)).toBeNull();
  });

  it('keeps an in-memory lock when localStorage is full, and prunes it when the conversation is settled', async () => {
    const view = await open(asked('outlook-zoho'));
    writeReply(view.item, WORDS);
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    await act(async () => void lockReply(view.item.id));
    setItem.mockRestore();
    expect(readReplyLock(view.item.id)).not.toBeNull();
    expect(withData(view.now(), 'data-reply-locked')).not.toBeNull();
    // Pruning drops stale in-memory locks too once the conversation is answered or gone
    await act(async () => void pruneReplyLocks((id) => id !== view.item.id));
    expect(readReplyLock(view.item.id)).toBeNull();
    expect(withData(view.now(), 'data-reply-locked')).toBeNull();
    // Direct unlock also clears an in-memory lock
    const setItemAgain = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    await act(async () => void lockReply(view.item.id));
    setItemAgain.mockRestore();
    await act(async () => void unlockReply(view.item.id));
    expect(readReplyLock(view.item.id)).toBeNull();
  });

  it('stays open for another try when the server says that nothing went out', async () => {
    for (const status of [400, 403, 409, 501]) {
      answer = async () => json({ error: 'Someone wrote since' }, status);
      const view = await open();
      await send(view);
      expect(readReplyLock(view.item.id), String(status)).toBeNull();
      expect(field(view)!.value).toBe(WORDS);
      expect(view.onTaken).not.toHaveBeenCalled();
    }
    expect(undos()).toEqual([]);
    expect(toast.error).toHaveBeenLastCalledWith('Nothing was sent', expect.objectContaining({ description: 'Someone wrote since' }));
  });

  it('says once that it is out, in the window that sent it', async () => {
    const [view, elsewhere] = [await open(), await open()];
    await send(view);
    const sent = withReply(view.item, { id: sends()[0].replyId as string, text: '', state: 'sent' });
    await view.follow(sent);
    await view.follow({ ...sent });
    await elsewhere.follow(withReply(elsewhere.item, { state: 'sent' }));
    expect(vi.mocked(toast.success).mock.calls.map(([title]) => title)).toEqual(['Sent to Mira Holt']);
  });

  it('says in every browser, once, when it did not go out', async () => {
    const view = await open();
    const back = withReply(view.item, { id: `back-${view.item.id}`, state: 'back', why: 'Sign in again to reply. Nothing went out.' });
    await view.follow(back);
    await view.follow({ ...back });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('Not sent to Mira Holt', expect.objectContaining({ description: 'Sign in again to reply. Nothing went out.' }));
    expect([chip(view), wordsOf(frame(view).hint)]).toEqual(['Not sent', 'Sign in again to reply. Nothing went out.']);

    await press(button(view, 'data-send-again'));
    expect(sends()).toEqual([expect.objectContaining({ body: WORDS })]);
    expect(sends()[0].replyId).not.toBe(`back-${view.item.id}`);

    const other = await open();
    const again = withReply(other.item, { state: 'back', why: 'x' });
    await other.follow(again);
    await press(button(other, 'data-change-reply'));
    await other.follow(other.item);
    expect(field(other)!.value).toBe(WORDS);
    expect(sends()).toHaveLength(1);
  });

  it('is sent again only after the person looked and says that it did not arrive', async () => {
    const view = await open();
    await view.follow(withReply(view.item, { state: 'unsure' }));
    expect([chip(view), field(view)]).toEqual(['Not sure it arrived', null]);
    expect(wordsOf(withData(view.now(), 'data-locked-text')!.children)).toBe(WORDS);
    await press(button(view, 'data-reply-not-arrived'));
    expect(undos()).toEqual([{ commsId: view.item.id, replyId: `reply-${view.item.id}`, didNotArrive: true }]);
    await view.follow(view.item);
    expect(field(view)!.value).toBe(WORDS);
    expect(sends()).toEqual([]);
  });

  it('closes the conversation when the person found the reply there', async () => {
    const archive = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    const view = await open();
    await view.follow(withReply(view.item, { state: 'unsure' }));
    await press(button(view, 'data-reply-arrived'));
    expect(archive).toHaveBeenLastCalledWith(view.item.id, 'archive', undefined, {
      expectedBodyHash: sha256Hex(view.item.fullText), expectedEventId: view.item.sourceMessageId, expectedLastInboundAt: ago(30), arrivedReply: { text: WORDS, at: ago(1) },
    });
    expect(view.onSent).toHaveBeenCalledWith({ itemId: view.item.id, text: WORDS, at: ago(1) });
  });

  it('names the person, the account and the way it goes', async () => {
    const slack = await open();
    expect([frame(slack).to, wordsOf(frame(slack).hint)]).toEqual(['To Mira Holt', 'Sends from you@studio.example in Slack, as a reply in the thread.']);
    const email = await open(asked('missive'));
    expect([frame(email).to, wordsOf(frame(email).hint)]).toEqual(['To mira@studio.example', 'Sends from you@studio.example in Missive, with the subject “Sketch”.']);
    // Everybody in a channel reads what is written there
    const channel = await open({ ...asked(), conversationKey: 'C2', subject: '#launch-room' });
    expect([frame(channel).to, field(channel)!.placeholder]).toEqual(['To #launch-room', 'Write to #launch-room']);
  });

  describe('with words that an agent wrote', () => {
    const slider = (view: View) => find(view.now(), (_, kind) => kind === GlassSlideToConfirm);
    const begun = async () => {
      const item = asked();
      writeReply(item, WORDS);
      markReplyByAgent(item);
      return open(item);
    };

    it('is read over and goes out with a slide', async () => {
      const view = await begun();
      expect(await key(view)).toBe(false);
      expect(sends()).toEqual([]);
      await press(button(view, 'data-send-reply'));
      expect(sends()).toEqual([]);
      expect(wordsOf(withData(view.now(), 'data-reply-text')!.children)).toBe(WORDS);
      await act(async () => (slider(view)!.onConfirm as () => Promise<void>)());
      expect(sends()).toHaveLength(1);
      expect(chip(view)).toBe('Sending');
    });

    it('is read over again after Undo, in every window', async () => {
      const view = await begun();
      await press(button(view, 'data-send-reply'));
      await act(async () => (slider(view)!.onConfirm as () => Promise<void>)());
      const { replyId, byAgent } = sends()[0] as { replyId: string; byAgent: boolean };
      expect(byAgent).toBe(true);
      await view.unmount();
      const again = await open(view.item);
      await again.follow(withReply(view.item, { id: replyId, state: 'waiting', byAgent }));
      expect(isReplyByAgent(view.item)).toBe(false);
      fate = async () => json({ fate: 'undone', text: WORDS, byAgent: true });
      await press(button(again, 'data-undo-reply'));
      await again.follow(view.item);
      expect(button(again, 'data-send-reply')!['data-send-reply']).toBe('read-over');
    });

    it('needs the slide again when it did not go out', async () => {
      const view = await open();
      await view.follow(withReply(view.item, { state: 'back', why: 'x', byAgent: true }));
      expect([chip(view), button(view, 'data-send-again')]).toEqual(['Not sent', null]);
      await act(async () => (slider(view)!.onConfirm as () => Promise<void>)());
      expect(sends()).toEqual([expect.objectContaining({ body: WORDS, byAgent: true })]);
    });

    it('gives the slider back when nothing went out', async () => {
      answer = async () => json({ error: 'Someone wrote since' }, 409);
      const view = await begun();
      await press(button(view, 'data-send-reply'));
      let failed = false;
      await act(async () => void (await (slider(view)!.onConfirm as () => Promise<void>)().catch(() => (failed = true))));
      expect(failed).toBe(true);
      expect(readReply(view.item)).toBe(WORDS);
    });

    it('is the person’s own again once the box was empty', async () => {
      const view = await begun();
      await type(view, '');
      await send(view, 'My own words.');
      expect(sends()).toEqual([expect.objectContaining({ body: 'My own words.' })]);
    });
  });

  describe('that Outlook only saves', () => {
    beforeEach(() => {
      answer = async () => json({ sent: false, draftSaved: true });
    });

    it('is saved with Enter, at once, and claims no send', async () => {
      const view = await open(asked('outlook-zoho'), { then: 'then' });
      expect(wordsOf(frame(view).hint)).toBe('Saves a draft in Outlook from you@studio.example. You send it there.');
      expect(frame(view).then).toBeNull();
      await send(view);
      expect(sends()).toEqual([expect.not.objectContaining({ replyId: expect.anything() })]);
      expect(toast.success).toHaveBeenCalledWith('Draft saved in Outlook', { description: 'Open Outlook and send it there.' });
      expect(view.onTaken).not.toHaveBeenCalled();
      expect(view.onSent).not.toHaveBeenCalled();
      expect(readReply(view.item)).toBe('');
    });

    it('is locked after an answer that leaves open whether it is there, until the person has looked', async () => {
      for (const lost of [noAnswer, async () => json({ error: 'x' }, 502), async () => json({ ok: true })]) {
        answer = lost;
        const view = await open(asked('outlook-zoho'));
        await send(view);
        await view.unmount();
        const again = await open(view.item);
        await again.follow(view.item);
        expect([chip(again), field(again)]).toEqual(['Not sure it was saved', null]);
        expect(undos()).toEqual([]);
        await press(button(again, 'data-reply-not-arrived'));
        expect(field(again)!.value).toBe(WORDS);
      }
    });

    it('lets go of its text once the person found the draft', async () => {
      answer = noAnswer;
      const view = await open(asked('outlook-zoho'));
      await send(view);
      await press(button(view, 'data-reply-arrived'));
      expect([readReply(view.item), readReplyLock(view.item.id)]).toEqual(['', null]);
    });
  });

  it('lets go of its text once the account shows that it did arrive', async () => {
    const view = await open();
    writeReply(view.item, WORDS);
    await act(async () => void lockReply(view.item.id));
    expect(withData(view.now(), 'data-reply-locked')).not.toBeNull();
    const arrived = { id: 'own', isOperator: true, sender: 'You', sentAt: new Date().toISOString(), text: WORDS };
    await act(async () => settleReplies([{ ...view.item, messages: [...view.item.messages!, arrived] }]));
    expect(withData(view.now(), 'data-reply-locked')).toBeNull();
    expect(field(view)!.value).toBe('');
  });

  it('keeps no lock of a conversation that is answered or gone', async () => {
    const [answered, waiting] = [asked(), asked()];
    lockReply(answered.id);
    lockReply(waiting.id);
    pruneReplyLocks((itemId) => itemId === waiting.id);
    expect(readReplyLock(answered.id)).toBeNull();
    expect(readReplyLock(waiting.id)).not.toBeNull();
  });
});
