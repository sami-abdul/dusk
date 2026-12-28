import { afterEach, describe, expect, it, vi } from 'vitest';
import { openInThisWindow, speakToT3 } from '../inside-t3';

/** The page in a frame of `around`, or in a window of its own. */
function pageIn(around: string | null) {
  const said = vi.fn();
  const listeners: Record<string, (event: unknown) => void> = {};
  const onTheWayDown: string[] = [];
  const page: Record<string, unknown> = {
    location: { ancestorOrigins: around === null ? [] : [around] },
    addEventListener: (name: string, listener: (event: unknown) => void, capture?: boolean) => {
      listeners[name] = listener;
      if (capture) onTheWayDown.push(name);
    },
  };
  page.parent = around === null ? page : { postMessage: said };
  vi.stubGlobal('window', page);
  return { said, listeners, onTheWayDown };
}

class Link {
  constructor(private href: string) {}
  closest() { return this; }
  getAttribute() { return this.href; }
}
const pressOn = (href: string) => ({ target: new Link(href), defaultPrevented: false, preventDefault: vi.fn() });

afterEach(() => vi.unstubAllGlobals());

describe('The page in the window of T3', () => {
  it('has T3 open a thread there, and speaks to that window alone', () => {
    vi.stubGlobal('Element', Link);
    const { said, listeners, onTheWayDown } = pageIn('t3code://app');
    speakToT3();
    // A panel over the page stops a press on its way up.
    expect(onTheWayDown).toEqual(['click']);
    expect(said.mock.calls).toEqual([[{ type: 'command-inbox:here' }, 't3code://app']]);

    const thread = pressOn('t3code://threads/laptop/one%2Etwo');
    listeners.click!(thread);
    expect(said).toHaveBeenLastCalledWith({ type: 'command-inbox:thread', machine: 'laptop', thread: 'one.two' }, 't3code://app');
    expect(thread.preventDefault).toHaveBeenCalled();

    const elsewhere = pressOn('https://example.com/threads/laptop/one');
    listeners.click!(elsewhere);
    expect(elsewhere.preventDefault).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledTimes(2);
  });

  it('leaves a press on a name that nobody can read to the browser', () => {
    vi.stubGlobal('Element', Link);
    const { said, listeners } = pageIn('t3code://app');
    speakToT3();
    for (const href of ['t3code://threads/laptop/%', 't3code://threads/%ZZ/one']) {
      const press = pressOn(href);
      listeners.click!(press);
      expect(press.preventDefault, href).not.toHaveBeenCalled();
    }
    expect(said).toHaveBeenCalledTimes(1);
  });

  it('says that it is here when that window asks, and to nobody else', () => {
    const { said, listeners } = pageIn('t3code://app');
    speakToT3();
    const data = { type: 'command-inbox:there' };
    listeners.message!({ source: {}, data });
    listeners.message!({ source: window.parent, data: null });
    expect(said).toHaveBeenCalledTimes(1);
    listeners.message!({ source: window.parent, data });
    expect(said.mock.calls[1]).toEqual([{ type: 'command-inbox:here' }, 't3code://app']);
  });

  it('says nothing in a window of its own or in the frame of another page', () => {
    for (const around of [null, 'http://127.0.0.1:3773', 'https://t3code.example', 't3code-dev://app', 'null']) {
      const { said, listeners } = pageIn(around);
      speakToT3();
      expect(openInThisWindow('t3code://threads/laptop/one'), String(around)).toBe(false);
      expect(said).not.toHaveBeenCalled();
      expect(listeners).toEqual({});
    }
  });
});
