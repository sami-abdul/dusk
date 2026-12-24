import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommsView } from '@/components/CommsView';
import { AboutPanel, type AboutPanelProps } from '@/components/comms/AboutPanel';
import { ConversationColumn, type ConversationColumnProps } from '@/components/comms/ConversationColumn';
import { SenderName, useSayWhose, type SayWhose } from '@/components/comms/SenderName';
import { useStoredItems } from '@/components/comms/useStoredItems';
import { forgetAboutForTest } from '@/components/comms/useCommsAbout';
import { MenuItem } from '@/components/comms/controls';
import { toast } from '@/components/liquid-glass/glass-toast';
import { groupChatMessages } from '@/components/chat/grouping';
import { commsApi } from '@/lib/comms-api';
import { buildCommsChat } from '@/lib/comms-people';
import type { CommsItem } from '@/lib/types';
import { ago, chat, DAY, NOW, snapshotOf } from '@/lib/__tests__/comms-builders';
import { find, installBrowser, mount, press } from './harness';

vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn() }) }));

/** Robin Hale is the person, Dana Reyes a client, Lee Park a colleague. */
const byName = { isOperator: true, knownBy: 'name' } as const;
const crew = chat({ id: 'crew', contact: 'Launch crew (group)', lines: [
  [9, 'Dana Reyes', 'Who sends the plan?'],
  [8, 'Robin Hale Moreno', 'I do.', byName],
  [7, 'Robin Hale Moreno', 'By noon.', byName],
  [6, 'me', 'Sent.'],
  [5, 'Lee Park', 'Thanks.'],
] });
const dana = chat({ id: 'dana', contact: 'Dana Reyes', lines: [[30, 'them', 'Does Thursday work?'], [20, 'me', 'It does.'], [10, 'them', 'Great, when?']] });

const drawn = (items: CommsItem[], open: string) => {
  const markup = renderToStaticMarkup(<CommsView snapshot={snapshotOf(items)} workspaceFilter="all" initialTab="all" selectedId={open} onSnapshot={() => {}} nowMs={NOW} />);
  return {
    markup,
    names: [...markup.matchAll(/data-chat-sender="true" data-whose="(\w+)"[^>]*><span[^>]*>([^<]+)</g)].map(([, whose, name]) => [whose, name]),
    sides: [...markup.matchAll(/data-chat-side="(\w+)"/g)].map(([, side]) => side),
  };
};

beforeEach(() => {
  installBrowser();
  forgetAboutForTest();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the person\'s own messages', () => {
  it('stand on the right, with the name on them that only Dusk took for theirs', () => {
    const { names, sides } = drawn([crew], 'crew');
    expect(sides).toEqual(['in', 'out', 'out', 'out', 'in']);
    expect(names).toEqual([['theirs', 'Dana Reyes'], ['mine', 'Robin Hale Moreno'], ['theirs', 'Lee Park']]);
    // One that the tool itself calls theirs starts a group of its own, so the name above says nothing about it
    expect(groupChatMessages(buildCommsChat(crew), NOW).flatMap((row) => (row.type === 'message' ? [row.first] : []))).toEqual([true, true, false, true, true]);
  });

  it('need no name in a chat with one other person', () => {
    expect(drawn([dana], 'dana').names).toEqual([]);
  });

  it('name whoever wrote when the page shows another name above', () => {
    const mail = chat({ id: 'mail', contact: 'Northwind', channel: 'Missive', lines: [[30, 'Robin Hale Moreno <robin@agency.example>', 'Here is the plan.']] });
    expect(drawn([mail], 'mail').names).toEqual([['theirs', 'Robin Hale Moreno']]);
    const lee = chat({ id: 'lee', contact: 'Lee Park', lines: [[30, 'Lee Park (Studio)', 'Hi']] });
    expect(drawn([lee], 'lee').names).toEqual([]);
    const call = chat({ id: 'call', contact: 'Weekly with Lee Park', channel: 'Calls', lines: [[30, 'Call summary', 'We begin in March.']] });
    expect(drawn([call], 'call')).toMatchObject({ names: [], sides: ['in'] });
    // Neither of them is a full name, and they are two names
    const rob = chat({ id: 'rob', contact: 'Northwind', lines: [[30, 'Rob', 'Hi']] });
    expect(drawn([rob], 'rob').names).toEqual([['theirs', 'Rob']]);
  });

  it('offer nothing on a word that a log puts in the place of a name', () => {
    const inbox = chat({ id: 'inbox', contact: 'Northwind', channel: 'Missive', lines: [[30, 'Dana Reyes', 'Can you send the plan?'], [20, 'Teammate', 'Who does it?']] });
    const { markup, names } = drawn([inbox], 'inbox');
    expect(names).toEqual([['theirs', 'Dana Reyes']]);
    expect(markup).toContain('>Teammate<');
    expect(drawn([chat({ id: 'note', contact: 'Northwind', channel: 'Missive', lines: [[30, 'Missive', 'They asked for the plan.']] })], 'note').names).toEqual([]);
    expect(drawn([chat({ id: 'group', contact: 'Market crew (group)', lines: [[30, 'Dana Reyes', 'Who brings the tables?'], [20, 'Group member', 'I can.'], [10, 'Group member 0001', 'Me too.']] })], 'group').names).toEqual([['theirs', 'Dana Reyes']]);
  });
});

describe('"This is me"', () => {
  it('is one press on a name away, and "This is not me" on the other side', async () => {
    const onSay = vi.fn<SayWhose>();
    for (const [mine, label] of [[false, 'This is me'], [true, 'This is not me']] as const) {
      const screen = await mount(() => SenderName({ name: 'Rob H.', mine, onSay }));
      const item = find(screen.now(), (_, kind) => kind === MenuItem);
      expect(item!.label).toBe(label);
      await press(item, 'onSelect');
      expect(onSay).toHaveBeenLastCalledWith('Rob H.', !mine);
      await screen.unmount();
    }
  });

  it('is kept by the server, and Undo brings back what stood before', async () => {
    const [marked, before] = [snapshotOf([dana]), snapshotOf([crew])];
    const say = vi.spyOn(commsApi, 'sayWhose').mockResolvedValueOnce({ before: null, snapshot: marked }).mockResolvedValueOnce({ before: true, snapshot: before });
    const onChanged = vi.fn();
    const hook = await mount(() => useSayWhose(onChanged));
    await act(async () => hook.now()('Rob H.', true));
    expect([say.mock.lastCall, onChanged.mock.lastCall]).toEqual([['Rob H.', true], [marked]]);
    const [title, options] = vi.mocked(toast).mock.lastCall!;
    expect([title, options!.description]).toEqual(['This is you', 'In every conversation, messages from Rob H. now stand on the right.']);
    await act(async () => options!.action!.onAction!({} as never, {} as never));
    expect([say.mock.lastCall, onChanged.mock.lastCall]).toEqual([['Rob H.', null], [before]]);
    expect(toast).toHaveBeenCalledOnce();

    say.mockRejectedValueOnce(new Error('No room left on the disk.'));
    await act(async () => hook.now()('Rob H.', false));
    expect(vi.mocked(toast.error).mock.lastCall).toEqual(['Not kept', { description: 'No room left on the disk.' }]);
    expect(onChanged).toHaveBeenCalledTimes(2);
    await hook.unmount();
  });

  it('is offered in the panel where nobody answered and no message shows a name', async () => {
    const say = vi.spyOn(commsApi, 'sayWhose').mockResolvedValue({ before: null, snapshot: snapshotOf([]) });
    vi.stubGlobal('fetch', async () => Response.error());
    const offered = async (item: CommsItem) => {
      vi.useFakeTimers();
      const screen = await mount(() => CommsView({ snapshot: snapshotOf([item]), workspaceFilter: 'all', initialTab: 'all', selectedId: item.id, onSnapshot: () => {}, nowMs: NOW }));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      const { onThisIsMe } = find(screen.now(), (_, kind) => kind === AboutPanel) as unknown as AboutPanelProps;
      vi.useRealTimers();
      await screen.unmount();
      return onThisIsMe;
    };
    const own = await offered(chat({ id: 'own', contact: 'Rob H.', lines: [[30, 'them', 'Call the printer']] }));
    await act(async () => own!());
    expect(say).toHaveBeenLastCalledWith('Rob H.', true);
    // With an answer in it, or with names on the messages, there is nothing to ask there
    expect([await offered(dana), await offered(crew)]).toEqual([null, null]);
    const call = chat({ id: 'call', contact: 'Rob H.', channel: 'Calls', lines: [[30, 'them', 'Kickoff']] });
    const note = chat({ id: 'note', contact: 'Northwind', channel: 'Missive', lines: [[30, 'Missive', 'They asked for the plan.']] });
    expect([await offered(call), await offered(note)]).toEqual([null, null]);
  });

  it('reads the conversations again that no snapshot carries, and shows them meanwhile', async () => {
    const [before, after] = [chat({ id: 'older', contact: 'Rob H.', lines: [[4 * DAY, 'them', 'Hi']] }), chat({ id: 'older', contact: 'Rob H.', lines: [[4 * DAY, 'me', 'Hi']] })];
    const older = { ...snapshotOf([before]).people![0]!.conversations[0]!, lastActivityAt: ago(4 * DAY) };
    const read = vi.spyOn(commsApi, 'item').mockResolvedValueOnce({ item: before, person: null });
    const nothing = new Map();
    const hook = await mount(() => useStoredItems(nothing));
    const look = () => act(async () => hook.now().read([older]));
    await look();
    await look();
    expect(read).toHaveBeenCalledOnce();
    read.mockResolvedValueOnce({ item: after, person: null });
    await act(async () => hook.now().readAgain());
    expect([hook.now().items.get('older'), hook.now().stateOf(['older'])]).toEqual([before, 'ready']);
    await look();
    expect([read.mock.calls.length, hook.now().items.get('older')]).toEqual([2, after]);
    await hook.unmount();
  });

  it('reads one again that was asked for before the press and came after it', async () => {
    const [before, after] = [chat({ id: 'older', contact: 'Rob H.', lines: [[4 * DAY, 'them', 'Hi']] }), chat({ id: 'older', contact: 'Rob H.', lines: [[4 * DAY, 'me', 'Hi']] })];
    const older = { ...snapshotOf([before]).people![0]!.conversations[0]!, lastActivityAt: ago(4 * DAY) };
    let comes = (_: { item: CommsItem; person: null }) => {};
    const read = vi.spyOn(commsApi, 'item').mockReturnValueOnce(new Promise((resolve) => { comes = resolve; })).mockResolvedValueOnce({ item: after, person: null });
    const nothing = new Map();
    const hook = await mount(() => useStoredItems(nothing));
    const look = () => act(async () => hook.now().read([older]));
    await look();
    await act(async () => hook.now().readAgain());
    await act(async () => comes({ item: before, person: null }));
    expect([hook.now().items.get('older'), hook.now().stateOf(['older'])]).toEqual([before, 'ready']);
    await look();
    await look();
    expect([read.mock.calls.length, hook.now().items.get('older')]).toEqual([2, after]);
    await hook.unmount();
  });

  it('reads what the page read by itself again after a press', async () => {
    vi.useFakeTimers();
    const http = vi.fn(async (_url: string) => Response.error());
    vi.stubGlobal('fetch', http);
    const abouts = () => http.mock.calls.filter(([url]) => String(url).endsWith('/about')).length;
    const onSnapshot = vi.fn();
    const screen = await mount(() => CommsView({ snapshot: snapshotOf([crew]), workspaceFilter: 'all', initialTab: 'all', selectedId: 'crew', onSnapshot, nowMs: NOW }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    const said = snapshotOf([crew]);
    vi.spyOn(commsApi, 'sayWhose').mockResolvedValue({ before: null, snapshot: said });
    const { onSayWhose } = find(screen.now(), (_, kind) => kind === ConversationColumn) as unknown as ConversationColumnProps;
    const before = abouts();
    await act(async () => onSayWhose('Lee Park', true));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect([onSnapshot.mock.lastCall, abouts() - before]).toEqual([[said], 1]);
    await screen.unmount();
    vi.useRealTimers();
  });
});
