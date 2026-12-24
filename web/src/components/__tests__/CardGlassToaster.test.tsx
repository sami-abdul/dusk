import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';
import { CardGlassToaster } from '@/components/CardGlassToaster';

describe('the notices of the app', () => {
  it('leave the page still as they arrive', () => {
    // Bending the page shows an old picture of the list over the new one for about a second.
    const toaster = CardGlassToaster({ onJumpToCard: () => undefined });
    expect(isValidElement<{ gather?: boolean }>(toaster) && toaster.props.gather).toBe(false);
  });
});
