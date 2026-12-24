import { describe, expect, it } from 'vitest';
import { isOverlayTarget } from '@/lib/key-scope';

/** Something with the focus in a surface of this role, on a page with or without an open dialog. */
const inside = (role: string, { state = 'open', dialog = false } = {}) => ({
  closest: (selector: string) => selector.split(', ').some((one) =>
    one.startsWith(`[role="${role}"]`) && !(state === 'closed' && one.endsWith(':not([data-state="closed"])'))) ? {} : null,
  ownerDocument: { querySelector: (selector: string) => (dialog && selector === '[role="dialog"]' ? {} : null) },
}) as unknown as EventTarget;

describe('who owns a key', () => {
  it('is the dialog, the menu or the list that has the focus', () => {
    expect(['dialog', 'menu', 'listbox', 'main'].map((role) => isOverlayTarget(inside(role)))).toEqual([true, true, true, false]);
    expect(isOverlayTarget(null)).toBe(false);
  });

  it('is what lies below a menu that fades out with the focus still in it', () => {
    // P, a priority, then X at once: the X was lost.
    expect(isOverlayTarget(inside('menu', { state: 'closed' }))).toBe(false);
    expect(isOverlayTarget(inside('menu', { state: 'closed', dialog: true }))).toBe(true);
  });
});
