import { BRAND, type DashboardSnapshot, type InboxCard, type MachineHealth, type T3Health } from '@dusk/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, press, withData, wordsOf } from '@/components/comms/__tests__/harness';
import { InboxView } from '@/components/InboxView';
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
const t3 = (state: T3Health['state'], machines: MachineHealth[] = [], patch: Partial<T3Health> = {}): T3Health => ({ state, otherProfile: false, machines, ...patch });

const CLOSED_CARD = {
  id: 'a', workspace: 'work', title: 'Pick the headline', summary: 'Headline 1 or 2', body: '', kind: 'decision', status: 'done', priority: 'normal',
  items: [], metadata: {}, threadId: 't', threadTitle: 'Pick the headline', askCreatedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', dueAt: null,
} as unknown as InboxCard;

const propsFor = (health: T3Health | undefined, patch: Partial<DashboardSnapshot> = {}) => ({
  snapshot: {
    syncedAt: '2026-01-01T00:00:00Z', workspaces: [{ id: 'work', label: 'Work' }], cards: [CLOSED_CARD], trackers: [], workstreams: [], comms: [],
    health: [], subscriptions: [], projects: [], rules: [], voiceStatus: { available: false }, t3: health, ...patch,
  } as unknown as DashboardSnapshot,
  workspaceFilter: 'all', selectedCardId: null, jumpRequest: null, paletteOpen: false,
  onSelectCard: () => {}, onSnapshot: () => {}, onOpenHealth: () => {}, onOpenSettings: () => {},
});

/** The words on the screen, and the place its button opens. */
function inbox(health: T3Health | undefined, { wide = true, ...patch }: Partial<DashboardSnapshot> & { wide?: boolean } = {}) {
  installBrowser({ wide });
  const html = renderToStaticMarkup(<FluidProvider><InboxView {...propsFor(health, patch)} /></FluidProvider>);
  const part = (name: string) => (html.split(`<${name} `)[1] ?? '').split(`</${name}>`)[0];
  const said = (where: string) => {
    const [, kind, rest] = /data-inbox-empty="(\w+)"([\s\S]*)/.exec(where) ?? [];
    if (!kind) return null;
    const [title, line] = [/<h2 [^>]*>([^<]*)/, /<p [^>]*>([^<]*)/].map((tag) => tag.exec(rest)![1].replaceAll('&#x27;', "'"));
    return [kind, title, line, /data-inbox-fix="([\w-]+)"/.exec(rest)?.[1] ?? null];
  };
  return { list: said(part('aside')), card: said(part('section')), html };
}

const CAUGHT_UP = ['clear', "You're caught up", 'Nothing waits on your decision right now.', null];
const NOT_CONNECTED = ['fault', 'T3 is not connected', `${BRAND.name} reads your agents from T3. Nothing new comes in until it is connected.`, 'connections'];

describe('an Inbox without open cards', () => {
  it.each<[string, T3Health, unknown[]]>([
    ['no T3 is connected', t3('missing'), NOT_CONNECTED],
    ['it still looks for T3', t3('connecting'), ['connecting', 'Connecting to T3', 'This can take up to a minute.', null]],
    ['T3 on this computer is closed', t3('offline', [CLOSED]),
      ['fault', 'T3 on Laptop does not answer', `If T3 is closed there, open it. ${BRAND.name} connects by itself.`, null]],
    ['its only machine must be connected again', t3('offline', [machine('Studio', { state: 'refused', silent: true })]),
      ['fault', 'Connect Studio again', 'Its T3 refused. Nothing new comes in from it until then.', 'connections']],
    ['all its machines sleep', t3('offline', [asleep('Studio')]),
      ['offline', 'No machine is connected', 'Nothing new comes in from T3 until one of them is back.', null]],
    ['every machine is turned off', t3('offline', [machine('Studio', { state: 'off' })]),
      ['offline', 'Every machine is turned off', 'Nothing comes in from T3 until you turn one on.', 'connections']],
  ])('says why nothing comes in while %s', (_, health, words) => {
    expect(inbox(health).card).toEqual(words);
    // On a phone the list is all there is to see.
    expect(inbox(health, { wide: false }).list).toEqual(words);
  });

  it('says that the person is caught up once T3 is connected', () => {
    expect(inbox(t3('connected', [LAPTOP])).card).toEqual(CAUGHT_UP);
    // Read through its history, and an older server that says nothing about T3
    expect(inbox(t3('connected')).card).toEqual(CAUGHT_UP);
    expect(inbox(undefined).card).toEqual(CAUGHT_UP);
  });

  it('says it once: next to the list, or in the list where that is all there is', () => {
    const wide = inbox(t3('missing'));
    expect(wide.list).toBeNull();
    expect(wide.html).toContain('No open cards in this view.');
    expect(inbox(t3('missing'), { wide: false }).html).not.toContain('No open cards in this view.');
    expect(inbox(t3('connected', [LAPTOP]), { wide: false }).html).toContain('No open cards in this view.');
  });

  it('names a machine that is offline while another one answers', () => {
    const line = (...machines: MachineHealth[]) => inbox(t3('connected', [LAPTOP, ...machines])).card![2];
    expect(line(asleep('Studio'))).toBe('Nothing waits on your decision right now. Studio is offline, so nothing new comes in from it.');
    expect(line(asleep('Studio'), asleep('Attic'))).toMatch(/ Studio and Attic are offline, so nothing new comes in from them\.$/);
    expect(line(asleep('Studio'), asleep('Attic'), asleep('Garage'), asleep('Porch'))).toMatch(/ 4 machines are offline, so nothing new comes in from them\.$/);
    // One on its way back, one that is turned off, and one that must be connected again, which has a card for that
    expect(line(machine('Studio', { state: 'asleep' }), machine('Attic', { state: 'off' }), machine('Garage', { state: 'refused', silent: true }))).toBe(CAUGHT_UP[2]);
  });

  it('names T3 on this computer when it is closed there, because the computer itself is on', () => {
    const closed = 'Nothing waits on your decision right now. T3 on Laptop does not answer, so nothing new comes in from it.';
    expect(inbox(t3('connected', [CLOSED, machine('Studio')])).card).toEqual(['clear', "You're caught up", closed, null]);
    expect(inbox(t3('connected', [CLOSED, machine('Studio'), asleep('Attic')])).card![2]).toBe(`${closed} Attic is offline, so nothing new comes in from it.`);
    // Its threads are still read from its history, so nothing can wait there unseen.
    expect(inbox(t3('connected', [machine('Laptop', { thisDevice: true, route: null, state: 'history', silent: true })])).card).toEqual(CAUGHT_UP);
  });

  it('says nothing about T3 while it shows a card', () => {
    const open = { ...CLOSED_CARD, status: 'open' } as InboxCard;
    expect(inbox(t3('missing'), { cards: [open], wide: false }).html).not.toContain('T3 is not connected');
  });

  it('puts what is missing altogether before what was left out', () => {
    const t3Coverage = { incomplete: true, threadsScanned: 400, threadsOmitted: 8, messageWindowsTruncated: 0, asksOmitted: 0 };
    expect(inbox(t3('missing'), { t3Coverage }).card).toEqual(NOT_CONNECTED);
    expect(inbox(t3('connected', [LAPTOP]), { t3Coverage }).card?.[0]).toBe('partial');
  });
});

it.each([true, false])('changes by itself when T3 comes, and says nothing about T3 in a search and in the other tabs (wide: %s)', async (wide) => {
  installBrowser({ wide });
  Object.assign(window, { setInterval, clearInterval });
  const shows = (health: T3Health) => () => InboxView(propsFor(health));
  const page = await mount(shows(t3('missing')));
  const queue = () => find(page.now(), (_, type) => type === InboxQueue)!;
  // On a phone the words stand in the list, and nothing else does while T3 is connected.
  const title = () => {
    const shown = find(wide ? page.now() : queue().nothingIn, (_, type) => type === EmptyInbox);
    return shown ? (shown.words as EmptyInboxWords).title : null;
  };
  const list = (does: 'onQuery' | 'onStatusTab', what: string) => press(queue(), does, what);
  expect(title()).toBe('T3 is not connected');
  await list('onQuery', 'headline');
  expect(title()).toBe(wide ? 'No matching cards' : null);
  await list('onQuery', '');
  await list('onStatusTab', 'later');
  expect(title()).toBe(wide ? 'Nothing snoozed' : null);
  await list('onStatusTab', 'open');
  await page.again(shows(t3('connected', [LAPTOP])));
  expect(title()).toBe(wide ? "You're caught up" : null);
  await page.unmount();
});

it('leads to the place its button names', async () => {
  const onFix = vi.fn();
  const button = withData(EmptyInbox({ words: { kind: 'fault', title: '', line: '', fix: { text: 'Connect T3', to: 'connections' } }, onFix }), 'data-inbox-fix');
  expect(wordsOf(button!.children)).toBe('Connect T3');
  await press(button);
  expect(onFix).toHaveBeenCalledWith('connections');
});
