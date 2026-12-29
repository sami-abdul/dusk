import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* T3's side of what the window of T3 and the page in it say to each other: `scripts/inside-t3/companion-link.ts`. */

type Link = typeof import('../../../../scripts/inside-t3/companion-link');
const USUAL = 'http://127.0.0.1:8470';

let link: Link;
/** What T3's window said to the page, with the address it said it to. */
let said: { type: string; to: string; [field: string]: unknown }[] = [];
let shown: { title: string; text: string; open: () => void; away: boolean }[] = [];
let onSystem: FakeNotice[] = [];
let revealed = 0;
let front = true;
let beside: unknown = null;
let platform = 'linux';

class FakeNotice {
  static permission = 'granted';
  away = false;
  private listeners: Record<string, () => void> = {};
  constructor(readonly title: string, readonly options: NotificationOptions) { onSystem.push(this); }
  addEventListener(name: string, listener: () => void) { this.listeners[name] = listener; }
  close() { this.away = true; this.listeners.close?.(); }
  press() { this.listeners.click(); }
}

/** As much of an element as the window's side uses. */
class FakeElement extends EventTarget {
  src = '';
  allow = '';
  hidden = false;
  children: FakeElement[] = [];
  contentWindow = { postMessage: (words: { type: string }, to: string) => void said.push({ ...words, to }), location: { replace: (address: string) => { this.src = address; } } };
  focused = 0;
  constructor(readonly name: string) { super(); if (name === 'iframe') frames.push(this); }
  append(child: FakeElement) { this.children.push(child); }
  appendChild(child: FakeElement) { this.append(child); return child; }
  moveBefore(child: FakeElement) { this.append(child); }
  focus() { this.focused++; }
}
let frames: FakeElement[] = [];
let classes = new Set<string>();
let classChanged = () => {};
let kept = new Map<string, string>();
let location = { hash: '' };
let page: EventTarget;
const setClass = (name: string) => { classes.add(name); classChanged(); };

const frame = () => frames.at(-1)!;
const hearRaw = (data: unknown, origin: string, source: unknown) => void page.dispatchEvent(Object.assign(new Event('message'), { data, origin, source }));
const hear = (name: string, fields: object = {}, origin = link.current().address, source: unknown = frame().contentWindow) =>
  hearRaw({ type: `command-inbox:${name}`, ...fields }, origin, source);
const here = () => hear('here', { can: ['places', 'count', 'notices', 'look', 'open'] });
const sayings = (name: string) => said.filter((one) => one.type === `command-inbox:${name}`);
const loaded = () => frame().dispatchEvent(new Event('load'));
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const start = () => link.begin();
const show = async () => {
  const place = new FakeElement('div');
  const leave = link.showIn(place as unknown as HTMLElement);
  await wait(0);
  return { place, leave };
};

beforeEach(async () => {
  vi.useFakeTimers();
  [said, shown, onSystem, revealed, front, beside, platform] = [[], [], [], 0, true, null, 'linux'];
  [frames, classes, kept, location] = [[], new Set(), new Map(), { hash: '' }];
  FakeNotice.permission = 'granted';
  page = Object.assign(new EventTarget(), {
    location, setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args), clearTimeout: (id: number) => clearTimeout(id), focus: () => {},
    desktopBridge: { getClientPlatform: () => platform, revealWindow: async () => void revealed++ },
  });
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', {
    visibilityState: 'visible', hasFocus: () => front, body: new FakeElement('body'), createElement: (name: string) => new FakeElement(name),
    documentElement: { classList: { contains: (name: string) => classes.has(name) } },
  });
  vi.stubGlobal('MutationObserver', class { constructor(callback: () => void) { classChanged = callback; } observe() {} });
  vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
  vi.stubGlobal('navigator', { platform: 'Linux x86_64' });
  vi.stubGlobal('Notification', FakeNotice);
  vi.stubGlobal('fetch', async () => (beside === null ? { ok: false } : { ok: true, json: async () => beside }));
  vi.resetModules();
  link = await import('../../../../scripts/inside-t3/companion-link');
  link.showNoticesWith(({ title, text }, open) => {
    const notice = { title, text, open, away: false };
    shown.push(notice);
    return () => void (notice.away = true);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Where T3\'s window looks for the page', () => {
  it('takes what was typed, then what lies beside the interface, then the usual address', async () => {
    await start();
    expect(frame().src).toBe(USUAL);
    for (const [typed, address] of [[null, 'http://127.0.0.1:9000'], ['https://dusk.example', 'https://dusk.example']] as const) {
      vi.resetModules();
      beside = { address: 'http://127.0.0.1:9000/some/page' };
      if (typed) kept.set('command-inbox:address', typed);
      link = await import('../../../../scripts/inside-t3/companion-link');
      await start();
      expect(link.current().address).toBe(address);
    }
  });

  it('allows http for this computer alone, and https for any', () => {
    for (const [typed, address] of [
      ['http://localhost:8470/x?y', 'http://localhost:8470'], ['http://[::1]:8470', 'http://[::1]:8470'], ['127.0.0.1:8471', 'http://127.0.0.1:8471'],
      ['dusk.example', 'https://dusk.example'], [' https://dusk.example:444/ ', 'https://dusk.example:444'],
    ]) expect(link.readAddress(typed), typed).toEqual({ address });
    for (const typed of ['http://dusk.example', 'http://100.64.0.1:8470', 'http://127.0.0.1.example', 'file:///x', 'javascript://x', 't3code://app', '', 'a b', null, 7]) {
      expect(link.readAddress(typed), String(typed)).toEqual({ problem: expect.any(String) });
    }
  });

  it('leaves a typed address for the one that is found without it', async () => {
    kept.set('command-inbox:address', 'https://dusk.example');
    await start();
    here();
    hear('count', { open: 2 });
    expect(link.isTyped()).toBe(true);
    link.forgetAddress();
    expect(link.current()).toMatchObject({ address: USUAL, count: 0 });
    expect([frame().src, link.isTyped(), kept.size]).toEqual([USUAL, false, 0]);
  });

  it('keeps a typed address once the page answered there, and goes back otherwise', async () => {
    await start();
    await wait(15_000);
    expect(link.current().page).toBe('silent');
    link.tryAddress('http://dusk.example');
    expect(link.current()).toMatchObject({ address: USUAL, problem: expect.stringContaining('https') });
    link.tryAddress('https://wrong.example');
    expect(link.current()).toMatchObject({ address: 'https://wrong.example', trying: true });
    loaded();
    await wait(3_000);
    expect(link.current()).toMatchObject({ address: USUAL, trying: false, page: 'silent', problem: expect.stringContaining('https://wrong.example') });
    expect(kept.get('command-inbox:address')).toBeUndefined();
    link.tryAddress('dusk.example');
    here();
    expect(link.current()).toMatchObject({ address: 'https://dusk.example', page: 'here', problem: null });
    expect(kept.get('command-inbox:address')).toBe('https://dusk.example');
  });

  it('holds a typed address until T3 closes where nothing can be stored', async () => {
    const full = () => { throw new Error('full'); };
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: full, removeItem: full });
    await start();
    link.tryAddress('https://dusk.example');
    here();
    loaded();
    await wait(3_000);
    expect(link.current().page).toBe('silent');
    await wait(5_000);
    expect(link.current().address).toBe('https://dusk.example');
    link.forgetAddress();
    link.tryAgain();
    await wait(0);
    expect(link.current().address).toBe(USUAL);
  });

  it('tries again by itself, at most once a minute, until the page answers', async () => {
    await start();
    const tries: number[] = [];
    let at = 0;
    Object.defineProperty(frame(), 'src', { set: () => { tries.push(at); } });
    loaded();
    for (; at < 400; at++) {
      await wait(1000);
      if (tries.at(-1) === at) loaded();
    }
    const pauses = tries.map((one, i) => one - (tries[i - 1] ?? 0));
    expect(pauses.slice(0, 5)).toEqual([7, 13, 23, 43, 63]);
    expect(new Set(pauses.slice(5))).toEqual(new Set([63]));
    expect(shown).toEqual([]);
    here();
    const before = tries.length;
    await wait(300_000);
    expect(tries).toHaveLength(before);
    expect(link.current().page).toBe('here');
  });
});

describe('What the two sides say', () => {
  it('says what it is when the page is loaded, and how it looks once the page is there', async () => {
    beside = { address: USUAL, key: 'a-word' };
    await start();
    loaded();
    expect(sayings('there')).toEqual([expect.objectContaining({
      to: USUAL, draws: ['places', 'count', 'notices', 'look'], app: null, next: null, key: 'a-word', interface: '@VERSION@', parts: '@PARTS@', opened: expect.any(Number),
    })]);
    expect(sayings('look')).toEqual([]);
    here();
    expect(sayings('look').at(-1)).toMatchObject({ dark: false });
    expect(sayings('shown').at(-1)).toMatchObject({ shown: false });
    setClass('dark');
    await wait(0);
    expect(sayings('look').at(-1)).toMatchObject({ dark: true });
    const { leave } = await show();
    expect(sayings('shown').at(-1)).toMatchObject({ shown: true });
    leave();
    expect(sayings('shown').at(-1)).toMatchObject({ shown: false });
  });

  it('gives the key to the address it belongs to alone', async () => {
    beside = { address: 'http://127.0.0.1:9000', key: 'a-word' };
    await start();
    loaded();
    expect(sayings('there').at(-1)).toMatchObject({ to: 'http://127.0.0.1:9000', key: 'a-word' });
    link.tryAddress('https://other.example');
    loaded();
    expect(sayings('there').at(-1)).toMatchObject({ to: 'https://other.example', key: null });
  });

  it('gives the key to nobody when the address beside it is not allowed', async () => {
    beside = { address: 'http://100.64.0.1:8470', key: 'a-word' };
    await start();
    loaded();
    expect(sayings('there').at(-1)).toMatchObject({ to: USUAL, key: null });
  });

  it('lets the page at the address in use take the microphone, the clipboard and the whole screen', async () => {
    await start();
    expect(frame().allow).toBe(`microphone ${USUAL}; clipboard-write ${USUAL}; fullscreen ${USUAL}`);
    link.tryAddress('http://[::1]:8470');
    expect(frame().allow).toBe('microphone *; clipboard-write *; fullscreen *');
  });

  it('tells the versions of T3 again when they change', async () => {
    let tell: (state: unknown) => void = () => {};
    Object.assign(page, { desktopBridge: { onUpdateState: (listener: typeof tell) => { tell = listener; }, getUpdateState: async () => ({ currentVersion: '0.1.18', downloadedVersion: null }) } });
    await start();
    await wait(0);
    expect(sayings('there').at(-1)).toMatchObject({ app: '0.1.18', next: null });
    const before = sayings('there').length;
    tell({ currentVersion: '0.1.18', downloadedVersion: null, downloadPercent: 5 });
    expect(sayings('there')).toHaveLength(before);
    tell({ currentVersion: '0.1.18', downloadedVersion: '0.1.19' });
    expect(sayings('there').at(-1)).toMatchObject({ app: '0.1.18', next: '0.1.19' });
  });

  it('listens only to its frame, at the address in use, after the page said that it is there', async () => {
    await start();
    hear('count', { open: 3 });
    expect(link.current().count).toBe(0);
    here();
    hear('count', { open: 3 }, 'https://other.example');
    hear('count', { open: 3 }, USUAL, page);
    expect(link.current().count).toBe(0);
    hear('count', { open: 3, more: 'unknown' });
    expect(link.current().count).toBe(3);
    hear('unknown', { open: 9 });
    hearRaw(null, USUAL, frame().contentWindow);
    loaded();
    hear('count', { open: 9 });
    hear('thread', { machine: 'laptop', thread: 'one' });
    expect(link.current().count).toBe(3);
    expect(location.hash).toBe('');
    here();
    hear('thread', { machine: 'laptop', thread: 'a/b' });
    expect(location.hash).toBe('#/threads/laptop/a%2Fb');
  });

  it('takes no number for what is none, and none while nothing answers', async () => {
    await start();
    here();
    for (const open of [-1, 1.5, '4', null, Infinity, {}]) {
      hear('count', { open });
      expect(link.current().count, String(open)).toBe(0);
    }
    hear('count', { open: 4 });
    hear('places', { places: [{ id: 'inbox', name: 'Inbox', count: 4, here: true }] });
    loaded();
    await wait(3_000);
    expect(link.current()).toMatchObject({ page: 'silent', count: 0, places: [] });
  });

  it('works with a page that only says that it is there', async () => {
    await start();
    loaded();
    hear('here');
    expect(link.current()).toMatchObject({ page: 'here', count: 0, places: [] });
  });

  it('shows at most eight places, with their names cut', async () => {
    await start();
    here();
    hear('places', { places: [null, { id: 'x' }, { id: 'long', name: '👋'.repeat(30), count: 'many', here: 1 }, ...Array.from({ length: 9 }, (_, i) => ({ id: `${i}`, name: `Place ${i}`, count: i, here: i === 1 }))] });
    const { places } = link.current();
    expect(places).toHaveLength(6);
    expect(places[0]).toEqual({ id: 'long', name: '👋'.repeat(24), count: 0, here: false });
    expect(places[2]).toEqual({ id: '1', name: 'Place 1', count: 1, here: true });
    link.goTo('1');
    expect(sayings('go')).toEqual([expect.objectContaining({ place: '1' })]);
  });
});

describe('Notices', () => {
  const notice = (id = 'n1', more = {}) => hear('notice', { id, title: 'Northwind: which plan?', text: 'Dana Reyes asks', card: `card-${id}`, question: 2, ...more });

  it('shows one of T3\'s own in front, and its press opens the card', async () => {
    await start();
    here();
    notice();
    notice();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ title: 'Northwind: which plan?', text: 'Dana Reyes asks' });
    expect(onSystem).toEqual([]);
    shown[0].open();
    expect(shown[0].away).toBe(true);
    expect(location.hash).toBe('#/companion');
    expect(sayings('open')).toEqual([expect.objectContaining({ card: 'card-n1', question: 2 })]);
  });

  it('shows one of the system behind other windows, and its press brings T3 to the front', async () => {
    await start();
    here();
    front = false;
    notice();
    expect(shown).toEqual([]);
    expect(onSystem[0]).toMatchObject({ title: 'Northwind: which plan?', options: { body: 'Dana Reyes asks', silent: true, requireInteraction: false } });
    onSystem[0].press();
    expect(onSystem[0].away).toBe(true);
    expect(revealed).toBe(1);
    expect(sayings('open')).toHaveLength(1);
  });

  it('shows T3\'s own where the system allows none', async () => {
    await start();
    here();
    [front, FakeNotice.permission] = [false, 'denied'];
    notice();
    expect([shown.length, onSystem.length]).toEqual([1, 0]);
  });

  it('shows none while the page is on the screen in front, and one of the system when T3 is behind', async () => {
    await start();
    here();
    await show();
    notice();
    expect([shown.length, onSystem.length]).toEqual([0, 0]);
    front = false;
    notice();
    expect([shown.length, onSystem.length]).toEqual([0, 1]);
  });

  it('takes it away when the request is dealt with, when nothing waits, and when the person opens the page', async () => {
    await start();
    here();
    notice('a');
    notice('b');
    hear('gone', { id: 'a' });
    hear('gone', { id: 'never heard of' });
    expect(shown.map((one) => one.away)).toEqual([true, false]);
    hear('count', { open: 0 });
    expect(shown[1].away).toBe(true);
    front = false;
    notice('c');
    hear('gone', { id: 'c' });
    expect(onSystem[0].away).toBe(true);
    notice('d');
    front = true;
    notice('e');
    await show();
    expect([onSystem[1].away, shown[2].away]).toEqual([true, true]);
  });

  it('leaves a notice of the system on a Mac when T3 comes to the front', async () => {
    for (const [on, away] of [['darwin', false], ['linux', true]] as const) {
      platform = on;
      vi.resetModules();
      onSystem = [];
      link = await import('../../../../scripts/inside-t3/companion-link');
      await start();
      here();
      await show();
      front = false;
      notice();
      front = true;
      page.dispatchEvent(new Event('focus'));
      expect(onSystem[0].away, on).toBe(away);
    }
  });

  it('takes a notice of the system away on return when the frame has the focus, so that the window hears of none', async () => {
    await start();
    here();
    await show();
    front = false;
    notice();
    await wait(5_000);
    expect(onSystem[0].away).toBe(false);
    front = true;
    await wait(1_000);
    expect(onSystem[0].away).toBe(true);
  });

  it('takes the notices of a page away when another one is loaded, which cannot say that they are dealt with', async () => {
    await start();
    here();
    front = false;
    notice();
    loaded();
    here();
    hear('count', { open: 1 });
    expect(onSystem[0].away).toBe(true);
  });

  it('takes T3\'s own away on return to the page where the system allows none', async () => {
    FakeNotice.permission = 'denied';
    await start();
    here();
    await show();
    front = false;
    notice();
    expect(shown.map((one) => one.away)).toEqual([false]);
    front = true;
    await wait(1_000);
    expect(shown[0].away).toBe(true);
  });

  it('forgets the card to open with the address that is left, and draws one tab for each place', async () => {
    kept.set('command-inbox:address', 'https://dusk.example');
    await start();
    here();
    hear('places', { places: [{ id: 'a', name: 'One' }, { id: 'a', name: 'Again' }, { id: 'b', name: 'Two' }] });
    expect(link.current().places.map((one) => one.name)).toEqual(['One', 'Two']);
    notice();
    loaded();
    shown[0].open();
    link.forgetAddress();
    here();
    expect(sayings('open')).toHaveLength(0);
  });

  it('cuts the texts, and shows none without an id, a card or a title', async () => {
    await start();
    here();
    notice('n', { title: 'x'.repeat(500), text: '<b>'.repeat(300) });
    expect([shown[0].title.length, shown[0].text.length]).toEqual([120, 240]);
    for (const more of [{ id: '' }, { id: 7 }, { card: undefined }, { title: ' ' }, { title: {} }]) notice('other', more);
    expect(shown).toHaveLength(1);
  });

  it('opens the card once the page is there again', async () => {
    await start();
    here();
    notice();
    loaded();
    shown[0].open();
    expect(sayings('open')).toEqual([]);
    here();
    here();
    expect(sayings('open')).toHaveLength(1);
  });
});
