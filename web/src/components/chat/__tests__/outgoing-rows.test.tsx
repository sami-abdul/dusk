import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { card } from '@/components/composer/__tests__/card-harness';
import { byAttr, call, click, findAll, hasAttr, mount, settle, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { cardToast } from '@/lib/cardToast';
import { arrived, askOf, change, noteArrival, noteShown, outgoing, send, take, TURN_MS, type Outgoing } from '@/lib/outgoing';
import type { InboxCard } from '@/lib/types';
import { deliveryOf, OutgoingRows, removeMessage, type OutgoingRowsProps } from '../OutgoingRows';

const { scrollToEnd } = vi.hoisted(() => ({ scrollToEnd: vi.fn() }));
vi.mock('@/components/ui/message-scroller', () => ({ useMessageScroller: () => ({ atEnd: false, scrollToEnd }) }));
vi.mock('@/lib/cardToast', async (load) => ({ ...(await load<object>()), cardToast: { info: vi.fn() } }));

const shown = card('card-1', 'ask-1');
const write = (text: string, more: Partial<Outgoing> = {}) => send({
  cardId: 'card-1', title: 'Alpha', machine: 'Studio', ask: askOf(shown), text, draft: '',
  request: { to: 'reply', message: text, options: { expectedAskMessageId: 'ask-1' } }, ...more,
});
const later = (id: string, more: Partial<Outgoing>) => act(async () => void change(id, (message) => ({ ...message, ...more })));

let props: OutgoingRowsProps;
const open = async (more: Partial<OutgoingRowsProps> = {}) => {
  props = { card: shown, shown: [], onEdit: vi.fn(), ...more };
  return mount(() => OutgoingRows(props));
};
type Page = Awaited<ReturnType<typeof open>>;
/** Each row as a person reads it: its text, how far it is, why, and what can be done. */
const rows = (page: Page) => page.markup().split(/<div[^>]*data-chat-row/).slice(1).map((row) =>
  `<div ${row}`.replace(/<[^>]*>/g, '|').split('|').map((word) => word.trim()).filter((word) => word && !/^\d+:\d\d/.test(word)));

const kept = new Map<string, string>();
/** Whether the browser has no room for another message. */
let full = false;
const localStorage = {
  get length() { return kept.size; },
  key: (i: number) => [...kept.keys()][i] ?? null,
  getItem: (key: string) => kept.get(key) ?? null,
  setItem(key: string, text: string) {
    if (full) throw new DOMException('', 'QuotaExceededError');
    kept.set(key, text);
  },
  removeItem: (key: string) => void kept.delete(key),
};

beforeEach(() => {
  full = false;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ localStorage, location: { hostname: 'dusk.example', search: '', href: 'http://dusk.example/' } });
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(async () => {
  await unmountAll();
  for (const { id } of outgoing()) {
    change(id, (message) => ({ ...message, since: undefined }));
    take(id);
  }
  noteShown(new Set(arrived().map(({ messageId }) => messageId)));
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('what a message on its way says', () => {
  const now = Date.parse('2026-01-01T10:00:00Z');
  const message = (more: Partial<Outgoing> = {}) => ({ id: 'm', at: now, tries: 0, nextAt: 0, machine: 'Studio', ...more }) as Outgoing;
  const say = (more: Partial<Outgoing> = {}, before?: Partial<Outgoing>, online = true) =>
    deliveryOf(message(more), before && message(before), now, online);

  it('while it goes out for the first time', () => {
    expect(say()).toEqual({ state: 'sending', label: 'Sending', busy: true });
    expect(say({ since: now - 11_999 }).label).toBe('Sending');
    expect(say({ since: now - 12_000 }).label).toBe('Sending, still waiting for Studio');
    expect(say({ since: now - 12_000, machine: null }).label).toBe('Sending, still waiting for T3');
  });

  it('while the tidying plan reads card-box words first (up to 15 seconds)', () => {
    const readSay = (more: Partial<Outgoing> = {}) => deliveryOf(message(more), undefined, now, true, true);
    expect(readSay()).toEqual({ state: 'sending', label: 'Reading', busy: true });
    expect(readSay({ since: now - 11_999 }).label).toBe('Reading');
    expect(readSay({ since: now - 12_000 }).label).toBe('Still reading');
    expect(readSay({ since: now - 15_999, machine: null }).label).toBe('Still reading');
    expect(readSay({ since: now - 16_000 }).label).toBe('Sending, still waiting for Studio');
    expect(readSay({ since: now - 16_000, machine: null }).label).toBe('Sending, still waiting for T3');
  });

  it('while it waits, and it can be changed between two tries alone', () => {
    const reason = 'Studio cannot be reached right now.';
    expect(say({ tries: 1, reason })).toEqual({ state: 'queued', label: 'Waiting', why: `${reason} It goes out by itself.`, busy: false });
    expect(say({ tries: 1, reason, since: now - 1_000 })).toMatchObject({ label: 'Sending', busy: true });
    expect(say({ tries: 1, reason, since: now - TURN_MS })).toMatchObject({ label: 'Waiting', busy: false });
    expect(say({ tries: 1, reason: 'T3 did not answer.', mayHaveArrived: true }).why)
      .toBe('T3 did not answer. It goes out again by itself, and arrives only once.');
    expect(say({}, undefined, false)).toMatchObject({ state: 'queued', why: 'Dusk does not answer. It goes out by itself.' });
  });

  it('while another one has to go first', () => {
    expect(say({}, {})).toEqual({ state: 'queued', label: 'Waiting', why: 'It goes out after the one above.' });
    expect(say({}, { stopped: true }).why).toBe('It waits for the one above.');
  });

  it('once it stopped', () => {
    expect(say({ stopped: true, reason: 'This card is no longer open.' })).toEqual({ state: 'failed', label: 'Not sent', why: 'This card is no longer open.' });
    expect(say({ stopped: true, mayHaveArrived: true, reason: 'Connect Studio again.' }))
      .toEqual({ state: 'failed', label: 'It may have arrived', why: 'Connect Studio again. Look in T3 before you send it again.' });
    const already = 'An earlier try may already have reached the agent. Check the thread before you send it again.';
    expect(say({ stopped: true, mayHaveArrived: true, reason: already }).why).toBe(already);
  });
});

describe('the messages under a conversation', () => {
  it('are those of its card, in their order, until the conversation has them', async () => {
    const page = await open();
    await call(() => { write('Red'); write('Elsewhere', { cardId: 'card-2' }); write('And bold'); });
    expect(rows(page)).toEqual([['Red', 'Sending'], ['And bold', 'Waiting', 'It goes out after the one above.', 'Edit', 'Remove']]);
    const [first, second] = outgoing().filter(({ cardId }) => cardId === 'card-1');
    // T3 has it, and the conversation does not show it yet.
    await call(() => noteArrival(first, 't3-red'));
    expect(rows(page)).toEqual([['Red', 'Sent'], ['And bold', 'Sending']]);
    props = { ...props, shown: [{ id: 't3-red' }] };
    await call(() => noteArrival(second, 't3-bold'));
    await settle();
    expect([rows(page), arrived().map(({ text }) => text)]).toEqual([[['And bold', 'Sent']], ['And bold']]);
  });

  it('are not there twice while the page still waits for an answer', async () => {
    const id = write('Red');
    const page = await open({ shown: [{ id: 't3-red', dispatchedRequestId: id }] });
    expect(rows(page)).toEqual([]);
  });

  it('leave it to the card to ask about what came after a draft', async () => {
    const id = write('Shorter, please');
    const page = await open();
    await later(id, { stopped: true, reason: 'Something happened in this thread after this draft.', later: { reason: 'user', messageId: 't3-later', excerpt: null, at: null } });
    expect(rows(page)).toEqual([['Shorter, please', 'Not sent', 'Something happened in this thread after this draft.', 'Edit', 'Remove']]);
  });

  it('leave the browser once the conversation has one that stopped, so the next one goes out', async () => {
    const id = write('Red');
    write('And bold');
    change(id, (message) => ({ ...message, stopped: true, mayHaveArrived: true, reason: 'Connect Studio again.' }));
    const page = await open({ shown: [{ id: 't3-red', dispatchedRequestId: id }] });
    await settle();
    expect([rows(page), outgoing().map(({ text }) => text)]).toEqual([[['And bold', 'Sending']], ['And bold']]);
  });

  it('wait for no message of another ask that is held back itself', async () => {
    const page = await open();
    let id = '';
    await call(() => { id = write('Red'); write('And bold'); write('Thursday', { ask: 'ask-2' }); });
    await later(id, { stopped: true, reason: 'Not now.' });
    expect(rows(page).slice(1)).toEqual([['And bold', 'Waiting', 'It waits for the one above.', 'Edit', 'Remove'], ['Thursday', 'Sending']]);
  });

  it('are no longer waited for once the conversation has them under either ID, or after ten minutes', async () => {
    const page = await open();
    await call(() => { write('Red'); write('And bold'); });
    const [first, second] = outgoing();
    await call(() => { noteArrival(first, 't3-red'); noteArrival(second, 't3-bold'); });
    props = { ...props, shown: [{ id: 'native-item:1', dispatchedRequestId: first.id }] };
    await call(() => write('More'));
    await settle();
    expect(rows(page).map(([text]) => text)).toEqual(['And bold', 'More']);
    expect(arrived().map(({ text }) => text)).toEqual(['And bold']);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000);
    expect(arrived()).toEqual([]);
    vi.mocked(Date.now).mockRestore();
  });

  it('stand below one that T3 has taken already, also when the clock shows the same moment or was set back', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const page = await open();
    await call(() => { write('Red'); });
    await call(() => { noteArrival(outgoing()[0], 't3-red'); write('And bold'); });
    await call(() => { noteArrival(outgoing()[0], 't3-bold'); clock.mockReturnValue(Date.now() - 60_000); write('More'); });
    expect(rows(page).map(([text]) => text)).toEqual(['Red', 'And bold', 'More']);
    // Each says when the person pressed Send.
    const times = () => [...page.markup().matchAll(/datetime="([^"]+)"/gi)].map(([, at]) => Date.parse(at) - Date.now());
    expect(times().at(-1)).toBe(0);
    await call(() => { noteArrival(outgoing()[0], 't3-more'); });
    expect(times().at(-1)).toBe(0);
    clock.mockRestore();
  });

  it('come into view when they are sent, and not when the card opens', async () => {
    write('Red');
    await open();
    expect(scrollToEnd).not.toHaveBeenCalled();
    await call(() => write('And bold'));
    expect(scrollToEnd).toHaveBeenCalledOnce();
  });

  it('come into view also when the clock was set back, and none does because a newer one is gone', async () => {
    const page = await open();
    await call(() => write('Red'));
    // The conversation has it at once, so nothing is left that says how late it was.
    props = { ...props, shown: [{ id: 't3-red' }] };
    await call(() => noteArrival(outgoing()[0], 't3-red'));
    expect(arrived()).toEqual([]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 60_000);
    await call(() => write('And bold'));
    await call(() => write('More'));
    expect([rows(page).map(([text]) => text), scrollToEnd.mock.calls.length]).toEqual([['And bold', 'More'], 3]);
    await call(() => void take(outgoing()[1].id));
    expect([rows(page).map(([text]) => text), scrollToEnd.mock.calls.length]).toEqual([['And bold'], 3]);
    clock.mockRestore();
  });

  it('leave the conversation where it is when the card has put them in sight itself', async () => {
    const onSent = vi.fn(() => true);
    const page = await open({ onSent });
    const row = {};
    (byAttr(page.view(), 'data-outgoing-rows').ref as { current: unknown }).current = { lastElementChild: row };
    await call(() => write('Red'));
    expect(onSent).toHaveBeenCalledExactlyOnceWith(row);
    expect(scrollToEnd).not.toHaveBeenCalled();
    onSent.mockReturnValue(false);
    await call(() => write('And bold'));
    expect(scrollToEnd).toHaveBeenCalledOnce();
  });

  it('can be sent again for the same ask, changed while the card is open, and removed', async () => {
    const id = write('Red');
    const page = await open();
    await later(id, { stopped: true, reason: 'Not now.' });
    expect(rows(page)).toEqual([['Red', 'Not sent', 'Not now.', 'Send again', 'Edit', 'Remove']]);
    await click(byAttr(page.view(), 'data-edit-message', id));
    expect(props.onEdit).toHaveBeenCalledWith(id);
    await click(byAttr(page.view(), 'data-retry-message', id));
    expect([outgoing()[0].stopped, rows(page)]).toEqual([false, [['Red', 'Sending']]]);

    await later(id, { stopped: true, reason: 'Not now.' });
    props = { ...props, card: { ...shown, body: 'Red or green?' } };
    await later(id, { reason: 'The agent asks something else.' });
    expect(rows(page)).toEqual([['Red', 'Not sent', 'The agent asks something else.', 'Edit', 'Remove']]);
    // A closed card has no box to change it in.
    props = { ...props, card: { ...shown, status: 'done' } as InboxCard, onEdit: undefined };
    await later(id, { reason: 'This card is no longer open.' });
    expect(rows(page)).toEqual([['Red', 'Not sent', 'This card is no longer open.', 'Copy', 'Remove']]);
  });

  it('come back with Undo after they were removed', async () => {
    const id = write('Red');
    const page = await open();
    await later(id, { tries: 1, reason: 'Studio cannot be reached right now.', mayHaveArrived: true });
    const message = outgoing()[0];
    await click(byAttr(page.view(), 'data-cancel-queued', id));
    expect([outgoing(), rows(page)]).toEqual([[], []]);
    const [said, { description, action }] = vi.mocked(cardToast.info).mock.calls[0];
    expect([said, description]).toEqual(['Message removed', 'It may already have reached the agent.']);
    await call(() => (action as unknown as { onAction: () => void }).onAction());
    expect(outgoing()).toEqual([message]);
  });

  it('go together with what was written after them, where only the first one shows', async () => {
    for (const words of ['Red', 'And bold']) write(words);
    removeMessage(outgoing()[0].id, shown, true);
    const [title, { action }] = vi.mocked(cardToast.info).mock.calls.at(-1)! as unknown as [string, { action: { onAction: () => void } }];
    expect([title, outgoing()]).toEqual(['2 messages removed', []]);
    action.onAction();
    expect(outgoing().map(({ text }) => text)).toEqual(['Red', 'And bold']);
  });

  it('say to keep the page open while the browser has no room for them', async () => {
    const page = await open();
    full = true;
    await call(() => { write('Red'); write('And bold'); });
    expect(rows(page).map((row) => row[2])).toEqual(['Keep this page open until it is sent.', 'It goes out after the one above. Keep this page open until it is sent.']);
    full = false;
    await later(outgoing()[0].id, { tries: 1, reason: 'T3 did not answer.' });
    expect(rows(page)[0]).toEqual(['Red', 'Waiting', 'T3 did not answer. It goes out by itself.', 'Edit', 'Remove']);
  });

  it('keep their buttons in place while they are tried again', async () => {
    const id = write('Red');
    const page = await open();
    await later(id, { tries: 1, reason: 'Studio cannot be reached right now.', since: Date.now() });
    expect(findAll(page.view(), (el) => el.props['data-edit-message'] === id || el.props['data-cancel-queued'] === id).map(({ props: { disabled } }) => disabled))
      .toEqual([true, true]);
    expect(hasAttr(page.view(), 'data-retry-message')).toBe(false);
  });
});
