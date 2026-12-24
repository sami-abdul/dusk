import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConversationHeader } from '@/components/comms/ConversationHeader';
import { useArchive, useDismiss } from '@/components/comms/useArchive';
import { useAskedConversation, type AskedOptions } from '@/components/comms/useAskedConversation';
import { useNextUp } from '@/components/comms/useNextUp';
import { useOpenConversation } from '@/components/comms/useOpenConversation';
import type { AskedAnswer } from '@/components/comms/useWholePeople';
import { toast } from '@/components/liquid-glass/glass-toast';
import { api } from '@/lib/api';
import { endDraft, holdDraft, isDraftHeld } from '@/lib/comms-held-drafts';
import { listPeople, type ChannelFilter, type PeopleDirectory, type PeopleTab } from '@/lib/comms-people';
import { rememberTyped, typedForDraft } from '@/lib/comms-typed';
import { sha256Hex } from '@/lib/draft-store';
import type { CommsItem } from '@/lib/types';
import { ago, chat, closedMeanwhile, DAY, directoryOf, draft, HOUR, snapshotOf } from '@/lib/__tests__/comms-builders';
import { find, installBrowser, mount, withData } from './harness';

const dana = chat({ id: 'dana', contact: 'Dana Reyes', lines: [[30, 'them', 'Thursday?']] });
const mira = chat({ id: 'mira', contact: 'Mira Holt', lines: [[HOUR, 'them', 'Can you look?']] });
const tom = chat({ id: 'tom', contact: 'Tom Becker', lines: [[2 * HOUR, 'them', 'Which port?']] });
const closed = (item: CommsItem): CommsItem => ({ ...item, state: 'archived', updatedAt: ago(0) });

beforeEach(() => {
  installBrowser();
  for (const kind of ['success', 'error', 'warning'] as const) vi.spyOn(toast, kind).mockReturnValue(kind);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the conversation that is open', () => {
  /** The hook over changing data, as the screen uses it. */
  async function opened(comms: CommsItem[], {
    tab = 'waiting_on_you' as PeopleTab, channel = 'all' as ChannelFilter, selectedId = null as string | null, openFirst = true,
  } = {}) {
    const onSelectId = vi.fn();
    const using = (items: CommsItem[], shown = tab, directory = directoryOf(items)) => () => {
      const hits = listPeople(directory, { tab: shown, channel, query: '', sort: 'newest' });
      return { hits, open: useOpenConversation({ directory, items: directory.items, hits, tab: shown, channel, selectedId, onSelectId, openFirst }) };
    };
    const hook = await mount(using(comms));
    const name = () => hook.now().open.view?.person.name ?? null;
    return { ...hook, onSelectId, name, change: (items: CommsItem[], shown?: PeopleTab, directory?: PeopleDirectory) => hook.again(using(items, shown, directory)) };
  }

  it('is the first person where there is room, and the choice of nobody until the operator touches it', async () => {
    const view = await opened([dana, mira]);
    expect(view.name()).toBe('Dana Reyes');
    expect(view.onSelectId).not.toHaveBeenCalled();
    await act(async () => view.now().open.pin());
    expect(view.onSelectId).toHaveBeenCalledWith('dana');
    expect((await opened([dana, mira], { openFirst: false })).name()).toBeNull();
  });

  it('is on the channel that is picked, and turns there when one is picked later', async () => {
    const mail = chat({ id: 'dana-mail', contact: 'Dana Reyes', channel: 'Email', subject: 'Invoice 42', lines: [[3 * HOUR, 'me', 'Paid.']] });
    const channelOf = (view: Awaited<ReturnType<typeof opened>>) => view.now().open.view!.thread.channelGroup;
    expect(channelOf(await opened([dana, mail, mira], { tab: 'all' }))).toBe('WhatsApp');
    expect(channelOf(await opened([dana, mail, mira], { tab: 'all', channel: 'Email' }))).toBe('Email');
    const view = await opened([dana, mail, mira], { tab: 'all' });
    await act(async () => view.now().open.settleIn(view.now().hits, 'all', 'Email'));
    expect([view.name(), channelOf(view)]).toEqual(['Dana Reyes', 'Email']);
  });

  it('stays when somebody else writes and takes the first place', async () => {
    const view = await opened([dana, mira]);
    await view.change([dana, chat({ id: 'mira', contact: 'Mira Holt', lines: [[1, 'them', 'Are you there?']] })]);
    expect(view.now().hits[0]!.person.name).toBe('Mira Holt');
    expect(view.name()).toBe('Dana Reyes');
  });

  it('stays on the screen when it closes, and says so', async () => {
    const view = await opened([dana, mira]);
    await view.change([closed(dana), mira]);
    expect(view.name()).toBe('Dana Reyes');
    expect(view.now().open.view!.status).toBe('archived');
    expect(view.now().open.place).toBe(-1);
    // Nothing of it is known any more: it stands as it last looked
    await view.change([mira]);
    expect(view.name()).toBe('Dana Reyes');
    expect(view.now().open.view!.status).toBe('gone');
  });

  it('keeps its draft when they start another mail meanwhile', async () => {
    const plan = chat({ id: 'plan', contact: 'Dana Reyes', channel: 'Email', subject: 'Plan', lines: [[HOUR, 'them', 'Can you check it?']] });
    const invoice = chat({ id: 'invoice', contact: 'Dana Reyes', channel: 'Email', subject: 'Invoice 42', lines: [[1, 'them', 'Is it paid?']] });
    const answer = draft({ id: 'answer', contact: 'Dana Reyes', channel: 'Email' });
    const shown = (view: Awaited<ReturnType<typeof opened>>) => {
      const { key, drafts, sent } = view.now().open.view!.thread;
      return { key, drafts: drafts.map(({ conversation }) => conversation.itemId), sent: sent?.conversation.itemId };
    };
    const view = await opened([plan, answer]);
    expect(shown(view)).toEqual({ key: 'plan', drafts: ['answer'] });
    for (const preview of ['A second mail came', 'And one more read']) {
      await view.change([plan, invoice, { ...answer, preview }]);
      expect(shown(view)).toEqual({ key: 'plan', drafts: ['answer'] });
    }
    // The panel names the draft too, and leads to where it is open
    await act(async () => void view.now().open.openItem('answer'));
    expect(shown(view)).toEqual({ key: 'plan', drafts: ['answer'] });
    for (const preview of ['It was sent', 'And one more read']) {
      await view.change([plan, invoice, { ...answer, preview, state: 'approved', updatedAt: ago(0) }]);
      expect(shown(view)).toEqual({ key: 'plan', drafts: [], sent: 'answer' });
    }
    // Opened anew, it stands on its own: nothing says which of the two it answers
    expect(shown(await opened([plan, invoice, answer], { selectedId: 'plan' }))).toEqual({ key: 'plan', drafts: [] });
  });

  it('goes on to the draft that took the place of a closed one, also when that changed the ID of the person', async () => {
    // A single name says too little to make two drafts one person
    const [copied, newer] = [draft({ id: 'copied', contact: 'Kim', threadId: 'thread-1', minutesAgo: 20 }), draft({ id: 'newer', contact: 'Kim', threadId: 'thread-1', minutesAgo: 1 })];
    // Somebody else is first in the list all the time
    const first = draft({ id: 'first', contact: 'Mira Holt', minutesAgo: 0 });
    const view = await opened([copied, first], { tab: 'drafts', selectedId: 'copied' });
    const shown = () => {
      const { person, thread, status } = view.now().open.view!;
      return [person.id, thread.drafts.map(({ conversation }) => conversation.itemId), status];
    };
    expect(shown()).toEqual(['person_copied', ['copied'], 'open']);
    await view.change([], 'drafts', closedMeanwhile(copied, [newer, first]));
    expect(shown()).toEqual(['person_copied', ['copied', 'newer'], 'open']);
    for (const text of ['It was answered', 'And one more sync']) {
      await view.change([{ ...newer, preview: text }, first], 'drafts');
      expect(shown()).toEqual(['person_newer', ['newer'], 'open']);
    }
    await view.change([first], 'drafts');
    expect(shown()).toEqual(['person_newer', ['newer'], 'gone']);
  });

  it('stays where a closed draft asked, also when their mail waits for an answer', async () => {
    const mail = chat({ id: 'mail', contact: 'Dana Reyes', channel: 'Email', subject: 'Invoice 42', lines: [[DAY, 'them', 'Is it paid?']] });
    const copied = draft({ id: 'copied', contact: 'Dana Reyes' });
    const view = await opened([mail, copied], { tab: 'drafts', selectedId: 'copied' });
    const shown = () => {
      const { thread, status } = view.now().open.view!;
      return [thread.key, status];
    };
    expect(shown()).toEqual(['draft:WhatsApp:person_mail', 'open']);
    // It was sent, so by now there is a chat on that channel
    const talk = chat({ id: 'talk', contact: 'Dana Reyes', lines: [[1, 'me', copied.fullText]] });
    await view.change([], 'drafts', closedMeanwhile(copied, [mail, talk]));
    expect(shown()).toEqual(['talk', 'open']);
    await view.change([mail, talk], 'drafts');
    expect(shown()).toEqual(['talk', 'open']);
  });

  it('shows nobody else for someone who leaves the moment they are opened', async () => {
    const view = await opened([dana, mira], { openFirst: false });
    const [first, second] = view.now().hits;
    await act(async () => view.now().open.openHit(first!));
    expect(view.name()).toBe('Dana Reyes');
    await act(async () => {
      view.now().open.openHit(second!);
      await view.change([dana]);
    });
    expect(view.name()).toBeNull();
  });

  it('comes back to life when they write again', async () => {
    const view = await opened([dana, mira]);
    await view.change([closed(dana), mira]);
    await view.change([chat({ id: 'dana', contact: 'Dana Reyes', lines: [[30, 'them', 'Thursday?'], [0, 'them', 'Or Friday?']] }), mira]);
    expect(view.now().open.view).toMatchObject({ status: 'open', person: { name: 'Dana Reyes', next: 'you' } });
  });

  it('walks on from where an answered person stood', async () => {
    const view = await opened([dana, mira, tom]);
    await act(async () => view.now().open.step(1));
    expect(view.name()).toBe('Mira Holt');
    await view.change([dana, closed(mira), tom]);
    expect(view.now().open.canStep).toEqual({ prev: true, next: true });
    await act(async () => view.now().open.step(1));
    expect(view.name()).toBe('Tom Becker');
    await act(async () => view.now().open.step(1));
    expect(view.name()).toBe('Tom Becker');
  });

  it('keeps the person over a change of the tab, and turns to what puts them there', async () => {
    const mail = draft({ id: 'mail', contact: 'Dana Reyes', channel: 'Outlook' });
    const view = await opened([dana, mail, mira]);
    expect(view.now().open.itemId).toBe('dana');
    await view.change([dana, mail, mira], 'drafts');
    await act(async () => view.now().open.settleIn(view.now().hits, 'drafts', 'all'));
    expect([view.name(), view.now().open.itemId]).toEqual(['Dana Reyes', 'mail']);
  });

  it('is the one the app remembers, also when it is not on the open tab', async () => {
    const answered = chat({ id: 'mira', contact: 'Mira Holt', lines: [[HOUR, 'me', 'Done']] });
    const view = await opened([dana, answered], { selectedId: 'mira' });
    expect(view.name()).toBe('Mira Holt');
  });
});

describe('a conversation that a card or a link names', () => {
  async function asking(options: Partial<AskedOptions>) {
    const calls = { onFound: vi.fn(), onPointLost: vi.fn(), onJumpHandled: vi.fn() };
    const full = (more: Partial<AskedOptions>): AskedOptions => ({
      jumpRequest: null, directory: directoryOf([dana]), ask: async () => 'gone', ...calls, ...options, ...more,
    });
    const hook = await mount(() => useAskedConversation(full({})));
    return { ...hook, ...calls, change: (more: Partial<AskedOptions>) => hook.again(() => useAskedConversation(full(more))) };
  }
  const jumpTo = (commsId: string, nonce = 1) => ({ commsId, nonce });

  it('opens once per request, whatever arrives after', async () => {
    const view = await asking({ jumpRequest: jumpTo('dana') });
    expect(view.onFound).toHaveBeenCalledTimes(1);
    expect(view.onFound).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'dana', from: 'link' }));
    expect(view.onJumpHandled).toHaveBeenCalledTimes(1);
    await view.change({ jumpRequest: jumpTo('dana'), directory: directoryOf([dana, mira]) });
    expect(view.onFound).toHaveBeenCalledTimes(1);
    await view.change({ jumpRequest: jumpTo('dana', 2) });
    expect(view.onFound).toHaveBeenCalledTimes(2);
  });

  it('says that it is closed, and opens nothing in its place', async () => {
    const view = await asking({ jumpRequest: jumpTo('dana'), directory: directoryOf([closed(dana), mira]) });
    expect(view.onFound).not.toHaveBeenCalled();
    expect(view.now().lost).toMatchObject({ itemId: 'dana', why: 'archived', person: null });
    await act(async () => view.now().clear());
    expect(view.now().lost).toBeNull();
  });

  it('asks the server before it says that something is gone', async () => {
    let answer!: (value: AskedAnswer) => void;
    const ask = vi.fn(() => new Promise<AskedAnswer>((resolve) => (answer = resolve)));
    const view = await asking({ jumpRequest: jumpTo('older'), ask });
    expect(view.now().lost).toMatchObject({ why: 'asking' });
    await act(async () => answer('gone'));
    expect(view.now().lost).toMatchObject({ itemId: 'older', why: 'gone' });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(view.onFound).not.toHaveBeenCalled();
  });

  it('can be tried again when the server did not answer', async () => {
    const ask = vi.fn(async (): Promise<AskedAnswer> => 'failed');
    const view = await asking({ jumpRequest: jumpTo('older'), ask });
    expect(view.now().lost).toMatchObject({ why: 'unread' });
    ask.mockResolvedValue({ item: closed(tom), person: directoryOf([tom]).people[0]! });
    await act(async () => view.now().tryAgain());
    expect(view.now().lost).toMatchObject({ why: 'archived', person: { name: 'Tom Becker' } });
  });

  it('leaves the open conversation alone when a point about the person leads nowhere', async () => {
    const view = await asking({});
    await act(async () => view.now().askFor('nowhere', 'm1'));
    expect(view.onPointLost).toHaveBeenCalledTimes(1);
    expect(view.now().lost).toBeNull();
    await act(async () => view.now().askFor('dana', 'dana-m1'));
    expect(view.onFound).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'dana', messageId: 'dana-m1', from: 'panel' }));
  });

  it('opens a closed one for a point about the person, because it is read there', async () => {
    const view = await asking({ directory: directoryOf([dana, closed(mira)]) });
    await act(async () => view.now().askFor('mira', 'mira-m1'));
    expect(view.onFound).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'mira', from: 'panel' }));
    expect(view.onPointLost).not.toHaveBeenCalled();
  });

  it('opens a closed one again that the page showed before it was loaded anew, also from the server', async () => {
    const back = { commsId: 'mira', nonce: 1, tab: 'waiting_on_you' as const };
    const here = await asking({ jumpRequest: back, directory: directoryOf([dana, closed(mira)]) });
    expect(here.now().lost).toBeNull();
    expect(here.onFound).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'mira', tab: 'waiting_on_you' }));
    const ask = async (): Promise<AskedAnswer> => ({ item: closed(mira), person: directoryOf([closed(mira)]).everyone[0]! });
    const there = await asking({ jumpRequest: back, ask });
    await there.change({ jumpRequest: back, ask, directory: directoryOf([dana, closed(mira)]) });
    expect(there.now().lost).toBeNull();
    expect(there.onFound).toHaveBeenCalledOnce();
  });

  it('says that a card is over because the operator answered', async () => {
    const answer = { text: 'Yes.', at: ago(1) };
    const linkedReply = { connectorId: 'slack' as const, generation: 1, recipient: 'Dana Reyes', subject: 'x', answer };
    const view = await asking({ jumpRequest: jumpTo('dana'), directory: directoryOf([{ ...closed(dana), linkedReply }]) });
    expect(view.now().lost).toMatchObject({ why: 'answered' });
  });
});

describe('send, then the next person', () => {
  const hits = listPeople(directoryOf([dana, mira, tom]), { tab: 'all', channel: 'all', query: '', sort: 'newest' });
  const using = (openPersonId: string, onOpen: () => void) => () =>
    useNextUp({ hits, openPersonId, lastPlace: 0, inNeedsYou: new Set(), onOpen });

  it('opens them after the send, and only when that was chosen', async () => {
    vi.useFakeTimers();
    const onOpen = vi.fn();
    const view = await mount(using('person_dana', onOpen));
    expect(view.now().next?.name).toBe('Mira Holt');
    await act(async () => view.now().goOn());
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(onOpen).not.toHaveBeenCalled();

    await act(async () => view.now().setThenNext(true));
    await act(async () => view.now().goOn());
    expect(onOpen).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ name: 'Mira Holt' }));
  });

  it('leaves someone alone who went on by themselves', async () => {
    vi.useFakeTimers();
    window.localStorage.setItem('ci.comms.thenNext', '1');
    const onOpen = vi.fn();
    const view = await mount(using('person_dana', onOpen));
    await act(async () => view.now().goOn());
    await view.again(using('person_tom', onOpen));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('Archive', () => {
  const answer = draft({ id: 'answer', contact: 'Dana Reyes' });
  async function archiving(items: CommsItem[], directory = directoryOf(items)) {
    const [onSnapshot, onArchived] = [vi.fn(), vi.fn()];
    const hits = listPeople(directory, { tab: 'all', channel: 'all', query: '', sort: 'newest' });
    const hook = await mount(() => {
      const { view } = useOpenConversation({ directory, items: directory.items, hits, tab: 'all', channel: 'all', selectedId: null, onSelectId: () => {}, openFirst: true });
      return useArchive({ view, onSnapshot, onArchived });
    });
    return { ...hook, onArchived };
  }

  it('names what stood on the screen, for the messages and for the draft', async () => {
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    const view = await archiving([dana, answer]);
    await act(async () => view.now()!.onAll());
    expect(confirm.mock.calls.map(([id, action, , opts]) => [id, action, opts])).toEqual([
      ['dana', 'archive', { expectedBodyHash: sha256Hex(dana.fullText), expectedEventId: 'dana-m1', expectedLastInboundAt: ago(30) }],
      ['answer', 'archive', { expectedBodyHash: sha256Hex(answer.fullText), expectedEventId: null, expectedLastInboundAt: ago(10) }],
    ]);
    expect(view.onArchived).toHaveBeenCalledTimes(1);
  });

  it('says afterwards what the list shows', async () => {
    const mail = chat({ id: 'dana-mail', contact: 'Dana Reyes', channel: 'Email', subject: 'Invoice 42', lines: [[3 * HOUR, 'me', 'Paid.']] });
    const said = async (left: CommsItem[]) => {
      vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf(left) });
      const view = await archiving([dana, mail]);
      await act(async () => view.now()!.onAll());
      return toast.toasts()[0]!.description;
    };
    expect(await said([closed(dana), mail])).toBe('Everything else with Dana stays under All.');
    expect(await said([closed(dana), closed(mail)])).toBe('Dana comes back with the next message.');
  });

  it('can put away only the draft, when there is something else beside it', async () => {
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    const both = await archiving([dana, answer]);
    await act(async () => both.now()!.onDrafts!());
    expect(confirm.mock.calls.map(([id]) => id)).toEqual(['answer']);
    expect((await archiving([answer])).now()!.onDrafts).toBeNull();
    expect((await archiving([mira])).now()!.onDrafts).toBeNull();
  });

  it('leaves the words of a copied draft alone that closed and waits for its answer', async () => {
    vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    const [copied, older] = ['copied', 'older'].map((id) => draft({ id, contact: 'Dana Reyes', threadId: answer.threadId }));
    rememberTyped(copied!, { text: 'Thursday, gladly.' });
    rememberTyped(older!, { text: 'Wednesday.' });
    holdDraft(copied!.id);
    const view = await archiving([dana, answer]);
    await act(async () => view.now()!.onDrafts!());
    expect([typedForDraft(copied!)?.text, typedForDraft(older!)]).toEqual(['Thursday, gladly.', null]);
    endDraft(copied!.id);
  });

  it('asks nothing about a copied draft that was put away here', async () => {
    vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    holdDraft(answer.id, { mayBeOut: true });
    const view = await archiving([dana, answer]);
    await act(async () => view.now()!.onAll());
    expect(isDraftHeld(answer.id)).toBe(false);
  });

  it('leaves the draft that nobody has read behind one that closed, and says that they stay', async () => {
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    const copied = draft({ id: 'copied', contact: 'Dana Reyes', minutesAgo: 20 });
    const view = await archiving([], closedMeanwhile(copied, [dana, answer]));
    expect(view.now()!.onDrafts).toBeNull();
    await act(async () => view.now()!.onAll());
    expect(confirm.mock.calls.map(([id]) => id)).toEqual(['dana']);
    expect(toast.toasts()[0]!.description).toBe('Everything else with Dana stays under All.');
    // With nothing else there it has nothing to put away
    expect((await archiving([], closedMeanwhile(copied, [answer]))).now()).toBeNull();
  });

  it('says so when the first went away and the next was refused', async () => {
    vi.spyOn(api, 'confirmComms')
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotOf([]) })
      .mockRejectedValueOnce(new Error('The draft changed.'));
    const view = await archiving([dana, answer]);
    await act(async () => view.now()!.onAll());
    expect(toast.error).toHaveBeenCalledWith('Only a part was archived', { description: 'The draft changed.' });
    expect(view.onArchived).not.toHaveBeenCalled();
  });

  it('stops at the first refusal and moves on to nobody', async () => {
    const confirm = vi.spyOn(api, 'confirmComms').mockRejectedValue(new Error('A new message came in.'));
    const view = await archiving([dana, answer]);
    await act(async () => view.now()!.onAll());
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('Not archived', { description: 'A new message came in.' });
    expect(view.onArchived).not.toHaveBeenCalled();
  });

  it('waits while a reply is on its way, while putting only a draft away still works', async () => {
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([]) });
    const sending: CommsItem = {
      ...dana,
      linkedReply: {
        connectorId: 'slack', generation: 1, recipient: 'D1', subject: 'Sketch',
        outgoing: { id: 'on-its-way', text: 'On it.', at: ago(0), goesAt: ago(0), state: 'waiting' },
      },
    };
    const both = await archiving([sending, answer]);
    expect(both.now()!.held).toBe(true);
    await act(async () => both.now()!.onAll());
    expect(confirm).not.toHaveBeenCalled();
    expect(toast.toasts()[0]).toMatchObject({
      title: 'Your reply is still on its way',
      description: 'Archive the conversation once it is out, or take the reply back first.',
    });
    // Putting only the draft away still works
    await act(async () => both.now()!.onDrafts!());
    expect(confirm.mock.calls.map(([id]) => id)).toEqual(['answer']);

    // Without a draft the Archive button is aria-disabled and explains why in its tooltip
    const only = await archiving([sending]);
    const header = await mount(() => ConversationHeader({
      person: directoryOf([sending]).people[0]!, groupLabel: null, facts: null, layout: 'wide', place: 0, total: 1,
      canStep: { prev: false, next: false }, onStep: () => {}, onBack: null, onAbout: null, aboutOpen: false,
      threadLink: null, archive: only.now(),
    }));
    let archiveButton: ReactNode = null;
    find(header.now(), (props, type) => {
      if (props.archive === only.now() && typeof type === 'function') {
        archiveButton = (type as (p: unknown) => ReactNode)(props);
        return true;
      }
      return false;
    });
    const tip = find(archiveButton, (props) => props.content === 'You can archive this once your reply is out');
    expect(tip).not.toBeNull();
    expect(withData(archiveButton, 'data-archive')!['aria-disabled']).toBe(true);
    expect(withData(archiveButton, 'data-archive')!.disabled).toBe(false);
  });
});

describe('Dismiss', () => {
  const answer = draft({ id: 'answer', contact: 'Dana Reyes' });
  const dismissed = (item: CommsItem): CommsItem => ({ ...item, state: 'waiting', waitReason: 'dismissed' });
  async function dismissing(items: CommsItem[], { tab = 'waiting_on_you' as PeopleTab, channel = 'all' as ChannelFilter } = {}) {
    const directory = directoryOf(items);
    const [onSnapshot, onDismissed] = [vi.fn(), vi.fn()];
    const hits = listPeople(directory, { tab, channel, query: '', sort: 'newest' });
    const hook = await mount(() => {
      const { view } = useOpenConversation({ directory, items: directory.items, hits, tab, channel, selectedId: null, onSelectId: () => {}, openFirst: true });
      return {
        view,
        hits,
        dismiss: useDismiss({ view, directory, tab, group: 'all', channel, onSnapshot, onDismissed }),
      };
    });
    return { ...hook, onSnapshot, onDismissed };
  }

  it('dismisses waiting messages only, leaves drafts alone, advances, and restores on Undo', async () => {
    const afterDismiss = snapshotOf([dismissed(dana), answer, mira]);
    const afterUndo = snapshotOf([dana, answer, mira]);
    const confirm = vi.spyOn(api, 'confirmComms')
      .mockResolvedValueOnce({ ok: true, snapshot: afterDismiss })
      .mockResolvedValueOnce({ ok: true, snapshot: afterUndo });
    const view = await dismissing([dana, answer, mira]);
    await act(async () => view.now().dismiss.conversation!.onDismiss());
    expect(confirm.mock.calls.map(([id, action, , opts]) => [id, action, opts])).toEqual([
      ['dana', 'dismiss', { expectedBodyHash: sha256Hex(dana.fullText), expectedEventId: 'dana-m1', expectedLastInboundAt: ago(30) }],
    ]);
    expect(view.onDismissed).toHaveBeenCalledTimes(1);
    const notice = toast.toasts()[0]!;
    expect(notice.title).toBe('Dismissed');
    expect(notice.description).toBe('Dana stays under All and comes back with the next message.');
    expect(notice.action?.label).toBe('Undo');

    await act(async () => void notice.action!.onAction!({} as never, {} as never));
    expect(confirm.mock.calls[1]).toEqual([
      'dana', 'undismiss', undefined, { expectedEventId: 'dana-m1', expectedLastInboundAt: ago(30) },
    ]);
    expect(view.onSnapshot).toHaveBeenLastCalledWith(afterUndo);
  });

  it('dismisses a different row without moving away from the open conversation', async () => {
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([dana, dismissed(mira)]) });
    const view = await dismissing([dana, mira]);
    const miraPerson = view.now().hits.find(({ person }) => person.name === 'Mira Holt')!.person;
    await act(async () => view.now().dismiss.dismissPerson(miraPerson));
    expect(confirm.mock.calls.map(([id, action]) => [id, action])).toEqual([['mira', 'dismiss']]);
    expect(view.onDismissed).not.toHaveBeenCalled();
  });

  it('dismisses all waiting channels of a person from their row, and stops on a 409 without moving on', async () => {
    const danaMail = chat({ id: 'dana-mail', contact: 'Dana Reyes', channel: 'Email', subject: 'Invoice', lines: [[20, 'them', 'Can you send it?']] });
    const confirm = vi.spyOn(api, 'confirmComms')
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotOf([dismissed(dana), danaMail]) })
      .mockRejectedValueOnce(new Error('A newer message arrived. Review the conversation first.'));
    const view = await dismissing([dana, danaMail]);
    await act(async () => view.now().dismiss.dismissPerson(view.now().hits[0]!.person));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(view.onDismissed).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'Only a part was dismissed',
      expect.objectContaining({ description: 'A newer message arrived. Review the conversation first.' })
    );
  });

  it('continues Undo across remaining channels after a 409 and offers Try again for failed items', async () => {
    const danaMail = chat({ id: 'dana-mail', contact: 'Dana Reyes', channel: 'Email', subject: 'Invoice', lines: [[20, 'them', 'Can you send it?']] });
    const confirm = vi.spyOn(api, 'confirmComms')
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotOf([dismissed(dana), danaMail]) })
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotOf([dismissed(dana), dismissed(danaMail)]) })
      .mockRejectedValueOnce(new Error('A newer message arrived. Review the conversation first.'))
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotOf([dismissed(dana), danaMail]) })
      .mockResolvedValueOnce({ ok: true, snapshot: snapshotOf([dana, danaMail]) });
    const view = await dismissing([dana, danaMail]);
    await act(async () => view.now().dismiss.dismissPerson(view.now().hits[0]!.person));
    const dismissToast = toast.toasts()[0]!;
    await act(async () => void dismissToast.action!.onAction!({} as never, {} as never));
    // Both undismiss requests were attempted despite the first returning 409 (newest conversation first: dana-mail, then dana)
    expect(confirm.mock.calls.slice(2, 4).map(([id, action]) => [id, action])).toEqual([
      ['dana-mail', 'undismiss'],
      ['dana', 'undismiss'],
    ]);
    const errorCall = vi.mocked(toast.error).mock.calls.at(-1)!;
    expect(errorCall[0]).toBe('Only a part was put back');
    const retryAction = (errorCall[1] as { action?: { label: string; onAction: (e: never, p: never) => void } }).action;
    expect(retryAction?.label).toBe('Try again');
    // Try again retries only the failed item, not dana
    await act(async () => void retryAction!.onAction({} as never, {} as never));
    expect(confirm.mock.calls.slice(4).map(([id, action]) => [id, action])).toEqual([['dana-mail', 'undismiss']]);
  });

  it('blocks a rapid second row dismiss on the next person within the cooldown window when a row leaves Waiting on you', async () => {
    vi.useFakeTimers();
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({ ok: true, snapshot: snapshotOf([dismissed(dana), mira]) });
    const view = await dismissing([dana, mira]);
    const [first, second] = view.now().hits.map(({ person }) => person);
    await act(async () => view.now().dismiss.dismissRow(first!));
    await act(async () => view.now().dismiss.dismissRow(second!));
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    await act(async () => view.now().dismiss.dismissRow(second!));
    expect(confirm).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('does not block row clicks after a failed Dismiss or under All where rows stay in place', async () => {
    vi.useFakeTimers();
    const confirm = vi.spyOn(api, 'confirmComms')
      .mockRejectedValueOnce(new Error('Could not reach server'))
      .mockResolvedValue({ ok: true, snapshot: snapshotOf([dismissed(dana), mira]) });
    const waitingView = await dismissing([dana, mira], { tab: 'waiting_on_you' });
    const [first, second] = waitingView.now().hits.map(({ person }) => person);
    await act(async () => waitingView.now().dismiss.dismissRow(first!));
    // Failed dismiss must not engage the cooldown
    await act(async () => waitingView.now().dismiss.dismissRow(second!));
    expect(confirm).toHaveBeenCalledTimes(2);
    await waitingView.unmount();

    confirm.mockClear();
    const allView = await dismissing([dana, mira], { tab: 'all' });
    const [allFirst, allSecond] = allView.now().hits.map(({ person }) => person);
    await act(async () => allView.now().dismiss.dismissRow(allFirst!));
    await act(async () => allView.now().dismiss.dismissRow(allSecond!));
    expect(confirm).toHaveBeenCalledTimes(2);
    await allView.unmount();
    vi.useRealTimers();
  });
});
