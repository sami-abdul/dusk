/**
 * The part of the screen that nothing covers: no notch, no home bar and no line that says Dusk is not
 * running. A script cannot read `env()`, so the page has an unseen element of that size, `#safe-area`.
 */
export const safeArea = (): HTMLElement | null =>
  typeof document === 'undefined' ? null : document.getElementById?.('safe-area') ?? null;
