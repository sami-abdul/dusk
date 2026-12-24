import type { ScanPreviewResult } from './onboarding-types';

/** The read of T3 that the plans on the tidying screen come from. */
export interface ScanState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  result: ScanPreviewResult | null;
  /** The last read failed, so `result` is what the one before it found, if there was one. */
  stale?: boolean;
  /** Setup read again for a minute, and this computer's T3 still did not answer. Only the person reads again now. */
  waited?: boolean;
}

export const idleScan: ScanState = { status: 'idle', result: null };

/**
 * Whether this computer's T3 may name its plans any moment, so the open screen reads again by itself: it
 * is connecting, or it is offline, where the connection is tried again and again.
 */
export function waitsForPlans({ status, result, waited }: ScanState): boolean {
  if (status !== 'ready' || waited || !result) return false;
  return result.machines.some(({ state, thisDevice }) => thisDevice && (state === 'sending' || state === 'offline'));
}
