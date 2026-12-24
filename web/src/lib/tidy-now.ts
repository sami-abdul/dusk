import { useSyncExternalStore } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { failureText } from './api';
import { sayTidied } from './card-moves';
import { pr11Api, tidiedBefore } from './pr11-api';
import type { TidyingHold, TidyingOutcome } from './pr11-types';
import type { DashboardSnapshot } from './types';

/** "Tidy now": one run, one state and one notice, whether the sidebar's button was pressed or the one in Settings. */

/** Where Settings opens for what is missing: at the switch, at the plans or at what tidying does. */
export const TIDYING_PLACES = ['tidying', 'tidying-plan', 'tidying-parts'] as const;
export type TidyingPlace = (typeof TIDYING_PLACES)[number];

export interface Press {
  /** Puts the server's answer on the page. */
  show: (snapshot: DashboardSnapshot) => void;
  openSettings: (place: TidyingPlace) => void;
}

type Run = Awaited<ReturnType<typeof pr11Api.runAllAutomation>>;
type Ended = (run: Run | null, trouble: unknown) => void;

/** As long as a notice with a button stays. */
const STAYS_MS = 8_000;
const NOTE = 'tidying';

const HOLDS: Record<TidyingHold, { title: string; line: string; place: TidyingPlace }> = {
  pick: { title: 'Tidying has no plan yet', line: 'It can find more once you pick one.', place: 'tidying-plan' },
  off: { title: 'Tidying is off', line: 'It can find more once you turn it on.', place: 'tidying' },
  // The server says why.
  pause: { title: 'Tidying is paused', line: '', place: 'tidying-plan' },
  room: { title: 'None of your plans can tidy right now', line: 'Fix one of them in T3, or wait until one has room again.', place: 'tidying-plan' },
  parts: { title: 'Everything that tidying does is turned off', line: 'Turn on what it should do.', place: 'tidying-parts' },
};

let runs = false;
const watchers = new Set<() => void>();
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};
function setRuns(now: boolean): void {
  runs = now;
  for (const tell of watchers) tell();
}

/** Whether tidying runs. `elsewhere` says that the server knows of a run, which another window or the clock may have started. */
export const useTidying = (elsewhere: boolean): boolean => useSyncExternalStore(watch, () => runs, () => false) || elsewhere;

let begin: (() => Ended) | null = null;
/** Settings hears when a run begins and how it ended, since a run also changes what stands there. */
export function followRuns(begins: () => Ended): void {
  begin = begins;
}

export function forgetRunForTest(): void {
  setRuns(false);
}

/** Runs all that tidying does and says what came of it. */
export async function tidyNow(press: Press): Promise<void> {
  if (runs) return;
  setRuns(true);
  // What the last press said goes. A notice with the same ID would also keep its old words and button.
  toast.dismiss(NOTE);
  const end = begin?.();
  let run: Run | null = null;
  let trouble: unknown = null;
  try {
    run = await pr11Api.runAllAutomation();
  } catch (err) {
    trouble = err;
  }
  // First what stands on the page, so that no button is there for a second run while the first still shows.
  if (run) press.show(run.snapshot);
  setRuns(false);
  end?.(run, trouble);
  const outcome = run ? run.outcome : tidiedBefore(trouble);
  if (outcome) say(outcome, press, run);
  else toast.error('Tidying did not work', { id: NOTE, description: failureText(trouble) });
}

/** `run` is null when a part of it failed. */
function say({ closed, did, unfinished, hold, already }: TidyingOutcome, { show, openSettings }: Press, run: Run | null): void {
  if (already) return void toast.info('Tidying is running already', { id: NOTE });
  const missing = hold && HOLDS[hold];
  const why = hold === 'pause' ? run?.settings.providerNote?.replace(`${missing!.title}. `, '') ?? '' : missing?.line ?? '';
  const way = missing && { label: 'Open Settings', go: () => openSettings(missing.place) };
  const told = missing ? `${missing.title}. ${why}`.trim() : '';
  const lines = (...said: string[]) => said.filter(Boolean).join(' ') || undefined;
  if (closed.length > 0) {
    sayTidied(closed, show, {
      card: closed.length === 1 ? run?.snapshot.cards.find(({ id }) => id === closed[0].id) : undefined,
      line: lines(did, unfinished, told),
      type: run ? undefined : 'warning',
      cancel: way ? { label: way.label, onCancel: way.go } : undefined,
    });
    return;
  }
  const opts = { id: NOTE, duration: STAYS_MS, action: way ? { label: way.label, onAction: way.go } : undefined };
  if (did) {
    toast[run ? 'success' : 'warning']('Tidied up', { ...opts, description: lines(did, unfinished, told) });
  } else if (unfinished) {
    toast[run ? 'warning' : 'error']('Tidying did not finish', { ...opts, description: lines(unfinished, told) });
  } else if (missing) toast.info(missing.title, { ...opts, description: lines(why) });
  else toast.success('Nothing to tidy', opts);
}
