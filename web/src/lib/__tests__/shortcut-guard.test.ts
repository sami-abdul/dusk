import { describe, expect, it } from 'vitest';
import { modalDialogOpen } from '../shortcut-guard';

describe('global shortcuts and modal dialogs', () => {
  it('see any open modal dialog, wherever it was rendered', () => {
    const doc = (hit: boolean) =>
      ({ querySelector: (selector: string) => (hit && selector === '[role="dialog"][aria-modal="true"]' ? {} : null) }) as unknown as Document;
    expect(modalDialogOpen(doc(true))).toBe(true);
    expect(modalDialogOpen(doc(false))).toBe(false);
    expect(modalDialogOpen(undefined)).toBe(false);
  });
});
