import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { CardGlassToaster } from '@/components/CardGlassToaster';
import { GlassToast, GlassToastAction, GlassToastDescription, type GlassToastData } from '@/components/liquid-glass/glass-toast';
import { byAttr, byType, call, findAll, type Props } from '@/components/onboarding/__tests__/harness';
import { KeyCap } from '@/lib/key-cap';

vi.mock('@/lib/card-moves', () => ({ takesBackNext: (id: string) => id === 'last' }));

const jump = vi.fn();
const measured = () => undefined;
const toaster = CardGlassToaster({ onJumpToCard: jump, frontRef: measured }) as ReactElement<{
  gather?: boolean;
  children: (notice: Partial<GlassToastData<ReactNode>>, place: { index: number; leaving: boolean }) => ReactElement<{ children: ReactElement<Props> }>;
}>;
const notice = (about: Partial<GlassToastData<ReactNode>>, place = { index: 0, leaving: false }) =>
  toaster.props.children({ id: 'n', title: 'Marked done', ...about }, place);

describe('the notices of the app', () => {
  it('leave the page still as they arrive', () => {
    // Bending the page shows an old picture of the list over the new one for about a second.
    expect(isValidElement(toaster) && toaster.props.gather).toBe(false);
  });

  it('name their card, and a press on the name opens it', async () => {
    const words = byType(notice({ data: { cardId: 'a', cardTitle: 'Pick a colour' }, description: 'Remembered.' }), GlassToastDescription);
    // Only what stands in the title and the description is read out.
    const name = byAttr(words.children, 'data-toast-open-card', 'a');
    expect(findAll(name.children, (el) => el.props.text === 'Pick a colour')).toHaveLength(1);
    expect(findAll(words.children, (el) => el.props.children === 'Remembered.')).toHaveLength(1);
    await call(name.onClick, { currentTarget: { blur: vi.fn() } });
    expect(jump).toHaveBeenCalledExactlyOnceWith('a');
    // Without a card the words are the notice's own.
    expect(byType(notice({ description: 'Everything is up to date.' }), GlassToastDescription).children).toBeUndefined();
  });

  it('do not keep the focus once something in them is pressed, because they would stay for as long', async () => {
    const about = notice({ data: { cardId: 'a' }, action: { label: 'Undo', onAction: () => undefined } });
    const pressed = { currentTarget: { blur: vi.fn() } };
    await call(byAttr(byType(about, GlassToastDescription).children, 'data-toast-open-card').onClick, pressed);
    await call(byType(about, GlassToastAction).onClick, pressed);
    expect(pressed.currentTarget.blur).toHaveBeenCalledTimes(2);
    // The mouse does not even bring it there.
    const down = { preventDefault: vi.fn() };
    await call(byType(about, GlassToast).onMouseDown, down);
    expect(down.preventDefault).toHaveBeenCalledOnce();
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
