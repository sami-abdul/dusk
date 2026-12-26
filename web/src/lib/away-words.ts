import { BRAND } from '@dusk/shared/brand';

/**
 * Why Dusk cannot be reached, as far as a browser can tell.
 *
 * - `updating`: it said that another version starts in its place.
 * - `stopped`: its computer answers, and nothing runs there at its address.
 * - `silent`: no answer comes at all.
 * - `offline`: this device itself has no network.
 */
export type Away = 'updating' | 'stopped' | 'silent' | 'offline';

/** How long an update may take. When nothing answers after that, a page says what it finds. */
export const UPDATE_LIMIT_MS = 3 * 60_000;

/** Stands in front of the command, in place of the hint, where the page knows it. */
export const START_WITH = 'To start it, run this in a terminal:';

export const REMOVED = `If you removed ${BRAND.name}, close this page.`;

export interface AwayWords {
  title: string;
  hint: string;
}

/** What the page that a browser keeps says once Dusk answers. */
export const OPENING: AwayWords = { title: `${BRAND.name} is opening`, hint: '' };

/**
 * What a page says while Dusk is away. `computer` is the name of the computer Dusk runs on, empty when
 * it is not known, and `null` for a page that is open on that computer.
 *
 * The build puts the same words into the page a browser keeps for then: see web/vite/brand-shell.ts.
 */
export function awayWords(away: Away, computer: string | null): AwayWords {
  if (away === 'updating') {
    return { title: `${BRAND.name} is being updated${computer ? ` on ${computer}` : ''}`, hint: 'It is back in a moment.' };
  }
  if (computer === null) {
    return away === 'silent'
      ? { title: `${BRAND.name} does not answer`, hint: 'It may be busy.' }
      : { title: `${BRAND.name} is not running`, hint: 'Start it again on this computer.' };
  }
  switch (away) {
    case 'offline':
      return { title: 'This device is offline', hint: 'Check its wifi or mobile network.' };
    case 'stopped':
      return { title: `${BRAND.name} is not running on ${computer || 'its computer'}`, hint: 'Start it there.' };
    case 'silent':
      return { title: `${computer || `The computer ${BRAND.name} runs on`} does not answer`, hint: 'It may be asleep, off or out of reach.' };
  }
}
