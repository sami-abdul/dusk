import type { CommsAbout, CommsOpenPoint } from '@dusk/shared';
import { act, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from '@/components/CommandPalette';
import { CommsView } from '@/components/CommsView';
import { useCommsKeys } from '@/components/comms/useCommsKeys';
import { AboutPanel } from '@/components/comms/AboutPanel';
import { ConversationColumn, type ConversationColumnProps } from '@/components/comms/ConversationColumn';
import { PersonRow } from '@/components/comms/PersonRow';
import { PeopleColumn, type PeopleColumnProps } from '@/components/comms/PeopleColumn';
import { LostConversationPane, Nobody, NoRows } from '@/components/comms/states';
import { api } from '@/lib/api';
import { computeRailBadges } from '@/lib/badges';
import { aboutFromPage } from '@/lib/comms-about';
import { commsApi } from '@/lib/comms-api';
import { endDraft, holdDraft, isDraftHeld, rememberDraft } from '@/lib/comms-held-drafts';
import { closedDrafts } from '@/lib/comms-people';
import { lockReply, readReplyLock } from '@/lib/comms-reply-lock';
import { readReply, writeReply } from '@/lib/comms-typed';
import { FluidProvider } from '@/lib/fluid-provider';
import type { CommsItem } from '@/lib/types';
import { ago, chat, DAY, directoryOf, draft, draftCard, HOUR, NOW, snapshotOf } from '@/lib/__tests__/comms-builders';
import { find, installBrowser, mount } from './harness';

const dana = chat({ id: 'dana', contact: 'Dana Reyes', lines: [[30, 'them', 'Does Thursday work?']] });
const danaMail = chat({ id: 'dana-mail', contact: 'Dana Reyes', channel: 'Outlook', lines: [[HOUR, 'them', 'The invoice is attached.']] });
const mira = chat({ id: 'mira', contact: 'Mira Holt', lines: [[2 * HOUR, 'me', 'I will send the plan tonight.']] });
const tom = draft({ id: 'tom', contact: 'Tom Becker' });
const eli = draft({ id: 'eli', contact: 'Eli Novak' });

/** A chat in a linked account that was closed: by an answer from here, or by Archive. */
const closed = (id: string, contact: string, minutesAgo: number, answered: boolean) => chat({
  id, contact, channel: 'Slack', conversationKey: `D-${contact}`, lines: [[HOUR, 'them', 'Does Thursday work?']], state: 'archived', updatedAt: ago(minutesAgo),
  linkedReply: { connectorId: 'slack', generation: 1, recipient: contact, subject: 'x', ...(answered ? { answer: { text: 'Yes', at: ago(minutesAgo) } } : {}) },
});

afterEach(() => void vi.unstubAllGlobals());

function drawn(items: CommsItem[], { phone = false, more = {}, ...props }: Partial<ComponentProps<typeof CommsView>> & {
  phone?: boolean;
  more?: Parameters<typeof snapshotOf>[1];
} = {}) {
  installBrowser({ wide: !phone });
  const snapshot = snapshotOf(items, more);
  const markup = renderToStaticMarkup(
    <CommsView snapshot={snapshot} workspaceFilter="all" onSnapshot={() => {}} nowMs={NOW} {...props} />
  );
  const rows = markup.match(/<button[^>]*data-comms-row[\s\S]*?<\/button>/g) ?? [];
  return { snapshot, markup, rows, count: (tab: string) => Number(markup.match(new RegExp(`data-tab="${tab}" data-count="(\\d+)"`))?.[1]) };
}

describe('the Comms screen', () => {
  it('counts people, and the badge says the same', () => {
    const more = { cards: [draftCard(eli)] };
    const screen = drawn([dana, danaMail, mira, tom, eli], { more });
    expect([screen.count('waiting_on_you'), screen.count('drafts'), screen.count('all')]).toEqual([1, 1, 4]);
    expect(computeRailBadges(screen.snapshot, 'all', NOW).comms.count).toBe(1);
    // A server from before people were grouped
    const older = { ...screen.snapshot, people: undefined };
    expect(computeRailBadges(older, 'all', NOW).comms.count).toBe(1);
  });

  it('shows one row per person, over all their channels, and says whose turn it is', () => {
    const { rows } = drawn([dana, danaMail, mira, tom, eli], { initialTab: 'all', more: { cards: [draftCard(eli)] } });
    const turnOf = (name: string) => rows.find((row) => row.includes(name))?.match(/data-turn="\w+"[^>]*>([^<]+)</)?.[1];
    expect(rows).toHaveLength(4);
    expect(['Dana Reyes', 'Mira Holt', 'Tom Becker', 'Eli Novak'].map(turnOf)).toEqual(['Your turn', 'Their turn', 'Draft', 'In Needs you']);
  });

  it('opens the first person beside the list, and on a phone only the list', () => {
    expect(drawn([dana, mira]).markup).toContain('data-comms-detail="true" data-comms-id="dana"');
    const phone = drawn([dana, mira], { phone: true });
    expect(phone.rows).toHaveLength(1);
    expect(phone.markup).not.toContain('data-comms-detail');
  });

  it('starts on the conversation that a card names', () => {
    const { markup } = drawn([dana, mira], { jumpRequest: { commsId: 'mira', nonce: 1 }, selectedId: 'mira' });
    expect(markup).toContain('data-comms-tab="all"');
    expect(markup).toContain('data-comms-id="mira"');
  });

  it('opens an archived conversation for an entry of Recent activity, while a link says that it is over', () => {
    const items = [dana, closed('kim', 'Kim Lund', 5, false)];
    const led = (jump: { tab?: 'all' }) => drawn(items, { selectedId: 'kim', jumpRequest: { commsId: 'kim', nonce: 1, ...jump } }).markup;
    expect(led({ tab: 'all' })).toContain('data-comms-detail="true" data-comms-id="kim"');
    expect(led({ tab: 'all' })).not.toContain('data-comms-missing');
    expect(led({})).toContain('data-comms-missing="archived"');
  });

  it('offers the next person once the open one was answered from here, also under All', () => {
    const kim = chat({ id: 'kim', contact: 'Kim Lund', lines: [[3 * HOUR, 'them', 'Any news?']] });
    const offered = (first: CommsItem) => drawn([first, kim], { initialTab: 'all' }).markup.match(/data-open-next[^>]*>[\s\S]*?(Next: \w+)/)?.[1];
    expect([offered(closed('answered', 'Dana Reyes', 5, true)), offered(dana)]).toEqual(['Next: Kim', undefined]);
  });

  it('says when the messages were last checked, also while the server is away, and hides it with no account connected', () => {
    expect(drawn([dana], { more: { syncedAt: ago(5) } }).markup).toMatch(/Last checked [^<]*5/);
    expect(drawn([dana], { offline: true, more: { syncedAt: ago(5) } }).markup).toMatch(/Last checked [^<]*5/);
    const empty = drawn([], { more: { syncedAt: ago(5) } }).markup;
    expect(empty).not.toContain('Last checked');
    expect(empty).not.toContain('Check now');
  });

  it('never says that nobody is there while people are', () => {
    const quiet = drawn([mira]);
    expect(quiet.markup).toContain('data-comms-empty="waiting"');
    expect(quiet.markup).toContain('See everyone (1)');
    // Before it is known whether an account is connected it claims nothing
    expect(drawn([]).markup).toContain('data-comms-empty="asking"');
  });

  it('settles a reply that was marked as not sure after the state that shows it, though no message came since', async () => {
    installBrowser();
    const answered = chat({ id: 'dana', contact: 'Dana Reyes', lines: [[30, 'them', 'Does Thursday work?'], [1, 'me', 'It does.']] });
    writeReply(answered, 'It does.');
    const state = snapshotOf([answered]);
    const show = (snapshot: typeof state) => () => CommsView({ snapshot, workspaceFilter: 'all', onSnapshot: () => {}, nowMs: NOW });
    const screen = await mount(show(state));
    await act(async () => void lockReply('dana', ago(1)));
    await screen.again(show({ ...state, syncedAt: ago(0) }));
    expect([readReply(answered), readReplyLock('dana')]).toEqual(['', null]);
    await screen.unmount();
  });

  it('names what is on the screen, and comes back to it on the same list', async () => {
    const onShown = vi.fn();
    const show = (more: Partial<ComponentProps<typeof CommsView>>) => () =>
      CommsView({ snapshot: snapshotOf([dana, mira, tom]), workspaceFilter: 'all', onShown, onSnapshot: () => {}, nowMs: NOW, ...more });
    installBrowser();
    // Next to the list, also the one that opened without a press.
    const wide = await mount(show({ initialTab: 'drafts' }));
    expect(onShown).toHaveBeenLastCalledWith({ tab: 'drafts', itemId: 'tom' });
    await wide.again(show({ selectedId: 'mira', jumpRequest: { commsId: 'mira', nonce: 1, tab: 'waiting_on_you' } }));
    expect(onShown).toHaveBeenLastCalledWith({ tab: 'waiting_on_you', itemId: 'mira' });
    await wide.unmount();
    expect(onShown).toHaveBeenLastCalledWith({ itemId: null });

    // One column, in a window that is no phone.
    Object.assign(window, { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), history: { state: null, pushState() {}, back() {} } });
    const narrow = await mount(show({ selectedId: 'mira' }));
    expect(onShown).toHaveBeenLastCalledWith({ tab: 'waiting_on_you', itemId: null });
    await narrow.again(show({ selectedId: 'mira', jumpRequest: { commsId: 'mira', nonce: 2 } }));
    expect(onShown).toHaveBeenLastCalledWith({ tab: 'all', itemId: 'mira' });
    await narrow.unmount();
  });

  describe('with a draft that closed after it was copied', () => {
    const copied = draft({ id: 'copied', contact: 'Jonas Weber', minutesAgo: 20 });
    const after = [{ ...copied, state: 'archived' as const }, tom, dana];
    /** What the composer does when the draft opens and the operator copies it. */
    const copy = (...others: CommsItem[]) => {
      rememberDraft({ item: copied, person: directoryOf([copied, ...others]).people[0]!, place: 'here' });
      holdDraft(copied.id, { mayBeOut: true });
    };
    afterEach(() => endDraft(copied.id));

    it('asks in the row, and counts it as a draft', () => {
      copy();
      const { rows, count, markup } = drawn(after, { initialTab: 'drafts' });
      const row = rows.find((entry) => entry.includes('Jonas Weber'))!;
      expect(row.match(/data-turn="draft"[^>]*>([^<]+)</)?.[1]).toBe('Sent?');
      expect(row).toContain('Draft: ');
      expect(row).not.toContain('Not sent');
      expect(['waiting_on_you', 'drafts', 'all'].map(count)).toEqual([1, 2, 3]);
      expect(rows).toHaveLength(2);
      expect(markup).toContain('data-comms-tab="drafts"');
    });

    it('marks the channel it asks in, also from another conversation with them', () => {
      const mail = chat({ id: 'jonas-mail', contact: 'Jonas Weber', channel: 'Outlook', lines: [[HOUR, 'me', 'The plan is attached.']] });
      const marked = (items: CommsItem[]) => (drawn(items, { initialTab: 'all', selectedId: mail.id }).markup.match(/<button[^>]*data-channel="[\s\S]*?<\/button>/g) ?? [])
        .map((tab) => [tab.match(/data-channel="([^"]+)"/)![1], tab.includes('data-waits')]);
      expect(marked([copied, mail])).toEqual([[copied.channel, false], ['Outlook', false]]);
      copy(mail);
      expect(marked([...after, mail])).toEqual([[copied.channel, true], ['Outlook', false]]);
    });

    it('says nothing of it while its group is hidden', () => {
      copy();
      const hiding = (...hiddenContextIds: string[]) =>
        drawn([], { initialTab: 'all', more: { contextVisibility: { contexts: [], hiddenContextIds } } as never }).count('all');
      expect([hiding('studio'), hiding('northwind')]).toEqual([0, 1]);
    });

    it('is over once another device confirmed it, but not before a slide from here has its answer', async () => {
      installBrowser();
      copy();
      const sent = [{ ...copied, state: 'approved' as const }, tom];
      const show = () => CommsView({ snapshot: snapshotOf(sent), workspaceFilter: 'all', onSnapshot: () => {}, nowMs: NOW });
      holdDraft(copied.id, { unheard: true });
      const screen = await mount(show);
      expect(isDraftHeld(copied.id)).toBe(true);
      await act(async () => holdDraft(copied.id, { unheard: false }));
      expect(isDraftHeld(copied.id)).toBe(false);
      await screen.unmount();
    });

    it('keeps the question for someone who looks at somebody else first, and lets go of them with the answer', async () => {
      installBrowser();
      const read = vi.spyOn(commsApi, 'item').mockResolvedValue({ item: copied, person: null });
      const show = (items: CommsItem[]) => () => CommsView({ snapshot: snapshotOf(items), workspaceFilter: 'all', initialTab: 'drafts', onSnapshot: () => {}, nowMs: NOW });
      const screen = await mount(show([copied]));
      const list = () => find(screen.now(), (_, kind) => kind === PeopleColumn) as unknown as PeopleColumnProps | null;
      const open = () => (find(screen.now(), (_, kind) => kind === ConversationColumn) as unknown as ConversationColumnProps).view;
      const names = () => list()?.hits.map(({ person }) => person.name);
      const go = (name: string) => act(async () => list()!.onOpen(list()!.hits.find(({ person }) => person.name === name)!));
      await act(async () => copy());
      await screen.again(show(after));
      expect([names(), open().person.name, open().status, [...closedDrafts(open().thread)]]).toEqual([['Tom Becker', 'Jonas Weber'], 'Jonas Weber', 'open', ['copied']]);
      await go('Tom Becker');
      expect([names(), open().person.name]).toEqual([['Tom Becker', 'Jonas Weber'], 'Tom Becker']);
      await go('Jonas Weber');
      expect([open().status, [...closedDrafts(open().thread)]]).toEqual(['open', ['copied']]);
      // The server has it as it is now, and here it stands as it last looked
      await screen.again(show([tom, dana]));
      expect([...closedDrafts(open().thread)]).toEqual(['copied']);
      expect(read).not.toHaveBeenCalled();
      await act(async () => endDraft(copied.id));
      expect([names(), open().person.name, open().status]).toEqual([['Tom Becker'], 'Jonas Weber', 'gone']);
      await screen.unmount();
      read.mockRestore();
    });

    it('asks in the panel too, over what the server says of them', async () => {
      vi.useFakeTimers();
      installBrowser();
      const person = directoryOf([copied]).people[0]!;
      const server: CommsAbout = {
        ...aboutFromPage(person, []), status: { line: 'You wrote last. They have not answered yet.', since: null, tone: 'calm' }, facts: [{ label: 'Email', value: 'jonas@northwind.example' }],
      };
      vi.stubGlobal('fetch', async (url: string) => (url.endsWith('/about') ? Response.json(server) : Response.error()));
      copy();
      const screen = await mount(() => CommsView({ snapshot: snapshotOf(after), workspaceFilter: 'all', initialTab: 'drafts', selectedId: copied.id, onSnapshot: () => {}, nowMs: NOW }));
      await act(async () => vi.advanceTimersByTimeAsync(100));
      const { about } = find(screen.now(), (_, kind) => kind === AboutPanel) as unknown as { about: CommsAbout };
      expect([about.status.line, about.facts]).toEqual(['A draft closed. Say in the conversation whether you sent it.', server.facts]);
      await screen.unmount();
      vi.useRealTimers();
    });

    it('asks the server about them again when the draft closes and when it is over, also between two syncs', async () => {
      vi.useFakeTimers();
      installBrowser();
      const ready = 'A draft for them is ready to check. Nothing has been sent.';
      const server: CommsAbout = {
        ...aboutFromPage(directoryOf([copied]).people[0]!, []), status: { line: ready, since: null, tone: 'attention' },
        draft: { itemId: copied.id, state: 'Ready to check', madeAt: copied.updatedAt, line: copied.fullText },
      };
      const fetched = vi.fn(async (url: string) => (url.endsWith('/about') ? Response.json(server) : Response.error()));
      vi.stubGlobal('fetch', fetched);
      const show = (items: CommsItem[]) => () =>
        CommsView({ snapshot: snapshotOf(items), workspaceFilter: 'all', initialTab: 'drafts', selectedId: copied.id, onSnapshot: () => {}, nowMs: NOW });
      const screen = await mount(show([copied]));
      const said = async () => {
        await act(async () => vi.advanceTimersByTimeAsync(100));
        const { about } = find(screen.now(), (_, kind) => kind === AboutPanel) as unknown as { about: CommsAbout };
        return [about.status.line, about.draft?.line];
      };
      copy();
      expect(await said()).toEqual([ready, copied.fullText]);
      fetched.mockImplementation(async () => Response.json({ error: 'This person is no longer in Comms.' }, { status: 404 }));
      await screen.again(show([]));
      expect(await said()).toEqual(['A draft closed. Say in the conversation whether you sent it.', undefined]);
      await act(async () => endDraft(copied.id));
      expect(await said()).toEqual(['Closed. This is how it last looked.', undefined]);
      await screen.unmount();
      vi.useRealTimers();
    });
  });

  it('shows Dismiss on waiting rows on pointer screens and on the Your turn line everywhere, without crowding phone rows', () => {
    const desktop = drawn([dana, mira], { initialTab: 'all' });
    const rowButtons = desktop.markup.match(/data-comms-dismiss="row"/g) ?? [];
    expect(rowButtons).toHaveLength(1);
    expect(desktop.markup).toContain('aria-label="Dismiss Dana Reyes"');
    expect(desktop.markup).not.toContain('aria-label="Dismiss Mira Holt"');
    expect(desktop.markup).toContain('data-comms-dismiss="conversation"');

    // On a phone, rows stay uncrowded while the open conversation's "Your turn" line keeps Dismiss
    const phoneList = drawn([dana, mira], { phone: true });
    expect(phoneList.markup).not.toContain('data-comms-dismiss="row"');
    const phoneDetail = drawn([dana, mira], { phone: true, jumpRequest: { commsId: 'dana', nonce: 1 }, selectedId: 'dana' });
    expect(phoneDetail.markup).toContain('data-comms-dismiss="conversation"');
  });

  it('hides row Dismiss, Your turn, and waiting time under All when a group or channel filter leaves only resting conversations for that person', async () => {
    // Group filter within one workspace: Dana waits in studio (2 days ago), rests in northwind (1h ago)
    const danaStudioWait = chat({
      id: 'dana-st',
      workspace: 'studio',
      groupId: 'studio',
      contact: 'Dana Reyes',
      lines: [[2 * DAY, 'them', 'Does Thursday work?'], [30, 'them', 'Checking in again.']],
    });
    const danaNorthwind = chat({
      id: 'dana-nw',
      workspace: 'studio',
      groupId: 'northwind',
      contact: 'Dana Reyes',
      channel: 'Email',
      subject: 'Invoice',
      lines: [[HOUR, 'me', 'Sent it over.']],
    });
    const byGroup = drawn([danaStudioWait, danaNorthwind], { initialTab: 'all', workspaceFilter: 'northwind' });
    expect(byGroup.markup).toContain('Dana Reyes');
    expect(byGroup.markup).not.toContain('data-comms-dismiss="row"');
    expect(byGroup.markup).not.toContain('data-turn="you"');
    expect(byGroup.markup).not.toContain('data-row-waits');
    expect(byGroup.markup).toContain('data-turn="them"');
    expect(byGroup.markup).toContain('data-next="them"');
    expect(byGroup.markup).toContain('data-attention="quiet"');

    // Channel filter: Dana waits on WhatsApp (2 days ago), rests on Email (1h ago)
    installBrowser();
    const danaQuietMail = chat({ id: 'dana-mail-q', contact: 'Dana Reyes', channel: 'Email', subject: 'Invoice', lines: [[HOUR, 'me', 'Sent it over.']] });
    const dir = directoryOf([danaStudioWait, danaQuietMail]);
    const filteredRow = renderToStaticMarkup(
      <PersonRow
        hit={{ person: dir.people[0]!, found: null }}
        index={0}
        selected={false}
        nowMs={NOW}
        query=""
        sort="newest"
        inNeedsYou={new Set()}
        groupLabel={null}
        group="all"
        channel="Email"
        items={dir.items}
        registerItem={() => {}}
        onOpen={() => {}}
      />
    );
    expect(filteredRow).not.toContain('data-turn="you"');
    expect(filteredRow).not.toContain('data-row-waits');
    expect(filteredRow).not.toContain('data-comms-dismiss="row"');
    expect(filteredRow).toContain('data-turn="them"');
    expect(filteredRow).toContain('data-next="them"');

    const screen = await mount(() =>
      CommsView({ snapshot: snapshotOf([danaStudioWait, danaQuietMail]), workspaceFilter: 'all', initialTab: 'all', onSnapshot: () => {}, nowMs: NOW })
    );
    const list = () => find(screen.now(), (_, kind) => kind === PeopleColumn) as unknown as PeopleColumnProps;
    expect(list().canDismiss!(list().hits[0]!.person)).toBe(true);
    await act(async () => list().onChannel('Email'));
    expect(list().hits.map(({ person }) => person.name)).toEqual(['Dana Reyes']);
    expect(list().canDismiss!(list().hits[0]!.person)).toBe(false);
    await screen.unmount();
  });

  it('dismisses the focused row in two-column mode when E is pressed on somebody else', async () => {
    installBrowser();
    const miraWaiting = chat({ id: 'mira-w', contact: 'Mira Holt', lines: [[20, 'them', 'Can you look?']] });
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({
      ok: true,
      snapshot: snapshotOf([dana, { ...miraWaiting, state: 'waiting', waitReason: 'dismissed' }]),
    });
    const fakeFocusedRow = {
      dataset: { personId: 'person_mira-w' },
      closest(selector: string) {
        return selector.includes('[data-comms-row]') ? this : null;
      },
    };
    vi.stubGlobal('Element', class {});
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', {
      activeElement: fakeFocusedRow,
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    });
    const screen = await mount(() =>
      CommsView({ snapshot: snapshotOf([dana, miraWaiting]), workspaceFilter: 'all', onSnapshot: () => {}, nowMs: NOW })
    );
    // Resolve Mira's actual personId from the rendered directory so activeElement matches her row
    const peopleProps = find(screen.now(), (_, kind) => kind === PeopleColumn) as unknown as PeopleColumnProps;
    const miraId = peopleProps.hits.find(({ person }) => person.name === 'Mira Holt')!.person.id;
    fakeFocusedRow.dataset.personId = miraId;
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
        key: 'e', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false,
      }));
    });
    expect(confirm).toHaveBeenCalledWith('mira-w', 'dismiss', undefined, expect.anything());
    await screen.unmount();
    confirm.mockRestore();
  });

  it('does not dismiss the hidden conversation when E is pressed over a LostConversationPane', async () => {
    installBrowser();
    const confirm = vi.spyOn(api, 'confirmComms').mockResolvedValue({
      ok: true,
      snapshot: snapshotOf([dana]),
    });
    vi.stubGlobal('Element', class {});
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', {
      activeElement: null,
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
    });
    const archivedMira = closed('mira-old', 'Mira Holt', 30, false);
    const screen = await mount(() =>
      CommsView({
        snapshot: snapshotOf([dana, archivedMira]),
        workspaceFilter: 'all',
        jumpRequest: { commsId: 'mira-old', nonce: 1 },
        onSnapshot: () => {},
        nowMs: NOW,
      })
    );
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), {
        key: 'e', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false,
      }));
    });
    expect(confirm).not.toHaveBeenCalled();
    await screen.unmount();
    confirm.mockRestore();
  });

  it('binds E in Comms to dismiss what waits, ignoring repeat presses', async () => {
    installBrowser();
    vi.stubGlobal('Element', class {});
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { querySelector: () => null, addEventListener() {}, removeEventListener() {} });
    const onDismiss = vi.fn(() => true);
    const listRef = { current: null };
    const detailRef = { current: null };
    const hook = await mount(() => {
      useCommsKeys({ step: null, dismiss: onDismiss, listRef, detailRef });
      return null;
    });
    const fire = (init: Partial<KeyboardEvent>) => {
      const event = Object.assign(new Event('keydown', { cancelable: true }), {
        key: '',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        ...init,
      });
      window.dispatchEvent(event);
      return event;
    };
    expect(fire({ key: 'e' }).defaultPrevented).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(fire({ key: 'e', repeat: true }).defaultPrevented).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(fire({ key: 'e', shiftKey: true }).defaultPrevented).toBe(false);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await hook.unmount();
  });

  it('draws three hundred people at once in little markup', () => {
    const firsts = ['Ana', 'Bo', 'Cleo', 'Dara', 'Emil', 'Finn', 'Gita', 'Hugo', 'Ines', 'Joris', 'Kim', 'Lea', 'Milo', 'Nora', 'Otto'];
    const lasts = ['Abel', 'Berg', 'Cole', 'Diaz', 'Eker', 'Ford', 'Gale', 'Hahn', 'Ivers', 'Jung', 'Kane', 'Lund', 'Moss', 'Nash', 'Ode', 'Pohl', 'Rowe', 'Sato', 'Thorn', 'Unger'];
    const many = firsts.flatMap((first, i) => lasts.map((last, k) =>
      chat({ id: `p${i}-${k}`, contact: `${first} ${last}`, lines: [[i * 20 + k, 'them', 'Hello there '.repeat(20)]], createdAt: ago(DAY) })));
    const { rows, markup } = drawn(many);
    expect(rows).toHaveLength(300);
    expect(rows.join('').length / 300).toBeLessThan(2_600);
    expect(markup.match(/data-comms-detail="true"/g)).toHaveLength(1);
  });
});

it('lists in the panel what a summary lists, so it agrees with its own status line', () => {
  installBrowser();
  const point = (text: string): CommsOpenPoint => ({ id: text, text, at: ago(HOUR), itemId: 'dana', messageId: 'dana-m1' });
  const summary = { text: 'Dana wants a day.', waitingOnYou: [point('Say whether Thursday works')], waitingOnThem: [], madeAt: ago(5), madeBy: 'Claude', upToMessageId: 'dana-m1' };
  const markup = renderToStaticMarkup(
    <AboutPanel person={directoryOf([dana]).people[0]!} state="ready" nowMs={NOW} onRetry={() => {}} onOpen={() => {}} onThisIsMe={null} about={{
      personId: 'dana', status: { line: 'One thing waits for you.', since: null, tone: 'attention' }, facts: [], draft: null, calls: { next: null, last: null }, work: [],
      waitingOnYou: [point('Does Thursday work?'), point('See you there')], waitingOnThem: [point('Which hall?')], summary,
    }} />
  );
  expect(markup.match(/data-about-point="you"/g)).toHaveLength(1);
  expect(markup).toContain('Say whether Thursday works');
  expect(markup).toContain('You wait for nothing from Dana.');
});

it('finds whoever was answered in the search over everything, and nobody who was put away', () => {
  installBrowser();
  // Archive names the last message of a chat, and an answer from before goes with it
  const snapshot = snapshotOf([closed('answered', 'Dana Reyes', 40, true), closed('answered-before', 'Mira Holt', 40, true), closed('put-away', 'Mira Holt', 5, false)], { trackers: [], recentAudit: [] });
  // Of a person with many conversations the snapshot names only the newest ones
  const cut = {
    ...snapshot,
    people: snapshot.people!.map((person) => ({ ...person, conversations: person.conversations.filter(({ itemId }) => itemId !== 'answered-before') })),
  };
  const nothing = () => {};
  for (const shown of [snapshot, cut]) {
    const markup = renderToStaticMarkup(
      <FluidProvider>
        <CommandPalette open snapshot={shown} onClose={nothing} onNavigate={nothing} onSelectCard={nothing} onSelectComms={nothing} onSyncNow={nothing} onOpenSettings={nothing} />
      </FluidProvider>
    );
    expect(['answered', 'answered-before', 'put-away'].filter((id) => markup.includes(`data-palette-result="${id}"`))).toEqual(['answered']);
  }
});

describe('what an empty place says', () => {
  const nobody = (props: Partial<ComponentProps<typeof Nobody>>) => {
    installBrowser();
    return renderToStaticMarkup(
      <Nobody tab="waiting_on_you" counts={{ waiting_on_you: 0, drafts: 0, all: 3 }} anyone groupLabel={null} inNeedsYou={0}
        syncing={false} onTab={() => {}} onOpenNeedsYou={() => {}} {...props} />
    );
  };

  it('leads to the drafts when nobody waits and an agent wrote some', () => {
    expect(nobody({ counts: { waiting_on_you: 0, drafts: 2, all: 3 } })).toContain('Check 2 drafts');
    expect(nobody({})).not.toContain('data-show-drafts');
    expect(nobody({ groupLabel: 'Studio' })).toContain('Nobody waits on you in Studio');
  });

  it('says where the drafts are when they are cards', () => {
    const drafts = nobody({ tab: 'drafts', inNeedsYou: 1 });
    expect(drafts).toContain('One draft is a card in Needs you. Answer it there.');
    expect(drafts).toContain('Open Needs you');
  });

  it('names the search and the filter that leave nobody', () => {
    installBrowser();
    const rows = (props: Partial<ComponentProps<typeof NoRows>>) => renderToStaticMarkup(
      <NoRows query="" filter={null} tab="waiting_on_you" onClearQuery={() => {}} onClearFilter={() => {}} onTab={() => {}} {...props} />
    );
    expect(rows({ query: ' ports ', filter: 'Slack' })).toContain('Nobody matches “ports” in Slack.');
    expect(rows({ query: 'ports' })).toContain('Search everyone');
    expect(rows({ query: 'ports', tab: 'all' })).not.toContain('Search everyone');
    expect(rows({ filter: 'Slack' })).toContain('Nobody here in Slack.');
  });

  it('says why a named conversation is not there, and offers their other ones', () => {
    installBrowser();
    const lost = (why: ComponentProps<typeof LostConversationPane>['lost']['why'], name: string | null) => renderToStaticMarkup(
      <LostConversationPane lost={{ itemId: 'x', why, person: null }} name={name} onOpenPerson={() => {}} onEveryone={() => {}} onTryAgain={() => {}} />
    );
    expect(lost('archived', 'Dana')).toContain('It comes back with the next message. Dana has other conversations here.');
    expect(lost('archived', 'Dana')).toContain('Open Dana');
    expect(lost('unread', null)).toContain('Try again');
    expect(lost('gone', null)).not.toContain('Try again');
    expect(lost('asking', null)).not.toContain('gone');
  });
});
