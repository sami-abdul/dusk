/** How many bars the live voice meter shows. */
export const VOICE_BARS = 48;

/**
 * Loudness of one analyser frame, 0 to 1. The analyser hands back unsigned bytes centred on
 * 128, so the root mean square of the distance from 128 is the level. Speech sits low on that
 * scale, so it is lifted before it is drawn: a normal speaking voice fills about two thirds.
 */
export function rmsLevel(samples: ArrayLike<number>): number {
  const n = samples.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const centred = (samples[i] - 128) / 128;
    sum += centred * centred;
  }
  const rms = Math.sqrt(sum / n);
  return Math.max(0, Math.min(1, rms * 3.4));
}

export function emptyLevels(size = VOICE_BARS): number[] {
  return new Array<number>(size).fill(0);
}

/** The meter scrolls: the newest level enters on the right and the oldest leaves on the left. */
export function pushLevel(levels: readonly number[], value: number, size = VOICE_BARS): number[] {
  const next = levels.length >= size ? levels.slice(levels.length - size + 1) : levels.slice();
  next.push(Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0);
  while (next.length < size) next.unshift(0);
  return next;
}

/** `0:07`, `1:42`. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
