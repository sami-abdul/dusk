import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ReplyComposer, type ReplyComposerProps } from '@/components/comms/ReplyComposer';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { settleReplies } from '@/lib/comms-begun-replies';
import { lockReply, pruneReplyLocks, readReplyLock } from '@/lib/comms-reply-lock';
import { readReply } from '@/lib/comms-typed';
import { sha256Hex } from '@/lib/draft-store';
import { ago, chat, NOW, snapshotOf } from '@/lib/__tests__/comms-builders';
import { find, installBrowser, mount, press, withData, wordsOf } from './harness';

let count = 0;
const asked = (connectorId: 'slack' | 'missive' | 'outlook-zoho' = 'slack') =>
  chat({
    id: `asked-${(count += 1)}`,
    contact: 'Mira Holt',
    channel: connectorId === 'slack' ? 'Slack' : 'Outlook',
    lines: [[30, 'them', 'Can you look at the sketch?']],
    linkedReply: { connectorId, generation: 1, recipient: 'Mira Holt', subject: 'Sketch', from: 'you@studio.example' },
  });

describe('a reply in a linked account', () => {
  let fetchMock: Mock<(url: string, init?: RequestInit) => Promise<Response>>;
  /** What the server answers when the reply is sent. */
  let answer: () => Promise<Response>;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const sends = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/send'));

  beforeEach(() => {
    installBrowser();
    answer = async () => json({ sent: true, draftSaved: false });
    fetchMock = vi.fn(async (url: string) => (url.endsWith('/confirm-token') ? json({ confirmationToken: 'token-1' }) : answer()));
    vi.stubGlobal('fetch', fetchMock);
    for (const kind of ['success', 'error', 'warning'] as const) vi.spyOn(toast, kind).mockReturnValue(kind);
    vi.spyOn(api, 'getSnapshot').mockResolvedValue(snapshotOf([]));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = async (item = asked(), more: Partial<ReplyComposerProps> = {}) => {
    const props: ReplyComposerProps = {
      item, answering: null, offline: false, nowMs: NOW, onSnapshot: vi.fn(), onSent: vi.fn(), onUnsaved: vi.fn(), ...more,
    };
    const hook = await mount(() => ReplyComposer(props));
    return { ...props, ...hook };
  };
  const type = (tree: unknown, text: string) => press(find(tree, (_, kind) => kind === 'textarea'), 'onChange', { target: { value: text } });
  const slider = (tree: unknown) => find(tree, (_, kind) => kind === GlassSlideToConfirm);
  /** Writes a reply, reads it over and slides. Answers whether the slider got an error. */
  const send = async (view: Awaited<ReturnType<typeof open>>, text = 'Looks good to me.') => {
    await type(view.now(), text);
    await press(withData(view.now(), 'data-review-reply'));
    let failed = false;
    await act(async () => void (await (slider(view.now())!.onConfirm as () => Promise<void>)().catch(() => (failed = true))));
    return failed;
  };

  it('goes out once, after it was read over, and cannot be opened again', async () => {
    const view = await open();
    expect(slider(view.now())).toBeNull();
    expect(await send(view)).toBe(false);
    expect(sends()).toHaveLength(1);
    expect(JSON.parse(String(sends()[0]![1]!.body))).toMatchObject({ body: 'Looks good to me.', recipient: 'Mira Holt', confirmationToken: 'token-1' });
    expect(view.onSent).toHaveBeenCalledTimes(1);
    expect(view.onSent).toHaveBeenCalledWith(expect.objectContaining({ itemId: view.item.id, text: 'Looks good to me.' }));
    expect(withData(view.now(), 'data-edit-reply')!.disabled).toBe(true);
    expect(view.onUnsaved).toHaveBeenLastCalledWith(false);
    expect(readReply(view.item)).toBe('');
  });

  it('is locked with its text after an answer that leaves open whether it arrived, also after a reload', async () => {
    for (const lost of [async () => json({ error: 'Slack did not answer' }, 502), async () => Promise.reject(new TypeError('Failed to fetch')), async () => json({ ok: true })]) {
      answer = lost;
      const view = await open();
      expect(await send(view)).toBe(true);
      expect(view.onSent).not.toHaveBeenCalled();
      await view.unmount();

      const again = await open(view.item);
      expect(withData(again.now(), 'data-reply-locked')).not.toBeNull();
      expect(slider(again.now())).toBeNull();
      expect(find(again.now(), (_, kind) => kind === 'textarea')).toBeNull();
      expect(wordsOf(withData(again.now(), 'data-locked-text')!.children)).toBe('Looks good to me.');
    }
  });

  it('is locked from the moment it leaves, for a page that never gets the answer', async () => {
    let arrive = (_: Response) => {};
    answer = () => new Promise((resolve) => (arrive = resolve));
    const view = await open();
    await type(view.now(), 'Looks good to me.');
    await press(withData(view.now(), 'data-review-reply'));
    let sent: Promise<void> = Promise.resolve();
    await act(async () => void (sent = (slider(view.now())!.onConfirm as () => Promise<void>)()));
    // Here it is still the slider that runs. A page opened meanwhile, or after a reload, asks first
    expect(slider(view.now())).not.toBeNull();
    const other = await open(view.item);
    expect(withData(other.now(), 'data-reply-locked')).not.toBeNull();
    expect(find(other.now(), (_, kind) => kind === 'textarea')).toBeNull();
    await act(async () => {
      arrive(json({ sent: true, draftSaved: false }));
      await sent;
    });
    expect(readReplyLock(view.item.id)).toBeNull();
    expect(wordsOf(withData(view.now(), 'data-reply-text')!.children)).toBe('Looks good to me.');
    expect(find(other.now(), (_, kind) => kind === 'textarea')!.value).toBe('');
    expect(sends()).toHaveLength(1);
  });

  it('can be written again only after the operator said that it did not arrive', async () => {
    answer = async () => json({ error: 'Slack did not answer' }, 502);
    const view = await open();
    await send(view);
    expect(readReplyLock(view.item.id)).not.toBeNull();
    await press(withData(view.now(), 'data-reply-not-arrived'));
    expect(readReplyLock(view.item.id)).toBeNull();
    expect(find(view.now(), (_, kind) => kind === 'textarea')!.value).toBe('Looks good to me.');
  });

  it('closes the conversation when the operator found the reply there', async () => {
    answer = async () => json({ error: 'Slack did not answer' }, 502);
    const archive = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    const view = await open();
    await send(view);
    const { at } = readReplyLock(view.item.id)!;
    await press(withData(view.now(), 'data-reply-arrived'));
    const asSeen = { expectedBodyHash: sha256Hex(view.item.fullText), expectedEventId: view.item.sourceMessageId, expectedLastInboundAt: ago(30) };
    expect(archive).toHaveBeenLastCalledWith(view.item.id, 'archive', undefined, { ...asSeen, arrivedReply: { text: 'Looks good to me.', at } });
    expect(sends()).toHaveLength(1);
    expect(view.onSent).toHaveBeenCalledTimes(1);
    expect(view.onSent).toHaveBeenCalledWith({ itemId: view.item.id, text: 'Looks good to me.', at });
    expect(readReplyLock(view.item.id)).toBeNull();

    // Another tab, or this browser after it was closed, does not have the words
    lockReply(view.item.id, at);
    const later = await open(view.item);
    expect(withData(later.now(), 'data-locked-text')).toBeNull();
    await press(withData(later.now(), 'data-reply-arrived'));
    expect(archive).toHaveBeenLastCalledWith(view.item.id, 'archive', undefined, { ...asSeen, arrivedReply: { text: '', at } });
  });

  it('lets go of its text once the account shows that it did arrive', async () => {
    answer = async () => json({ error: 'Slack did not answer' }, 502);
    const view = await open();
    await send(view);
    const arrived = { id: 'own', isOperator: true, sender: 'You', sentAt: new Date().toISOString(), text: 'Looks good to me.' };
    await act(async () => settleReplies([{ ...view.item, messages: [...view.item.messages!, arrived] }]));
    expect(withData(view.now(), 'data-reply-locked')).toBeNull();
    expect(find(view.now(), (_, kind) => kind === 'textarea')!.value).toBe('');
    expect(withData(view.now(), 'data-review-reply')!.disabled).toBe(true);
    expect(sends()).toHaveLength(1);
  });

  it('stays open for another try when the server says that nothing went out', async () => {
    for (const status of [400, 403, 409, 501]) {
      answer = async () => json({ error: 'Someone wrote since' }, status);
      const view = await open();
      expect(await send(view)).toBe(true);
      expect(readReplyLock(view.item.id), String(status)).toBeNull();
      expect(find(view.now(), (_, kind) => kind === 'textarea')!.value).toBe('Looks good to me.');
    }
    expect(toast.error).toHaveBeenLastCalledWith('Nothing was sent', { description: 'Someone wrote since' });
  });

  it('saves a draft in Outlook and claims no send', async () => {
    answer = async () => json({ sent: false, draftSaved: true });
    const view = await open(asked('outlook-zoho'), { then: 'then' });
    expect(wordsOf(find(view.now(), (props) => props['data-linked-reply'] !== undefined)!.hint)).toBe('Saves a draft in Outlook from you@studio.example. You send it there.');
    expect(find(view.now(), (props) => props['data-linked-reply'] !== undefined)!.then).toBeNull();
    expect(await send(view)).toBe(false);
    expect(view.onSent).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Draft saved in Outlook', { description: 'Open Outlook and send it there.' });
  });

  it('says where the reply goes and from which account', async () => {
    const view = await open();
    expect(wordsOf(find(view.now(), (props) => props['data-linked-reply'] !== undefined)!.hint)).toBe('Sends from you@studio.example in Slack, as a reply in the thread.');
  });

  it('keeps no lock of a conversation that is answered or gone', async () => {
    answer = async () => json({ error: 'x' }, 502);
    const [answered, waiting] = [await open(), await open()];
    await send(answered);
    await send(waiting);
    await act(async () => pruneReplyLocks((itemId) => itemId === waiting.item.id));
    expect(readReplyLock(answered.item.id)).toBeNull();
    expect(readReplyLock(waiting.item.id)).not.toBeNull();
  });
});
