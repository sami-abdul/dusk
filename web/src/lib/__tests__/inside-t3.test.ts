import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Talk = typeof import('../inside-t3');
let talk: Talk;

const T3 = 't3code://app';
/** The page in a frame of `around`, or in a window of its own. */
function pageIn(around: string | null) {
  const said = vi.fn();
  const listeners: Record<string, (event: unknown) => void> = {};
  const onTheWayDown: string[] = [];
  const page: Record<string, unknown> = {
    location: { origin: 'http://127.0.0.1:8470', ancestorOrigins: around === null ? [] : [around] },
    addEventListener: (name: string, listener: (event: unknown) => void, capture?: boolean) => {
      listeners[name] = listener;
      if (capture) onTheWayDown.push(name);
    },
    open: vi.fn(),
  };
  page.parent = around === null ? page : { postMessage: said };
  vi.stubGlobal('window', page);
  const hears = (data: unknown, origin = T3, source: unknown = page.parent) => listeners.message!({ source, origin, data });
  /** What it said since the last time, by its name alone. */
  const names = () => {
    const all = said.mock.calls.map(([{ type }]) => type.replace('command-inbox:', ''));
    said.mockClear();
    return all;
  };
  return { said, listeners, onTheWayDown, hears, names, open: page.open };
}

class Link {
  constructor(private href: string, private more: Record<string, string> = {}) {}
  closest() { return this; }
  getAttribute(name: string) { return name === 'href' ? this.href : this.more[name] ?? null; }
  hasAttribute(name: string) { return name in this.more; }
}
const pressOn = (href: string, more?: Record<string, string>) => ({ target: new Link(href, more), defaultPrevented: false, preventDefault: vi.fn() });

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal('Element', Link);
  talk = await import('../inside-t3');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('The page in the window of T3', () => {
  it('has T3 open a thread there, and speaks to that window alone', () => {
    const { said, listeners, onTheWayDown } = pageIn(T3);
    talk.speakToT3();
    // A panel over the page stops a press on its way up.
    expect(onTheWayDown).toEqual(['click']);
    expect(said.mock.calls).toEqual([[{ type: 'command-inbox:here', can: ['places', 'count', 'notices', 'look', 'open'] }, T3]]);

    const thread = pressOn('t3code://threads/laptop/one%2Etwo');
    listeners.click!(thread);
    expect(said).toHaveBeenLastCalledWith({ type: 'command-inbox:thread', machine: 'laptop', thread: 'one.two' }, T3);
    expect(thread.preventDefault).toHaveBeenCalled();
  });

  it('has the browser open a web page, and leaves its own pages and downloads as they are', () => {
    const { listeners, open } = pageIn(T3);
    talk.speakToT3();
    const elsewhere = pressOn('https://example.com/threads/laptop/one');
    listeners.click!(elsewhere);
    expect(elsewhere.preventDefault).toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith('https://example.com/threads/laptop/one', '_blank', 'noopener,noreferrer');
    for (const own of [
      pressOn('/api/files/1'), pressOn('http://127.0.0.1:8470/?view=comms'), pressOn('https://example.com', { target: '_blank' }),
      pressOn('https://example.com/a.pdf', { download: '' }), pressOn('#part'),
    ]) {
      listeners.click!(own);
      expect(own.preventDefault).not.toHaveBeenCalled();
    }
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('fetches a file of its own after a sign-in there, as the browser has none', async () => {
    const { listeners, open } = pageIn(T3);
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) });
    const fetched = vi.fn(async () => new Response('a picture'));
    vi.stubGlobal('fetch', fetched);
    const saved = { href: '', download: '', click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => saved });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:one');
    talk.speakToT3();
    const picture = () => pressOn('/api/media?path=%2Ftmp%2Fnotes%2Fplan.png', { target: '_blank' });
    const before = picture();
    listeners.click!(before);
    expect(before.preventDefault).not.toHaveBeenCalled();

    talk.noteSignInT3();
    const after = picture();
    listeners.click!(after);
    await vi.waitFor(() => expect(saved.click).toHaveBeenCalledOnce());
    expect(after.preventDefault).toHaveBeenCalled();
    expect(saved).toMatchObject({ href: 'blob:one', download: 'plan.png' });
    expect(open).not.toHaveBeenCalled();

    for (const [href, more] of [['https://example.com/api/media', { target: '_blank' }], ['/?view=comms', { target: '_blank' }]] as const) {
      const other = pressOn(href, more);
      listeners.click!(other);
      expect(other.preventDefault, href).not.toHaveBeenCalled();
    }
    fetched.mockResolvedValueOnce(new Response('', { status: 404 }));
    listeners.click!(picture());
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith('http://127.0.0.1:8470/api/media?path=%2Ftmp%2Fnotes%2Fplan.png', '_blank', 'noopener,noreferrer'));
  });

  it('leaves a press on a name that nobody can read to the browser', () => {
    const { said, listeners } = pageIn(T3);
    talk.speakToT3();
    for (const href of ['t3code://threads/laptop/%', 't3code://threads/%ZZ/one']) {
      const press = pressOn(href);
      listeners.click!(press);
      expect(press.preventDefault, href).not.toHaveBeenCalled();
    }
    expect(said).toHaveBeenCalledTimes(1);
  });

  it('says that it is here, what waits and its pages when that window asks, and to nobody else', () => {
    const { said, names, hears } = pageIn(T3);
    talk.speakToT3();
    talk.tellCount(3);
    const places = [{ id: 'inbox', name: 'Needs you', count: 3, here: true }];
    talk.tellPlaces(places);
    talk.tellPlaces([{ ...places[0] }]);
    talk.tellCount(3);
    expect(names()).toEqual(['here', 'count', 'places']);
    const data = { type: 'command-inbox:there' };
    hears(data, T3, {});
    hears(data, 'https://t3code.example');
    hears(null);
    hears('command-inbox:there');
    expect(names()).toEqual([]);
    hears(data);
    expect(said.mock.calls.slice(1)).toEqual([[{ type: 'command-inbox:count', open: 3 }, T3], [{ type: 'command-inbox:places', places }, T3]]);
    expect(names()).toEqual(['here', 'count', 'places']);
  });

  it('keeps what T3 says of itself, and of each thing only what is of its kind', () => {
    const { hears } = pageIn(T3);
    talk.speakToT3();
    expect(talk.t3Window()).toMatchObject({ there: null, settled: false, dark: null, shown: true });
    hears({ type: 'command-inbox:there', draws: ['places', 7, 'later', ''], app: '0.1.18', next: 5, interface: 'x'.repeat(201), parts: 'a1', key: '', opened: -1, more: {} });
    expect(talk.t3Window()).toMatchObject({
      settled: true, there: { draws: ['places', 'later'], app: '0.1.18', next: null, interface: null, parts: 'a1', key: null, opened: null },
    });
    expect([talk.t3Draws('places'), talk.t3Draws('notices')]).toEqual([true, false]);
    // One from before says nothing but its name.
    hears({ type: 'command-inbox:there' });
    expect(talk.t3Window()).toMatchObject({ settled: true, there: { draws: [], opened: null } });
    hears({ type: 'command-inbox:there', opened: 1200 });
    expect(talk.t3Window().there?.opened).toBe(1200);
  });

  it('follows light and dark and whether it shows, and leaves alone what it does not know', () => {
    vi.stubGlobal('document', { dispatchEvent: vi.fn() });
    const { hears } = pageIn(T3);
    talk.speakToT3();
    const changed = vi.fn();
    talk.followT3Window(changed);
    hears({ type: 'command-inbox:look', dark: true });
    hears({ type: 'command-inbox:shown', shown: false });
    expect(talk.t3Window()).toMatchObject({ dark: true, shown: false });
    expect(document.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(2);
    for (const data of [
      { type: 'command-inbox:look', dark: 'no' }, { type: 'command-inbox:shown' }, { type: 'command-inbox:shown', shown: false },
      { type: 'command-inbox:later' }, { type: 'command-inbox:constructor' }, { type: 'command-inbox:toString' }, { type: 'look', dark: false }, { type: 3 },
    ]) hears(data);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('hears which page or card a person pressed there', () => {
    const { hears } = pageIn(T3);
    talk.speakToT3();
    const pressed = vi.fn();
    const stop = talk.onT3Press(pressed);
    hears({ type: 'command-inbox:go', place: 'comms' });
    hears({ type: 'command-inbox:open', card: 'one', question: 2 });
    hears({ type: 'command-inbox:open', card: 'two', question: -1 });
    for (const data of [{ type: 'command-inbox:go' }, { type: 'command-inbox:open', card: 5 }, { type: 'command-inbox:open', card: 'x'.repeat(501) }]) hears(data);
    expect(pressed.mock.calls).toEqual([[{ go: 'comms' }], [{ open: 'one', question: 2 }], [{ open: 'two' }]]);
    stop();
    hears({ type: 'command-inbox:go', place: 'comms' });
    expect(pressed).toHaveBeenCalledTimes(3);
  });

  it('cuts a notice to what T3 takes', () => {
    const { said } = pageIn(T3);
    talk.sendNotice({ id: 'a', title: 'T'.repeat(130), text: 'w'.repeat(300), card: 'one' });
    const [{ title, text, ...rest }] = said.mock.calls[0];
    expect([title.length, text.length, title.at(-1)]).toEqual([120, 240, '…']);
    expect(rest).toEqual({ type: 'command-inbox:notice', id: 'a', card: 'one' });
    talk.takeNoticeBack('a');
    expect(said).toHaveBeenLastCalledWith({ type: 'command-inbox:gone', id: 'a' }, T3);
  });

  it('takes a T3 that says nothing for an old one two seconds after the page is loaded', () => {
    vi.useFakeTimers();
    const { listeners } = pageIn(T3);
    talk.speakToT3();
    vi.advanceTimersByTime(10_000);
    expect(talk.t3Window().settled).toBe(false);
    listeners.load!({});
    vi.advanceTimersByTime(1_999);
    expect(talk.t3Window().settled).toBe(false);
    vi.advanceTimersByTime(1);
    expect(talk.t3Window()).toMatchObject({ settled: true, there: null });
  });

  it('says nothing in a window of its own or in the frame of another page', () => {
    for (const around of [null, 'http://127.0.0.1:3773', 'https://t3code.example', 't3code-dev://app', 'null']) {
      const { said, listeners } = pageIn(around);
      talk.speakToT3();
      talk.tellCount(4);
      talk.tellPlaces([{ id: 'inbox', name: 'Needs you', count: 4, here: true }]);
      expect(talk.openInThisWindow('t3code://threads/laptop/one'), String(around)).toBe(false);
      expect(said).not.toHaveBeenCalled();
      expect(listeners).toEqual({});
    }
  });
});
