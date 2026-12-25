import { act, Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared';
import type { SignInAnswer, SignInField } from '@dusk/shared/t3-sign-ins';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { SignInForm, type SignInFormProps } from '@/components/inbox/SignInForm';
import { ApiError } from '@/lib/api';
import { hasUnsentWork } from '@/lib/chunk-recovery';
import { FluidProvider } from '@/lib/fluid-provider';
import { readAlong } from '@/lib/open-in-t3';
import type { ReplyFailure } from '@/lib/types';
import { pages, t3State } from '@/lib/__tests__/t3-state';

// As in question-form.test.tsx, the form runs with its state on a root without a page. Each field gets a box that
// stands for the one in a browser, and holds the text as that does.

/** Stands for what a person types. Nobody but T3 may have it. */
const TYPED = 'blue-Kettle_94!x';
const field = (name: string | null, more: Partial<SignInField> = {}): SignInField =>
  ({ name, label: 'Password', placeholder: null, isHidden: true, isOptional: false, ...more });
const FIELDS = [field('user', { label: 'Email', placeholder: 'you@example.com', isHidden: false }), field('password'), field('team', { label: 'Team', isHidden: false, isOptional: true })];
const ONE = [field(null, { label: 'Paint samples' })];

class Box {
  value = '';
  selectionStart = 2;
  selectionEnd = 5;
  setSelectionRange = vi.fn();
  focus() { (document as unknown as { activeElement: unknown }).activeElement = this; }
}
let root: Root | undefined;
let boxes: Box[];
let view: ReactElement<Props>;
let given: SignInAnswer[];
let answer: () => Promise<unknown>;
const missed = vi.fn<(failure: ReplyFailure) => void>();

type Props = Record<string, unknown> & { children?: ReactNode };
function* all(node: ReactNode): Generator<ReactElement<Props>> {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Props>(child)) continue;
    yield child;
    yield* all(child.props.children);
  }
}
const parts = () => [...all(view)].filter((el) => typeof el.type === 'function' && el.type.name === 'Field').map((el) => el.props);
const button = (which: 'save' | 'decline') => [...all(view)].find((el) => `data-sign-in-${which}` in el.props)!.props as { disabled: boolean; onClick(): void };
const looks = () => renderToStaticMarkup(<FluidProvider>{view}</FluidProvider>);
const words = () => looks().replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

function Pane(props: SignInFormProps) {
  const form = SignInForm(props);
  // As on the page, other words of T3 make another form.
  return <Shown key={form.key} form={form} />;
}
function Shown({ form }: { form: ReactElement }) {
  view = (form.type as (props: unknown) => ReactElement<Props>)(form.props);
  parts().forEach((one, at) => (one.input as (box: Box) => void)(boxes[at] ??= new Box()));
  return null;
}
async function open(fields = FIELDS, more: Partial<SignInFormProps> = {}) {
  root ??= createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await act(async () => root!.render(<Pane title="Paint samples" fields={fields} way={{ mark: 'a', isReadable: true }} place="T3 on Studio" blocked={null}
    onAnswer={(what) => { given.push(what); return answer(); }} onMissed={missed} {...more} />));
}
async function leave() {
  await act(async () => root?.unmount());
  root = undefined;
}
async function type(...texts: string[]) {
  for (const [at, text] of texts.entries()) {
    boxes[at]!.value = text;
    await act(async () => (parts()[at]!.onType as () => void)());
  }
}
const save = () => act(async () => (view.props.onSubmit as (event: unknown) => void)({ preventDefault() {} }));
const decline = () => act(async () => button('decline').onClick());
const enter = async (at: number, isComposing = false) => {
  const event = { key: 'Enter', nativeEvent: { isComposing }, preventDefault: vi.fn() };
  await act(async () => (parts()[at]!.onEnter as (event: unknown) => void)(event));
  return event.preventDefault.mock.calls.length ? boxes.indexOf(document.activeElement as unknown as Box) : null;
};
const inBoxes = () => boxes.map(({ value }) => value);
const turn = (visibilityState: 'hidden' | 'visible') => act(async () => {
  Object.assign(document, { visibilityState });
  document.dispatchEvent(new Event('visibilitychange'));
});
const minutes = (count: number) => act(async () => { await vi.advanceTimersByTimeAsync(count * 60_000); });
const refusal = (mayHaveArrived: boolean, error = 'T3 on Studio did not take this answer.', more: Partial<ReplyFailure> = {}) =>
  Object.assign(new ApiError(error, mayHaveArrived ? 503 : 409), { outcome: { repeat: false, mayHaveArrived, ...more } });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', activeElement: null }));
  vi.stubGlobal('window', Object.assign(new EventTarget(), { HTMLIFrameElement: class {} }));
  boxes = [];
  given = [];
  answer = async () => ({});
  missed.mockReset();
});
afterEach(async () => {
  await leave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the fields of a sign-in', () => {
  it('show whose they are, and hide what is typed unless T3 says that anybody may see it', async () => {
    await open();
    expect(words()).toBe(` Email Password Team (optional) T3 on Studio keeps it in a private file that this agent can read. ${BRAND.name} passes it on and keeps nothing of it. Save securely Decline `);
    const inputs = [...looks().matchAll(/<input[^>]*>/g)].map(([input]) => input);
    expect(inputs.map((input) => /type="(\w+)"/.exec(input)![1])).toEqual(['text', 'password', 'text']);
    // A browser puts no password of its own into the hidden one, and learns nothing of any.
    expect(inputs.map((input) => /autoComplete="([\w-]+)"/i.exec(input)![1])).toEqual(['off', 'one-time-code', 'off']);
    for (const input of inputs) expect(input).not.toMatch(/ name=| value=/);
    // Who can read it is read out with the first one, before anything is typed.
    expect(inputs.map((input) => /aria-describedby="([^"]+)"/.exec(input)?.[1])).toEqual([/<p id="([^"]+)" data-sign-in-way/.exec(looks())![1], undefined, undefined]);
    expect(looks()).toMatch(/aria-label="Show Password" aria-pressed="false"/);
    expect(looks().match(/aria-label="Show/g)).toHaveLength(1);
  });

  it('need no label for the one that the title names', async () => {
    await open(ONE, { way: { mark: 'a', isReadable: false }, place: 'T3' });
    expect(words()).toBe(` T3 keeps it and never shows it to the agent. ${BRAND.name} passes it on and keeps nothing of it. Save securely Decline `);
    expect(looks()).toMatch(/aria-label="Paint samples"[^>]*placeholder="Paste or type it here"/);
    await leave();
    await open([field(null, { label: 'Paint samples', isOptional: true, placeholder: 'ps-…' })]);
    expect(looks()).toMatch(/<label[^>]*>Paint samples<span[^>]*> \(optional\)<.*placeholder="ps-…"/);
  });

  it('show their text for as long as somebody looks at it, with the caret where it was', async () => {
    await open();
    await type('dana@example.com', TYPED);
    boxes[1]!.focus();
    await act(async () => (parts()[1]!.onShow as () => void)());
    expect(looks()).toMatch(/type="text"[^>]*data-sign-in-field="password" autoComplete="one-time-code"/);
    expect(looks()).toContain('aria-pressed="true"');
    expect(boxes[1]!.setSelectionRange).toHaveBeenCalledWith(2, 5);
    await turn('hidden');
    await turn('visible');
    expect(looks()).toContain('aria-pressed="false"');
    expect(inBoxes()).toEqual(['dana@example.com', TYPED, '']);
  });

  it('go on with Enter, and save in the last one once nothing is missing', async () => {
    await open();
    await type('dana@example.com');
    expect(await enter(0)).toBe(1);
    expect(await enter(1, true)).toBeNull();
    // The last one is not needed, and the one before it still is.
    expect(await enter(2)).toBe(1);
    await type('dana@example.com', TYPED);
    expect(await enter(2)).toBeNull();
  });
});

describe('what a person types for a sign-in', () => {
  it('goes out by the name of its field, and an empty one is left out', async () => {
    await open();
    expect(button('save').disabled).toBe(true);
    await type('dana@example.com', '  ');
    expect(button('save').disabled).toBe(true);
    await save();
    expect(given).toEqual([]);
    await type('dana@example.com', TYPED, ' ');
    expect(button('save').disabled).toBe(false);
    await save();
    expect(given).toEqual([{ type: 'save', values: { user: 'dana@example.com', password: TYPED } }]);
  });

  it('goes out as it is where T3 wants one value', async () => {
    await open(ONE);
    await type(TYPED);
    await save();
    expect(given).toEqual([{ type: 'save', secret: TYPED }]);
  });

  it('is in no field from the press on, and in nothing else of the page', async () => {
    const { own, shared } = installSessionStorage();
    Object.assign(window, { localStorage: window.sessionStorage });
    vi.stubGlobal('localStorage', window.sessionStorage);
    vi.stubGlobal('sessionStorage', window.sessionStorage);
    await open();
    await type('dana@example.com', TYPED);
    expect(looks()).not.toContain(TYPED);
    expect(hasUnsentWork()).toBe(true);
    let end = (_: unknown) => {};
    answer = () => new Promise((_, fail) => { end = fail; });
    await save();
    expect(inBoxes()).toEqual(['', '', '']);
    expect(words()).toContain('Saving…');
    expect([button('save').disabled, button('decline').disabled, hasUnsentWork()]).toEqual([true, true, false]);
    // A second press sends nothing.
    await type('dana@example.com', TYPED);
    await save();
    expect(given).toHaveLength(1);
    await act(async () => end(refusal(true)));
    expect(looks()).not.toContain(TYPED);
    expect([...own, ...shared]).toEqual([]);
  });

  it('comes back only when none of it went out', async () => {
    await open();
    await type('dana@example.com', TYPED);
    answer = async () => { throw refusal(false); };
    await save();
    expect(inBoxes()).toEqual(['dana@example.com', TYPED, '']);
    expect(words()).toContain('Not sent T3 on Studio did not take this answer.');
    expect(button('save').disabled).toBe(false);
    for (const lost of [refusal(true, 'T3 did not answer, so it is not known whether your answer arrived.'), new Error('Failed to fetch')]) {
      await type('dana@example.com', TYPED);
      answer = async () => { throw lost; };
      await save();
      expect(inBoxes()).toEqual(['', '', '']);
      expect(words()).toMatch(/Not known yet whether your answer arrived .* T3 takes only the first one, so you can give it again\./);
    }
  });

  it('does not come back when T3 waits for it no more, and is not said to be gone for another reason', async () => {
    await open();
    await type('dana@example.com', TYPED);
    answer = async () => { throw refusal(false, 'T3 no longer waits for this.', { isOver: true }); };
    await save();
    expect(inBoxes()).toEqual(['', '', '']);
    expect(words()).toContain('Not sent T3 no longer waits for this.');
    expect(words()).not.toContain('out of sight');
    expect(button('save').disabled).toBe(true);
  });

  it('does not come back after a "Decline" that did not go out', async () => {
    await open();
    await type('dana@example.com', TYPED);
    await minutes(1);
    answer = async () => { throw refusal(false); };
    await decline();
    expect([given, inBoxes()]).toEqual([[{ type: 'decline' }], ['', '', '']]);
    expect(words()).toContain('Not sent');
  });

  it('is gone once the page was out of sight for long, also where a phone stopped its timers', async () => {
    await open();
    await type('dana@example.com', TYPED);
    await turn('hidden');
    await minutes(4);
    await turn('visible');
    await minutes(4);
    expect(inBoxes()).toEqual(['dana@example.com', TYPED, '']);
    await turn('hidden');
    await minutes(5);
    expect(inBoxes()).toEqual(['', '', '']);
    await turn('visible');
    expect(words()).toContain('This page was out of sight for a while, so what you typed is gone.');
    await type('dana@example.com', TYPED);
    expect(words()).not.toContain('out of sight');
    await turn('hidden');
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await turn('visible');
    expect(inBoxes()).toEqual(['', '', '']);
  });

  it('is gone with the page, with the card and with its words', async () => {
    await open();
    await type('dana@example.com', TYPED);
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(inBoxes()).toEqual(['', '', '']);
    await type('dana@example.com', TYPED);
    await open(FIELDS, { way: { mark: 'b', isReadable: true } });
    expect([inBoxes(), button('save').disabled]).toEqual([['', '', ''], true]);
    await type('dana@example.com', TYPED);
    await leave();
    expect(inBoxes()).toEqual(['', '', '']);
  });

  it('does not come back to a page that was out of sight while it was on its way', async () => {
    await open();
    await type('dana@example.com', TYPED);
    let end = (_: unknown) => {};
    answer = () => new Promise((_, fail) => { end = fail; });
    await save();
    await turn('hidden');
    await minutes(5);
    await act(async () => end(refusal(false)));
    expect(inBoxes()).toEqual(['', '', '']);
    expect(words()).toMatch(/so what you typed is gone\. Not sent/);
  });

  it('is told as not sent where the card is gone by then', async () => {
    await open();
    await type('dana@example.com', TYPED);
    let end = (_: unknown) => {};
    answer = () => new Promise((_, fail) => { end = fail; });
    await save();
    await leave();
    await act(async () => end(refusal(false, 'This was already declined in T3.')));
    expect(missed.mock.calls).toEqual([[{ error: 'This was already declined in T3.', repeat: false, mayHaveArrived: false }]]);
    expect(inBoxes()).toEqual(['', '', '']);
  });

  it('fills no field of the next card, however late it ends and in whatever way', async () => {
    for (const end of [refusal(false), refusal(true, 'T3 did not answer, so it is not known whether your answer arrived.'), new Error('Failed to fetch')]) {
      await open();
      await type('dana@example.com', TYPED);
      let ends = (_: unknown) => {};
      answer = () => new Promise((_, fail) => { ends = fail; });
      await save();
      await leave();
      // The next card asks for the same things in the same place.
      await open(FIELDS, { way: { mark: 'b', isReadable: true } });
      await minutes(1);
      await act(async () => ends(end));
      expect(inBoxes()).toEqual(['', '', '']);
      expect(words()).not.toMatch(/Not sent|Not known yet/);
      await leave();
    }
    expect(missed).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(missed.mock.calls)).not.toContain(TYPED);
  });

  it('stays where it is while its machine is away', async () => {
    await open();
    await type('dana@example.com', TYPED);
    await open(FIELDS, { blocked: 'Studio cannot be reached right now.' });
    expect(words()).toContain('Studio cannot be reached right now.');
    expect([button('save').disabled, button('decline').disabled]).toEqual([true, true]);
    await save();
    expect([given, inBoxes()]).toEqual([[], ['dana@example.com', TYPED, '']]);
    await open();
    await save();
    expect(given).toHaveLength(1);
  });
});

it('takes no "Decline" that was meant for the card before', async () => {
  await open();
  await decline();
  expect(given).toEqual([]);
  await act(async () => { await vi.advanceTimersByTimeAsync(700); });
  await decline();
  expect(given).toEqual([{ type: 'decline' }]);
});

it('says that T3 asks for something else by now', async () => {
  await open();
  expect(words()).not.toContain('T3 changed');
  await open(FIELDS, { way: { mark: 'b', isReadable: true } });
  expect(words()).toContain('T3 changed what it asks for. Read it again, then answer.');
});

it('says who can read along where the page came over plain http', () => {
  const withoutTailscale = t3State({ machines: { laptop: pages(['lan', 'http://192.168.1.20:3773']) } });
  const at = (address: string, t3 = t3State()) => readAlong(t3, new URL(address));
  for (const safe of ['https://dusk.example.com', 'http://localhost:8470', 'http://127.0.0.1:8470', 'http://100.101.102.103:8470', 'http://studio.example.ts.net:8470']) expect(at(safe)).toBeNull();
  for (const open of ['http://192.168.1.20:8470', 'http://studio.local:8470', 'http://dusk.example.com']) {
    expect(at(open)).toBe('The address of this page starts with http, so others on the same network could read what you type here.');
  }
  // Tailscale gives its machines such names too, and nobody can tell from here.
  expect(at('http://studio:8470')).toBe('Unless you opened this page over Tailscale, others on the same network could read what you type here.');
  expect(at('http://studio:8470', withoutTailscale)).toContain('starts with http');
});
