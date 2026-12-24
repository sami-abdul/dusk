import { BRAND, type ScanMachine, type ScanMachineState } from '@dusk/shared';
import type { ScanPreviewResult } from './onboarding-types';

/** The import screen's rules: the scan it shows, its machines, and what the count leaves out. */

export interface ScanState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  result: ScanPreviewResult | null;
  error: string | null;
  /** The last read failed, so `result` is what the one before it found, if there was one. */
  stale?: boolean;
  /** Setup read again for a minute and threads are still missing. Only the person scans again now. */
  waited?: boolean;
}

export const idleScan: ScanState = { status: 'idle', result: null, error: null };

/**
 * Whether threads may come any moment, so the open screen reads T3 again by itself: a machine is sending
 * them, or it is offline, where the connection is tried again and again. With `ownOnly` another machine
 * does not count while there are threads to show.
 */
export function waitsForThreads({ status, result, waited }: ScanState, ownOnly = false): boolean {
  if (status !== 'ready' || waited || !result) return false;
  return Boolean(result.connecting) || result.machines.some(({ state, thisDevice }) => (state === 'sending' || state === 'offline') && (!ownOnly || thisDevice));
}

/**
 * What stands beside a machine's name: how many threads came from it, and why there are none or may be
 * more. Once setup no longer waits for its threads (`waited`), it does not say that they are coming.
 */
export function machineText({ state, threads }: ScanMachine, waited = false): string {
  const none: Record<ScanMachineState, string> = {
    read: 'No threads to import', sending: waited ? 'Threads not here yet' : 'Still sending its threads', offline: 'Offline',
    signed_out: 'Needs connecting again', off: 'Turned off',
  };
  if (threads === 0) return none[state];
  const some: Record<ScanMachineState, string> = {
    read: '', sending: waited ? ', not all here yet' : ' so far', offline: ', offline now', signed_out: ', needs connecting again', off: ', turned off now',
  };
  return `${threads} ${threads === 1 ? 'thread' : 'threads'}${some[state]}`;
}

/**
 * What brings in the threads of the machines that sent none, one line for each reason. Once setup no
 * longer waits, a machine that sent only a part has its line too.
 */
export function machineHints(machines: readonly ScanMachine[], waited = false): string[] {
  const hint = (state: ScanMachineState, words: (names: string, one: boolean) => string): string[] => {
    const names = machines.filter((machine) => machine.state === state && (state === 'sending' || machine.threads === 0)).map((machine) => machine.name);
    if (!names.length) return [];
    return [words(names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`, names.length === 1)];
  };
  return [
    ...(waited ? hint('sending', (names) => `You can go on. The threads of ${names} come in by themselves.`) : []),
    ...hint('offline', (names, one) => `The threads of ${names} come in once ${one ? 'it is' : 'they are'} back online.`),
    ...hint('signed_out', (names, one) => `Connect ${names} again in Settings, Connections, to bring in ${one ? 'its' : 'their'} threads.`),
    ...hint('off', (names, one) => `Turn on ${names} in Settings, Connections, to bring in ${one ? 'its' : 'their'} threads.`),
  ];
}

/** The threads that are not in the count, in one line with the reasons. Null when there are none. */
export function leftOutText({ subagents, settled, archived, filtered }: ScanPreviewResult['totals']['excluded']): string | null {
  const parts = ([
    [subagents, 'that agents started'],
    [settled, 'settled'],
    [archived, 'archived'],
    // Threads of a name that the settings leave out of the inbox.
    [filtered, `that ${BRAND.name} skips`],
  ] as const).filter(([count]) => count > 0).map(([count, what]) => `${count} ${what}`);
  return parts.length ? `Left out: ${parts.join(', ')}.` : null;
}
