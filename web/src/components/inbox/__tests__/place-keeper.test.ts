import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldKeeper, partThatSays, placeKeeper, showSent, whatIsAsked } from '../place-keeper';

/** A conversation of 3000px on a phone, read somewhere in the middle. */
function phone() {
  const size = { card: 844, view: 676 };
  const inside = new Set<unknown>();
  const view = {
    scrollTop: 1000,
    scrollHeight: 3000,
    get clientHeight() { return size.view; },
    contains: (node: unknown) => inside.has(node),
  };
  const element = (tag: 'button' | 'textarea') => {
    const node = { isConnected: true, scrollIntoView: vi.fn(), closest: () => node, matches: () => tag === 'textarea' };
    inside.add(node);
    return node;
  };
  const keeper = placeKeeper(view as unknown as HTMLElement, () => size.card);
  const resize = (next: Partial<typeof size>) => { Object.assign(size, next); keeper.resized(true); };
  return { view, keeper, resize, element };
}
const focus = (node: unknown) => vi.stubGlobal('document', { activeElement: node });

describe('the place in a conversation on a phone', () => {
  beforeEach(() => { focus(null); });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the line above the reply field when the keyboard opens and closes', () => {
    const { view, resize } = phone();
    resize({ card: 508, view: 340 });
    expect(view.scrollTop).toBe(1336);
    resize({ card: 844, view: 676 });
    expect(view.scrollTop).toBe(1000);
  });

  it('puts a field inside the conversation in the middle, and leaves the page alone when the keyboard goes', () => {
    const { view, resize, element } = phone();
    const field = element('textarea');
    focus(field);
    resize({ card: 508, view: 340 });
    expect(field.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    // An iPhone takes the focus away with the keyboard, and closes it in more than one step
    focus(null);
    resize({ card: 700, view: 532 });
    resize({ card: 844, view: 676 });
    expect(view.scrollTop).toBe(1000);
    expect(field.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('moves nothing when only the dock grows', () => {
    const { view, resize } = phone();
    resize({ view: 598 });
    expect(view.scrollTop).toBe(1000);
  });

  it('leaves a field where it is when only the dock grows, as long as that does not cover it', () => {
    const { resize, element } = phone();
    const field = element('textarea');
    focus(field);
    resize({ view: 598 });
    expect(field.scrollIntoView.mock.calls).toEqual([[{ block: 'nearest' }]]);
  });

  it('stays at the end when the dock grows there', () => {
    const { view, keeper, resize } = phone();
    view.scrollTop = 2324;
    keeper.note();
    resize({ view: 598 });
    expect(view.scrollTop).toBe(2402);
  });

  it('never covers the decision that a key acts on', () => {
    const { resize, element } = phone();
    const row = element('button');
    focus(row);
    resize({ view: 598 });
    expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    // The focus on the card around the conversation, or on a link in it, moves nothing
    const link = { ...element('button'), closest: () => null };
    focus(link);
    resize({ view: 540 });
    expect(link.scrollIntoView).not.toHaveBeenCalled();
    expect(row.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('never covers the button that was just pressed', () => {
    const { keeper, resize, element } = phone();
    const button = element('button');
    keeper.pressed(button as unknown as EventTarget);
    resize({ view: 598 });
    expect(button.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('keeps the place while the card waits behind the list', () => {
    const { view, resize } = phone();
    // Hidden, the view reads as empty. The browser puts the old place back when it is shown.
    view.scrollTop = 0;
    resize({ card: 0, view: 0 });
    view.scrollTop = 1000;
    resize({ card: 844, view: 676 });
    expect(view.scrollTop).toBe(1000);
    resize({ card: 508, view: 340 });
    expect(view.scrollTop).toBe(1336);
  });

  it('takes the new sizes without moving while the card still finds its place', () => {
    const { view, keeper } = phone();
    view.scrollTop = 400;
    keeper.resized(false);
    expect(view.scrollTop).toBe(400);
  });
});

describe('the field that a person types in', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A field 1500px down a conversation, 300px below the top of what is seen of it. */
  function typing() {
    const page = { field: 1500 };
    const field = {
      clientHeight: 80, matches: () => true, getBoundingClientRect: () => ({ top: 50 + page.field - view.scrollTop }),
    };
    const view = { scrollTop: 1200, clientHeight: 400, contains: (node: unknown) => node === field, getBoundingClientRect: () => ({ top: 50 }) };
    const keeper = fieldKeeper(view as unknown as HTMLElement);
    focus(field);
    keeper.used();
    return { page, field, view, keeper };
  }

  it('stays where it is when something above it grows or goes', () => {
    const { page, view, keeper } = typing();
    page.field += 700;
    expect(keeper.joined()).toBe(true);
    expect(view.scrollTop).toBe(1900);
    page.field -= 40;
    keeper.resized();
    expect(view.scrollTop).toBe(1860);
  });

  it('is let go once it is out of sight, or out of use', () => {
    const { page, view, keeper } = typing();
    view.scrollTop = 200;
    keeper.note();
    page.field += 700;
    expect(keeper.joined()).toBe(false);

    const other = typing();
    focus(null);
    other.page.field += 700;
    expect(other.keeper.joined()).toBe(false);
    expect([view.scrollTop, other.view.scrollTop]).toEqual([200, 1200]);
  });

  it('gives way to what a press beside it opens, and to nothing else', () => {
    const { page, field, view, keeper } = typing();
    const grow = (by: number) => { page.field += by; keeper.resized(); keeper.note(); return view.scrollTop; };
    const press = (what: 'button' | null) => keeper.pressed({ closest: () => what } as unknown as EventTarget);
    keeper.pressed(field as unknown as EventTarget);
    expect(grow(100)).toBe(1300);
    // A finger that only moves the conversation opens nothing.
    press(null);
    expect(grow(100)).toBe(1400);
    // First its place is made, and then the words come.
    press('button');
    expect(grow(20)).toBe(1400);
    expect(grow(60)).toBe(1400);
    keeper.used();
    expect(grow(10)).toBe(1410);
    // Earlier messages join in their place, and a picture in them comes later.
    press('button');
    page.field += 700;
    expect(keeper.joined()).toBe(true);
    expect(grow(200)).toBe(2310);
  });
});

describe('a message that was just sent on a phone', () => {
  /** Where the message of 60px stands in the view after it was brought into sight, and how far the view went for it. */
  const sent = (at: number, height = 676) => {
    const view = { scrollTop: 1000, clientHeight: height, getBoundingClientRect: () => ({ top: 56 }) };
    showSent(view as unknown as HTMLElement, { getBoundingClientRect: () => ({ top: 56 + at, height: 60 }) } as unknown as Element);
    return { stands: at - (view.scrollTop - 1000), went: view.scrollTop - 1000 };
  };

  it('stays where it is when it is in sight with room below it', () => {
    expect(sent(300)).toEqual({ stands: 300, went: 0 });
  });

  it('comes up from below, with room for the decisions under it', () => {
    expect(sent(1200)).toEqual({ stands: 456, went: 744 });
  });

  it('comes down from above, clear of the day', () => {
    expect(sent(-500)).toEqual({ stands: 40, went: -540 });
  });

  it('is in sight above a keyboard on a very small phone, from both sides', () => {
    expect([sent(500, 187).stands, sent(-500, 187).stands]).toEqual([40, 40]);
  });
});

describe('what is asked in a message', () => {
  const part = (textContent: string) => ({ textContent });
  const parts = [part('The checkout is ready.'), part('Which day should it go live?'), part('Two days fit: Wednesday and Friday.'), part('NEEDS YOU'), part('Needs operator: Which day should “it” go live?'), part('Default: Wednesday.')];

  it('finds the words of the question where they stand last, whatever marks they are written with', () => {
    expect(partThatSays(parts, '**Which day** should "it" go live')).toBe(parts[4]);
    expect(partThatSays(parts.slice(0, 3), 'Which day should it go live?')).toBe(parts[1]);
    expect([partThatSays(parts, 'Who checks the dates?'), partThatSays(parts, '?')]).toEqual([null, null]);
  });

  it('knows a question whose end was cut off in the headline', () => {
    const long = part(`May people change the grind up to the evening before, although ${'one bag in thirty has to be packed twice then'.repeat(3)}?`);
    expect(partThatSays([...parts, long, part('Tell me.')], `${long.textContent!.slice(0, 90)}…`)).toBe(long);
  });

  it('takes what can be pressed before any words, and nothing that has no size', () => {
    const [form, words] = [{ is: 'form' }, part('Which day?')];
    const ask = (found: unknown) => ({ querySelector: () => found, querySelectorAll: () => [words] }) as unknown as Element;
    const answers = (offsetHeight: number) => ({ offsetHeight }) as HTMLElement;
    const high = answers(140);
    expect(whatIsAsked(ask(form), high, 'Which day?')).toBe(high);
    expect(whatIsAsked(ask(form), answers(0), 'Which day?')).toBe(form);
    expect(whatIsAsked(ask(null), null, 'Which day?')).toBe(words);
  });
});
