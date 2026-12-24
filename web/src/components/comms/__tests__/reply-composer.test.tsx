import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ComposerField } from '@/components/comms/ComposerFrame';
import { ReplyComposer, type ReplyComposerProps } from '@/components/comms/ReplyComposer';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { settleReplies } from '@/lib/comms-begun-replies';
import { lockReply, pruneReplyLocks, readReplyLock } from '@/lib/comms-reply-lock';
import { followReplies, openConversationsWith } from '@/lib/comms-sending';
import { isReplyByAgent, markReplyByAgent, readReply, writeReply } from '@/lib/comms-typed';
import { sha256Hex } from '@/lib/draft-store';
import type { CommsItem, OutgoingReply } from '@/lib/types';
import { ago, chat, NOW, snapshotOf } from '@/lib/__tests__/comms-builders';
import { find, installBrowser, mount, press, withData, wordsOf } from './harness';

const WORDS = 'Looks good to me.';
let count = 0;
const asked = (connectorId: 'slack' | 'missive' | 'outlook-zoho' = 'slack') =>
  chat({
    id: `asked-${(count += 1)}`,
    contact: 'Mira Holt',
    channel: connectorId === 'slack' ? 'Slack' : connectorId === 'missive' ? 'Missive' : 'Outlook',
    lines: [[30, 'them', 'Can you look at the sketch?']],
    linkedReply: { connectorId, generation: 1, recipient: connectorId === 'slack' ? 'D1' : 'mira@studio.example', subject: 'Sketch', from: 'you@studio.example' },
  });
/** The conversation as the server knows it once it has a reply. */
const withReply = (item: CommsItem, reply: Partial<OutgoingReply> & Pick<OutgoingReply, 'state'>): CommsItem => ({
  ...item,
  linkedReply: { ...item.linkedReply!, outgoing: { id: 'reply-from-before', text: WORDS, at: ago(1), goesAt: ago(1), ...reply } },
});

describe('a reply in a linked account', () => {
  let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
  /** What the server answers to the press, and to Undo. */
  let answer: () => Promise<Response>;
  let fate: () => Promise<Response>;
  let opened: string[];
  let isTouch: boolean;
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
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = async (item = asked(), more: Partial<ReplyComposerProps> = {}) => {
    const props = {
      item, answering: null, offline: false, nowMs: NOW, onSnapshot: vi.fn(), onTaken: vi.fn(), onSent: vi.fn(), onUnsaved: vi.fn(), ...more,
    };
    const hook = await mount(() => ReplyComposer(props));
    /** A new state from the server. */
    const follow = async (next: CommsItem) => {
      props.item = next;
      await hook.again(() => ReplyComposer(props));
      await act(async () => followReplies([next]));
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
    expect(readReply(view.item)).toBe(WORDS);

    await view.follow(withReply(view.item, { id: sends()[0].replyId as string, state: 'waiting' }));
    expect(readReply(view.item)).toBe('');
    expect(readReplyLock(view.item.id)).toBeNull();
    expect(chip(view)).toBe('Sending');
    expect(undos()).toEqual([]);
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

  it('leaves Enter to a new line with Shift, while a word is composed, and on a phone', async () => {
    const view = await open();
    await type(view);
    expect(await key(view, { shiftKey: true })).toBe(false);
    expect(await key(view, { nativeEvent: { isComposing: true } })).toBe(false);
    expect(await key(view, { keyCode: 229 })).toBe(false);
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
      else await act(async () => void (await import('@/lib/comms-sending')).takeBack(view.item, { id: replyId as string, text: WORDS }));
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
    writeReply(view.item, 'And one more thing.');
    await act(async () => void lockReply(view.item.id, undefined, { replyId: 'reply-from-before', step: 'taken' }));
    await view.follow(withReply(view.item, { state: 'waiting' }));
    expect([chip(view), readReply(view.item), readReplyLock(view.item.id)]).toEqual(['Sending', 'And one more thing.', null]);
    fate = async () => json({ fate: 'going' });
    await press(button(view, 'data-undo-reply'));
    expect(readReply(view.item)).toBe('And one more thing.');
    // Once more after an Undo without an answer
    fate = noAnswer;
    await press(button(view, 'data-undo-reply'));
    fate = async () => json({ fate: 'undone' });
    await press(button(view, 'data-undo-reply'));
    expect(readReply(view.item)).toBe(`${WORDS}\n\nAnd one more thing.`);
  });

  it('keeps what was typed beside a reply that came back, when that goes out as it is', async () => {
    const view = await open();
    writeReply(view.item, 'And one more thing.');
    await view.follow(withReply(view.item, { id: `kept-${view.item.id}`, state: 'back', why: 'x' }));
    await press(button(view, 'data-send-again'));
    expect(sends()).toEqual([expect.objectContaining({ body: WORDS })]);
    await view.follow(withReply(view.item, { id: sends()[0].replyId as string, state: 'waiting' }));
    expect(readReply(view.item)).toBe('And one more thing.');
  });

  it('takes nothing out of the box of a window that did not send it', async () => {
    fate = async () => json({ fate: 'sent' });
    const view = await open();
    await type(view, 'Words of this window.');
    await act(async () => void lockReply(view.item.id, undefined, { replyId: 'from-another-window' }));
    await press(button(view, 'data-undo-reply'));
    expect([lastToast(), readReply(view.item)]).toEqual(['It went out already', 'Words of this window.']);
    // An Undo there had no answer, and the reply is out
    await act(async () => void lockReply(view.item.id, undefined, { replyId: 'reply-from-before', step: 'back' }));
    const sent = withReply(view.item, { text: '', state: 'sent' });
    await view.follow({ ...sent, linkedReply: { ...sent.linkedReply!, answer: { text: WORDS, at: ago(0) } } });
    expect([readReply(view.item), readReplyLock(view.item.id)]).toEqual(['Words of this window.', null]);
  });

  it('leaves an Undo in another window to that window, and a lock to the server', async () => {
    const view = await open();
    await act(async () => void lockReply(view.item.id, undefined, { replyId: 'from-another-window', step: 'back' }));
    await view.follow(view.item);
    await act(async () => settleReplies([withReply(view.item, { state: 'waiting' })]));
    expect(undos()).toEqual([]);
    expect(readReplyLock(view.item.id)).not.toBeNull();
  });

  it('claims no failure when the person found the reply there in another browser', async () => {
    const item = asked();
    writeReply(item, WORDS);
    lockReply(item.id, new Date(Date.now() - 60_000).toISOString(), { replyId: 'reply-of-a-closed-page' });
    const view = await open(item);
    await view.follow({ ...item, state: 'archived', linkedReply: { ...item.linkedReply!, answer: { text: WORDS, at: ago(0) } } });
    expect([undos(), readReply(item), readReplyLock(item.id)]).toEqual([[], '', null]);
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
      expect(view.onTaken).not.toHaveBeenCalled();
    }
    // The server had it after all, and it is out
    fate = async () => json({ fate: 'going' });
    const view = await open();
    await send(view);
    expect(view.onTaken).toHaveBeenCalledTimes(1);
    expect(readReply(view.item)).toBe('');
  });

  it('stays closed until the server answers, and never goes out twice', async () => {
    answer = noAnswer;
    fate = noAnswer;
    const view = await open();
    await send(view);
    expect([chip(view), field(view)]).toEqual(['Sending', null]);
    expect(wordsOf(withData(view.now(), 'data-reply-text')!.children)).toBe(WORDS);
    // A page that is loaded meanwhile shows the same, and has not asked: the press can still be under way
    await view.unmount();
    const again = await open(view.item);
    expect(field(again)).toBeNull();
    await again.follow(view.item);
    expect(undos()).toHaveLength(1);
    fate = async () => json({ fate: 'undone' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 40_000 });
    await again.follow(view.item);
    expect(undos()).toHaveLength(2);
    expect(field(again)!.value).toBe(WORDS);
    expect(lastToast()).toBe('Nothing was sent to Mira Holt');
    expect(sends()).toHaveLength(1);
  });

  it('is settled for a page that closed right after the press', async () => {
    const item = asked();
    writeReply(item, WORDS);
    lockReply(item.id, undefined, { replyId: 'reply-of-a-closed-page' });
    const view = await open(item);
    await view.follow(withReply(item, { id: 'reply-of-a-closed-page', state: 'waiting' }));
    expect([readReply(item), chip(view)]).toEqual(['', 'Sending']);
    expect(undos()).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('leaves the box of a page that was loaded meanwhile once it is out', async () => {
    const view = await open();
    writeReply(view.item, WORDS);
    await view.follow(withReply(view.item, { state: 'waiting' }));
    expect(readReply(view.item)).toBe(WORDS);
    const sent = withReply(view.item, { text: '', state: 'sent' });
    await view.follow({ ...sent, linkedReply: { ...sent.linkedReply!, answer: { text: WORDS, at: ago(0) } } });
    expect(readReply(view.item)).toBe('');
  });

  it('says where its words are when the window that sent it is closed', async () => {
    const view = await open();
    await act(async () => void lockReply(view.item.id, new Date(Date.now() - 60_000).toISOString(), { replyId: 'of-a-closed-window' }));
    await view.follow(view.item);
    expect(toast.warning).toHaveBeenLastCalledWith('Nothing was sent to Mira Holt', expect.objectContaining({
      description: 'You wrote it in another window. When that is closed, write it again.',
    }));
    // Undo had no answer there, and the server still has the words
    await act(async () => void lockReply(view.item.id, undefined, { replyId: 'reply-from-before', step: 'back' }));
    await view.follow(withReply(view.item, { state: 'back', byAgent: true }));
    expect([readReply(view.item), isReplyByAgent(view.item)]).toEqual([WORDS, true]);
    expect(toast.warning).toHaveBeenLastCalledWith('Nothing was sent to Mira Holt', expect.objectContaining({
      description: 'Your words are in the box of the conversation.',
    }));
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
    expect(undos()).toEqual([{ commsId: view.item.id, replyId: 'reply-from-before', didNotArrive: true }]);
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
