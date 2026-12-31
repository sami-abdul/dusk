import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardGlassToaster, type CardGlassToasterProps } from '@/components/CardGlassToaster';
import { GlassToast, GlassToastAction, GlassToastDescription, type GlassToastData, type GlassToasterProps } from '@/components/liquid-glass/glass-toast';
import { byAttr, byType, call, findAll, type Props } from '@/components/onboarding/__tests__/harness';
import { InlineMarkdown } from '@/components/MarkdownText';
import { cardToastRef } from '@/lib/cardToast';
import { KeyCap } from '@/lib/key-cap';

vi.mock('@/lib/card-moves', () => ({ takesBackNext: (id: string) => id === 'last' }));
const given = vi.hoisted(() => [] as GlassToasterProps[]);
vi.mock('@/components/liquid-glass/glass-toast', async (original) => ({
  ...(await original<typeof import('@/components/liquid-glass/glass-toast')>()),
  GlassToaster: (props: GlassToasterProps) => { given.push(props); return null; },
}));

const jump = vi.fn();
const measured = () => undefined;
const screen = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
let root: Root;
const show = (props: Partial<CardGlassToasterProps> = {}) =>
  act(async () => root.render(<CardGlassToaster onJumpToCard={jump} frontRef={measured} {...props} />));
const notice = (about: Partial<GlassToastData<ReactNode>>, place = { index: 0, leaving: false }) =>
  (given.at(-1)!.children as unknown as (item: Partial<GlassToastData<ReactNode>>, at: typeof place) => ReactElement<{ children: ReactElement<Props> }>)(
    { id: 'n', title: 'Marked done', ...about }, place);

beforeEach(async () => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerHeight: 844, visualViewport: screen, HTMLIFrameElement: class {} }));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  await show();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('the notices of the app', () => {
  it('leave the page still as they arrive, and stay on the part an iPhone shows above its keyboard', async () => {
    const push = (offsetTop: number) =>
      act(async () => { screen.offsetTop = offsetTop; screen.dispatchEvent(new Event('scroll')); });
    await show({ side: 'top', offset: 68 });
    // Bending the page would show an old picture of the list over the new one for about a second.
    expect(given.at(-1)).toMatchObject({ gather: false, offset: 68 });
    await push(120);
    expect(given.at(-1)?.offset).toBe(188);
    // On a computer they stand at the foot of the side bar.
    await show({ side: 'bottom', offset: 40 });
    expect(given.at(-1)?.offset).toBe(40);
  });

  it('name their card, and a press on the name opens it', async () => {
    const words = byType(notice({ data: { cardId: 'a', cardTitle: 'Pick a colour' }, description: 'Remembered.' }), GlassToastDescription);
    // Only what stands in the title and the description is read out.
    const name = byAttr(words.children, 'data-toast-open-card', 'a');
    expect(findAll(name.children, (el) => el.props.text === 'Pick a colour')).toHaveLength(1);
    // Under "Reply sent to Laptop" a bare "The run stopped" reads as the end of that reply.
    expect(JSON.stringify(name.children)).toMatch(/"“".*"”"/);
    expect(findAll(words.children, (el) => el.props.children === 'Remembered.')).toHaveLength(1);
    await call(name.onClick, { currentTarget: { matches: () => false } });
    expect(jump).toHaveBeenCalledExactlyOnceWith('a');
    // The card on the screen is named, and needs no way there.
    await show({ openCardId: 'a' });
    const here = byType(notice({ data: { cardId: 'a', cardTitle: 'Pick a colour' } }), GlassToastDescription);
    expect(findAll(here.children, (el) => el.props.text === 'Pick a colour')).toHaveLength(1);
    expect(findAll(here.children, (el) => el.type === 'button')).toHaveLength(0);
    // Without a card the words are the notice's own.
    expect(byType(notice({ description: 'Everything is up to date.' }), GlassToastDescription).children).toBeUndefined();
  });

  it('name a question of Flow letter by letter', () => {
    const odd = 'Put a <br> and `two` [three';
    const card = { id: 'card_f', title: 'Cart', summary: 'What?', metadata: { flowAsk: 'ask-12', flowTitle: odd }, kind: 'decision', source: 't3' } as unknown as Parameters<typeof cardToastRef>[0];
    const words = byType(notice({ data: cardToastRef(card) as unknown as Record<string, unknown> }), GlassToastDescription);
    expect(findAll(words.children, (el) => el.props.text === odd && el.props.exact === true)).toHaveLength(1);
    expect(renderToStaticMarkup(<InlineMarkdown exact text={odd} />)).toBe('Put a &lt;br&gt; and `two` [three');
  });

  it('do not keep the focus once something in them is pressed, because they would stay for as long', async () => {
    const about = notice({ data: { cardId: 'a' }, action: { label: 'Undo', onAction: () => undefined } });
    const notices = byType(about, GlassToast);
    const went: string[] = [];
    const pressed = (focused: boolean) => ({ currentTarget: { matches: () => focused, blur: () => went.push('out') } });
    const from = (inNotices: boolean) => ({ relatedTarget: { closest: () => (inNotices ? {} : null), focus: () => went.push('back') } });
    // With the keyboard, from a row of the list to a notice and on to its button.
    await call(notices.onFocus, from(false));
    await call(notices.onFocus, from(true));
    await call(byType(about, GlassToastAction).onClick, pressed(true));
    await call(byAttr(byType(about, GlassToastDescription).children, 'data-toast-open-card').onClick, pressed(true));
    expect(went).toEqual(['out', 'back', 'out', 'back']);
    // The mouse does not even bring it there.
    const down = { preventDefault: vi.fn() };
    await call(notices.onMouseDown, down);
    await call(byType(about, GlassToastAction).onClick, pressed(false));
    expect([down.preventDefault.mock.calls.length, went.length]).toEqual([1, 4]);
  });

  it('show the key Z on the one it takes back', () => {
    const undo = (id: string) => byType(notice({ id, action: { label: 'Undo', onAction: () => undefined } }), GlassToastAction);
    const caps = (id: string) => findAll(undo(id).children, (el) => el.type === KeyCap).map((el) => el.props.children);
    expect([caps('last'), undo('last')['aria-keyshortcuts']]).toEqual([['Z'], 'Z']);
    expect([caps('earlier'), undo('earlier')['aria-keyshortcuts']]).toEqual([[], undefined]);
  });

  it('are measured one at a time: the newest that stays', () => {
    const ref = (index: number, leaving: boolean) => notice({}, { index, leaving }).props.children.props.ref;
    // One that leaves keeps its place, so for a moment two are the newest.
    expect([ref(0, false), ref(0, true), ref(1, false)]).toEqual([measured, undefined, undefined]);
  });
});
