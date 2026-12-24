import { BRAND, T3_DOWNLOAD, type DashboardSnapshot, type InboxCard, type MachineHealth, type T3Health } from '@dusk/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, withData, wordsOf } from '@/components/comms/__tests__/harness';
import { InboxView } from '@/components/InboxView';
import { CardDetail } from '@/components/inbox/CardDetail';
import { EmptyInbox, type EmptyInboxWords } from '@/components/inbox/EmptyInbox';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import { FluidProvider } from '@/lib/fluid-provider';

/** What the Inbox says without an open card. "Caught up" is true only as far as T3 can be read. */

afterEach(() => vi.unstubAllGlobals());

const machine = (name: string, patch: Partial<MachineHealth> = {}): MachineHealth => ({
  id: name.toLowerCase(), name, kind: 'desktop', thisDevice: false, state: 'connected', reason: null, route: 'lan', silent: false, lastSuccessAt: null, ...patch,
});
const LAPTOP = machine('Laptop', { thisDevice: true, route: 'local' });
const CLOSED = machine('Laptop', { thisDevice: true, route: null, state: 'asleep', silent: true });
const asleep = (name: string) => machine(name, { route: null, state: 'asleep', silent: true });
const refused = (name: string) => machine(name, { route: null, state: 'refused', silent: true });
const t3 = (state: T3Health['state'], machines: MachineHealth[] = [], patch: Partial<T3Health> = {}): T3Health => ({ state, otherProfile: false, machines, ...patch });

const CLOSED_CARD = {
  id: 'a', workspace: 'work', title: 'Pick the headline', summary: 'Headline 1 or 2', body: '', kind: 'decision', status: 'done', priority: 'normal',
  items: [], metadata: {}, threadId: 't', threadTitle: 'Pick the headline', askCreatedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', dueAt: null,
} as unknown as InboxCard;

const propsFor = (health: T3Health | undefined, patch: Partial<DashboardSnapshot> = {}, workspaceFilter = 'all') => ({
  snapshot: {
    syncedAt: '2026-01-01T00:00:00Z', workspaces: [{ id: 'work', label: 'Work' }], cards: [CLOSED_CARD], trackers: [], workstreams: [], comms: [],
    health: [], subscriptions: [], projects: [], rules: [], voiceStatus: { available: false }, t3: health, ...patch,
  } as unknown as DashboardSnapshot,
  workspaceFilter, selectedCardId: null, jumpRequest: null, paletteOpen: false,
  onSelectCard: () => {}, onSnapshot: () => {}, onOpenHealth: () => {}, onOpenSettings: () => {},
});

/** The words on the screen, and the button to the place where it is fixed. */
function inbox(health: T3Health | undefined, { wide = true, workspace, ...patch }: Partial<DashboardSnapshot> & { wide?: boolean; workspace?: string } = {}) {
  installBrowser({ wide });
  const html = renderToStaticMarkup(<FluidProvider><InboxView {...propsFor(health, patch, workspace)} /></FluidProvider>);
  const part = (name: string) => (html.split(`<${name} `)[1] ?? '').split(`</${name}>`)[0];
  const said = (where: string) => {
    const [, kind, rest] = /data-inbox-empty="(\w+)"([\s\S]*)/.exec(where) ?? [];
    if (!kind) return null;
    const [title, line] = [/<h2 [^>]*>([^<]*)/, /<p [^>]*>([^<]*)/].map((tag) => tag.exec(rest)![1].replaceAll('&#x27;', "'"));
    return [kind, title, line, /data-inbox-fix="[\w-]+"[^>]*>(?:<[^>]*>)*([^<]+)/.exec(rest)?.[1] ?? null];
  };
  return { list: said(part('aside')), card: said(part('section')), html };
}
/** What stands next to the list. On a phone the list is all there is to see, and says the same. */
function says(...of: Parameters<typeof inbox>) {
  const { card } = inbox(...of);
  expect(inbox(of[0], { ...of[1], wide: false }).list).toEqual(card);
  return card!;
}

const LEFT_OUT = { incomplete: true, threadsScanned: 400, threadsOmitted: 8, messageWindowsTruncated: 0, asksOmitted: 0 };

const CAUGHT_UP = ['clear', "You're caught up", 'Nothing waits on your decision right now.', null];
const NOT_CONNECTED = ['fault', 'T3 is not connected', `${BRAND.name} reads your agents from T3. Nothing new comes in until it is connected.`, 'Connect T3'];
const CONNECTING = ['connecting', 'Connecting to T3', 'This can take up to a minute.', null];
const OTHER_T3 = ['fault', `${BRAND.name} was set up with another T3`,
  `It reads nothing from the T3 on this computer. Open the other T3 again, or start ${BRAND.name} with an empty inbox to use this one.`, null];

describe('an Inbox without open cards', () => {
  it.each<[string, T3Health, unknown[]]>([
    ['no T3 is connected', t3('missing'), NOT_CONNECTED],
    ['it still looks for T3', t3('connecting'), CONNECTING],
    ['T3 here is on its way and another machine refused', t3('connecting', [machine('Laptop', { thisDevice: true, state: 'connecting' }), refused('Studio')]), CONNECTING],
    ['T3 on this computer is closed', t3('offline', [CLOSED]),
      ['fault', 'T3 on Laptop does not answer', `If T3 is closed there, open it. ${BRAND.name} connects by itself.`, null]],
    ['another T3 is open on this computer', t3('connecting', [CLOSED, machine('Studio', { state: 'connecting' })], { otherProfile: true }), OTHER_T3],
    ['its only machine must be connected again', t3('offline', [refused('Studio')]),
      ['fault', 'Connect Studio again', 'Its T3 refused. Nothing new comes in from it until then.', 'Connect it again']],
    ['all its machines sleep', t3('offline', [asleep('Studio')]),
      ['offline', 'No machine is connected', 'Nothing new comes in from T3 until one of them is back.', null]],
    ['every machine is turned off', t3('offline', [machine('Studio', { state: 'off' })]),
      ['offline', 'Every machine is turned off', 'Nothing comes in from T3 until you turn one on.', 'Turn one on']],
  ])('says why nothing comes in while %s', (_, health, words) => {
    expect(says(health)).toEqual(words);
  });

  it('says that the person is caught up once T3 is connected', () => {
    expect(says(t3('connected', [LAPTOP]))).toEqual(CAUGHT_UP);
    // Read through its history, and an older server that says nothing about T3
    expect(says(t3('connected'))).toEqual(CAUGHT_UP);
    expect(says(undefined)).toEqual(CAUGHT_UP);
  });

  it('says it once: next to the list, or in the list where that is all there is', () => {
    const wide = inbox(t3('missing'));
    expect(wide.list).toBeNull();
    expect(wide.html).toContain('No open cards in this view.');
    expect(inbox(t3('missing'), { wide: false }).html).not.toContain('No open cards in this view.');
  });

  it('names a machine that is offline while another one answers', () => {
    const line = (...machines: MachineHealth[]) => says(t3('connected', [LAPTOP, ...machines]))[2];
    expect(line(asleep('Studio'))).toBe('Nothing waits on your decision right now. Studio is offline, so nothing new comes in from it.');
    expect(line(asleep('Studio'), asleep('Attic'))).toMatch(/ Studio and Attic are offline, so nothing new comes in from them\.$/);
    expect(line(asleep('Studio'), asleep('Attic'), asleep('Garage'), asleep('Porch'))).toMatch(/ 4 machines are offline, so nothing new comes in from them\.$/);
    // One on its way back, and one that the person turned off
    expect(line(machine('Studio', { state: 'asleep' }), machine('Attic', { state: 'off' }))).toBe(CAUGHT_UP[2]);
  });

  it('names a machine that must be connected again, with a button, because its card comes only later', () => {
    const [kind, title, line, button] = says(t3('connected', [LAPTOP, refused('Studio')]));
    expect([kind, title, button]).toEqual(['clear', "You're caught up", 'Connect it again']);
    expect(line).toBe('Nothing waits on your decision right now. Studio must be connected again, so nothing new comes in from it.');
    expect(says(t3('connected', [LAPTOP, refused('Studio'), refused('Attic'), asleep('Porch')])).slice(2)).toEqual([
      `${CAUGHT_UP[2]} Porch is offline, so nothing new comes in from it. Studio and Attic must be connected again, so nothing new comes in from them.`,
      'Connect them again',
    ]);
  });

  it('names T3 on this computer when it is closed there, because the computer itself is on', () => {
    const closed = 'Nothing waits on your decision right now. T3 on Laptop does not answer, so nothing new comes in from it.';
    expect(says(t3('connected', [CLOSED, machine('Studio')]))).toEqual(['clear', "You're caught up", closed, null]);
    expect(says(t3('connected', [CLOSED, machine('Studio'), asleep('Attic')]))[2]).toBe(`${closed} Attic is offline, so nothing new comes in from it.`);
    // Its threads are still read from its history, so nothing can wait there unseen.
    expect(says(t3('connected', [machine('Laptop', { thisDevice: true, route: null, state: 'history', silent: true })]))).toEqual(CAUGHT_UP);
  });

  it('says that another T3 is open on this computer, and not that this one does not answer', () => {
    expect(says(t3('connected', [CLOSED, machine('Studio')], { otherProfile: true }))[2])
      .toBe(`${CAUGHT_UP[2]} ${BRAND.name} was set up with another T3, so nothing comes in from the one on this computer.`);
  });

  it('says where cards still wait while a group is picked', () => {
    const open = (id: string, workspace: string) => ({ ...CLOSED_CARD, id, workspace, status: 'open' }) as InboxCard;
    const cards = [CLOSED_CARD, open('b', 'home'), open('c', 'home')];
    const connected = t3('connected', [LAPTOP]);
    expect(says(connected, { cards, workspace: 'work' })).toEqual(['clear', 'Nothing waits here', '2 cards wait outside this view.', null]);
    expect(says(connected, { cards: cards.slice(0, 2), workspace: 'work' })[2]).toBe('One card waits outside this view.');
    expect(says(connected, { workspace: 'work' })).toEqual(CAUGHT_UP);
    // Neither a T3 that is away nor older threads that were left out make that untrue.
    const [kind, title, line, button] = NOT_CONNECTED;
    expect(says(t3('missing'), { cards, workspace: 'work' })).toEqual([kind, title, `${line} 2 cards wait outside this view.`, button]);
    expect(says(connected, { cards, workspace: 'work', t3Coverage: LEFT_OUT })).toEqual([
      'partial', 'Nothing waits here', '2 cards wait outside this view. An older question may still wait in T3. The line above says what was left out.', null,
    ]);
  });

  it('says nothing about T3 while it shows a card', () => {
    const open = { ...CLOSED_CARD, status: 'open' } as InboxCard;
    expect(inbox(t3('missing'), { cards: [open], wide: false }).html).not.toContain('T3 is not connected');
  });

  it('puts what is missing altogether before what was left out, and names a machine after it', () => {
    expect(says(t3('missing'), { t3Coverage: LEFT_OUT })).toEqual(NOT_CONNECTED);
    expect(says(t3('connected', [LAPTOP]), { t3Coverage: LEFT_OUT })[0]).toBe('partial');
    expect(says(t3('connected', [LAPTOP, asleep('Studio')]), { t3Coverage: LEFT_OUT })[2])
      .toMatch(/what was left out\. Studio is offline, so nothing new comes in from it\.$/);
  });
});

describe('an Inbox with neither a T3 nor a tool', () => {
  const nothing = (patch: Partial<DashboardSnapshot> = {}): Parameters<typeof says> => [t3('absent'), { unconnected: 'not_installed', ...patch }];
  const WAYS = 'Connect T3 or a tool, and what needs you comes in here.';

  it('says so, with both ways out, and is caught up once a tool is connected', () => {
    expect(says(...nothing())).toEqual(['unconnected', 'Nothing is connected yet', WAYS, 'Connect a tool']);
    const link = /<a [^>]*data-get-t3[^>]*>/.exec(inbox(...nothing()).html)![0];
    for (const part of [`href="${T3_DOWNLOAD}"`, 'target="_blank"', 'rel="noopener noreferrer"']) expect(link).toContain(part);
    expect(says(t3('absent'))).toEqual(CAUGHT_UP);
    expect(inbox(t3('absent')).html).not.toContain('data-get-t3');
  });

  it('says it in the list too, in one line where the card has its place next to it', () => {
    const { list, html } = inbox(...nothing());
    expect(list).toBeNull();
    expect(html).toContain('>Nothing is connected yet.</p>');
    expect(html).not.toContain('No open cards in this view.');
  });

  it('asks to open a T3 that is there, and names the computer it belongs on when the page is open elsewhere', () => {
    const there = { hostName: 'Studio Mac' };
    const line = (patch: Partial<DashboardSnapshot>) => says(...nothing(patch))[2];
    expect(line({ unconnected: 'not_opened' })).toBe('Open T3 Code once or connect a tool, and what needs you comes in here.');
    expect(line(there)).toBe('Connect T3 on Studio Mac, or a tool, and what needs you comes in here.');
    expect(line({ unconnected: 'not_opened', ...there })).toBe('Open T3 Code once on Studio Mac, or connect a tool, and what needs you comes in here.');
    expect(inbox(...nothing({ unconnected: 'not_opened' })).html).not.toContain('data-get-t3');
  });

  it('still says how many cards wait outside a picked group', () => {
    const cards = [{ ...CLOSED_CARD, id: 'b', workspace: 'home', status: 'open' } as InboxCard];
    expect(says(t3('absent'), { unconnected: 'not_installed', cards, workspace: 'work' })[2]).toBe(`${WAYS} One card waits outside this view.`);
  });
});

it.each([true, false])('changes by itself when T3 comes, and says nothing about T3 in a search and in the other tabs (wide: %s)', async (wide) => {
  installBrowser({ wide });
  Object.assign(window, { setInterval, clearInterval });
  const shows = (health: T3Health) => () => InboxView(propsFor(health));
  const page = await mount(shows(t3('missing')));
  const queue = () => find(page.now(), (_, type) => type === InboxQueue)!;
  const title = () => {
    const shown = find(wide ? page.now() : queue().empty, (_, type) => type === EmptyInbox);
    return (shown!.words as EmptyInboxWords).title;
  };
  const list = (does: 'onQuery' | 'onStatusTab', what: string) => press(queue(), does, what);
  expect(queue().empty === null).toBe(wide);
  expect(title()).toBe('T3 is not connected');
  await list('onQuery', 'headline');
  expect(title()).toBe('No matching cards');
  await list('onQuery', '');
  await list('onStatusTab', 'later');
  expect(title()).toBe('Nothing snoozed');
  await list('onStatusTab', 'open');
  await page.again(shows(t3('connected', [LAPTOP])));
  expect(title()).toBe("You're caught up");
  await page.again(() => InboxView(propsFor(t3('absent'), { unconnected: 'not_installed' })));
  expect([title(), queue().emptyLine]).toEqual(['Nothing is connected yet', 'Nothing is connected yet.']);
  await list('onStatusTab', 'later');
  expect([title(), queue().emptyLine]).toEqual(['Nothing snoozed', undefined]);
  await page.unmount();
});

it('counts what a picked thread or a picked group hides, in every tab', async () => {
  installBrowser({ wide: true });
  Object.assign(window, { setInterval, clearInterval });
  const card = (id: string, workspace: string, status: InboxCard['status']) => ({ ...CLOSED_CARD, id, threadId: id, workspace, status }) as InboxCard;
  const elsewhere = [card('b', 'home', 'open'), card('c', 'home', 'snoozed'), card('d', 'home', 'done'), card('e', 'home', 'hidden')];
  const shows = (...cards: InboxCard[]) => () => InboxView(propsFor(t3('connected', [LAPTOP]), { cards: [...cards, ...elsewhere] }, 'work'));
  const page = await mount(shows(card('a', 'work', 'open')));
  const words = () => {
    const { title, line } = find(page.now(), (_, type) => type === EmptyInbox)!.words as EmptyInboxWords;
    return [title, line];
  };
  const tab = (name: string) => press(find(page.now(), (_, type) => type === InboxQueue)!, 'onStatusTab', name);
  await press(find(page.now(), (_, type) => type === CardDetail)!, 'onToggleThreadFilter');
  await page.again(shows());
  expect(words()).toEqual(['Nothing waits here', 'One card waits outside this view.']);
  await tab('later');
  expect(words()).toEqual(['Nothing snoozed here', 'One snoozed card is outside this view.']);
  await tab('closed');
  expect(words()).toEqual(['Nothing closed here', '2 closed cards are outside this view.']);
  await page.unmount();
});

it('leads to the place its button names', async () => {
  const onFix = vi.fn();
  const button = withData(EmptyInbox({ words: { kind: 'fault', title: '', line: '', fix: { text: 'Connect T3', to: 'connections' } }, onFix }), 'data-inbox-fix');
  expect(wordsOf(button!.children)).toBe('Connect T3');
  await press(button);
  expect(onFix).toHaveBeenCalledWith('connections');
});
