import { afterEach, describe, expect, it, vi } from 'vitest';
import { openInThisWindow, speakToT3 } from '../inside-t3';

/** The page in a frame of `around`, or in a window of its own. */
function pageIn(around: string | null) {
  const said = vi.fn();
  const listeners: ((event: unknown) => void)[] = [];
  const page: Record<string, unknown> = {
    location: { ancestorOrigins: around === null ? [] : [around] },
    addEventListener: (_: string, listener: (event: unknown) => void) => listeners.push(listener),
  };
  page.parent = around === null ? page : { postMessage: said };
  vi.stubGlobal('window', page);
  return { said, listeners };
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
    const { said, listeners } = pageIn('t3code://app');
    speakToT3();
    expect(said.mock.calls).toEqual([[{ type: 'command-inbox:here' }, 't3code://app']]);

    const thread = pressOn('t3code://threads/laptop/one%2Etwo');
    listeners[0]!(thread);
    expect(said).toHaveBeenLastCalledWith({ type: 'command-inbox:thread', machine: 'laptop', thread: 'one.two' }, 't3code://app');
    expect(thread.preventDefault).toHaveBeenCalled();

    const elsewhere = pressOn('https://example.com/threads/laptop/one');
    listeners[0]!(elsewhere);
    expect(elsewhere.preventDefault).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledTimes(2);
  });

  it('says nothing in a window of its own or in the frame of another page', () => {
    for (const around of [null, 'http://127.0.0.1:3773', 'https://t3code.example', 't3code-dev://app', 'null']) {
      const { said, listeners } = pageIn(around);
      speakToT3();
      expect(openInThisWindow('t3code://threads/laptop/one'), String(around)).toBe(false);
      expect(said).not.toHaveBeenCalled();
      expect(listeners).toEqual([]);
    }
  });
});
