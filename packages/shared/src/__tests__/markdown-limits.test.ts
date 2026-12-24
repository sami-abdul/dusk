import { expect, it } from 'vitest';
import { markdownLimits, TooMuchMarkdown } from '../markdown-limits.js';

// Whole texts are read in the page's own tests, in `web/src/components/rich/__tests__/hard-texts.test.tsx`.
it('counts each character, also one that is read again, and ends the reading after the last step', () => {
  const nothing = () => undefined;
  const effects = { consume: nothing as (code: number) => void, enter: nothing, exit: nothing, attempt: nothing, check: nothing, interrupt: nothing };
  const { text } = markdownLimits(100) as unknown as { text: { text: Record<string, { tokenize: (...args: unknown[]) => void }> } };
  text.text[42].tokenize.call({ events: [], parser: { lazy: {} }, now: () => ({ line: 1 }) }, effects, nothing, nothing);
  for (let taken = 0; taken < 100; taken++) effects.consume(97);
  expect(() => effects.consume(97)).toThrow(TooMuchMarkdown);
});
