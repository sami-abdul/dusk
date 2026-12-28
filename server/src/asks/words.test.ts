import { describe, expect, it } from 'vitest';
import { asWritten } from './words.js';

describe('what the agent does by itself, as it wrote it', () => {
  it.each([
    ['I delete `logs/*.log`.', 'I delete `logs/*.log`.'],
    ['I delete logs/*.log and tmp/*.log.', 'I delete logs/*.log and tmp/*.log.'],
    ['I delete *.log and *.txt.', 'I delete *.log and *.txt.'],
    ['I clear src/** and `_build`.', 'I clear src/** and `_build`.'],
    ['I move __init__.py and blue_sky.', 'I move __init__.py and blue_sky.'],
    ['I move _build to _dist.', 'I move _build to _dist.'],
  ])('keeps each mark that is part of a name: %s', (text, words) => expect(asWritten(text)).toBe(words));

  it.each([
    ['**I take blue.**', 'I take blue.'], ['I take **blue** and _red_, *now*.', 'I take blue and red, now.'], ['I run `pnpm build`.', 'I run pnpm build.'],
    ['**I take blue.', 'I take blue.'], ['I send both.**', 'I send both.'], ['I take __blue__ (**not** red).', 'I take blue (not red).'], ['“I take blue.”', 'I take blue.'],
  ])('leaves out those of bold, slanted and code: %s', (text, words) => expect(asWritten(text)).toBe(words));
});
