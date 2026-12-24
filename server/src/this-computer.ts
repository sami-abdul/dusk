import os from 'node:os';
import { BRAND } from '@dusk/shared/brand';

/** This computer's name as its person gave it, for a screen. macOS adds `.local` to it. Empty when it has none. */
export function computerName(): string {
  return os.hostname().replace(/[\u0000-\u001f\u007f]+/g, '').trim().replace(/\.local$/i, '').slice(0, 64);
}

/** What this app calls itself in T3's list of clients: its name and this computer's, so a person finds it there. */
export function clientName(): string {
  const computer = computerName();
  return computer ? `${BRAND.name} on ${computer}` : BRAND.name;
}
