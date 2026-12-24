import os from 'node:os';

/** This computer's name as its person gave it, for a screen. macOS adds `.local` to it. Empty when it has none. */
export function computerName(): string {
  return os.hostname().replace(/[\u0000-\u001f\u007f]+/g, '').trim().replace(/\.local$/i, '').slice(0, 64);
}
