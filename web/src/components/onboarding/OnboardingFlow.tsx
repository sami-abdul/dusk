import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { CircleAlert, Moon, Sun, X } from 'lucide-react';
import { BRAND, T3_DOWNLOAD } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { CONNECTING, useMachines } from '@/hooks/use-machines';
import type { RenewedAlerts } from '@/hooks/useRenewedAlerts';
import { useTouchPrimary } from '@/hooks/use-touch-primary';
import { useAgainWhenBack } from '@/lib/away';
import { isAbsent, isConnecting, isRead } from '@/lib/machines';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';
import { agreedPlan } from '../tidying/plans';
import type { Saver } from '../whatsapp/WhatsAppSetupRow';
import { connectPlan, REPLAY_PLAN, waitPlan } from './connect-step';
import { ConnectorsStep } from './ConnectorsStep';
import { ConnectT3Step } from './ConnectT3Step';
import {
  canOpen,
  clampStep,
  enterOnPlan,
  errorMessage,
  flowKeyIntent,
  flowReducer,
  initialFlowState,
  isSetUp,
  newerChoices,
  preferencesPatch,
  rebasePatch,
  savedPlace,
  screenBeside,
  screensOf,
  startStep,
  takeNewer,
  tidyingAnswer,
  withoutPlanAnswer,
  TIDYING_STEP,
  TOOLS_STEP,
  WORK_STEP,
  withTimeZone,
  type SeenPlan,
} from './flow-state';
import { onboardingApi, OnboardingConflictError, type SaveHooks } from './onboarding-api';
import {
  browserTimeZone,
  combinePatches,
  defaultOnboardingPreferences,
  mergePreferences,
  ONBOARDING_STEP_COUNT,
  ONBOARDING_STEPS,
  type MaintenanceModelConfig,
  type OnboardingFinish,
  type OnboardingMode,
  type OnboardingPreferencesPatch,
  type OnboardingStateDto,
  type OnboardingStatePatch,
} from './onboarding-types';
import { waitsForPlans } from './plan-scan';
import { QuietHoursMobileStep } from './QuietHoursMobileStep';
import { completedCount } from './sample-inbox';
import { SampleInboxStep } from './SampleInboxStep';
import { SCENIC_SKY_STYLE } from './scenic';
import { tidyingFootInView } from './tidying-foot';
import { TidyingStep } from './TidyingStep';
import { useMissingT3 } from './use-missing-t3';
import { describeTarget, useSampleInbox } from './useSampleInbox';
import { WorkstreamsStep } from './WorkstreamsStep';
import './onboarding.css';

export type { OnboardingFinish } from './onboarding-types';

/** Draft choices save this long after the last change, so a burst of clicks is one request. */
export const SAVE_DELAY_MS = 450;
/** How many frames the tidying step watches for its foot to settle on screen before waiting for a scroll or resize. */
const FOOT_WATCH_FRAMES = 90;
/** How soon setup reads the plans again while this computer's T3 is still connecting. */
export const CONNECTING_RESCAN_MS = 1_000;
/**
 * How long the tidying screen keeps reading them, from when it first waited. A read can itself wait a
 * few seconds on the server, so this is a time, not a count of reads.
 */
export const CONNECTING_RESCAN_FOR_MS = 60_000;

/** What the last screen says when another window saved setup while this one finished it. */
const CHANGED_ELSEWHERE = 'Setup was changed in another window. Check your choices here, then finish again.';

/** What every screen after the connect screen says while this device is not connected. */
export const UNPAIRED_NOTE =
  'This device is not connected, so replies cannot reach its T3. Connect it on step 2, or later in Settings, Machines.';
/** The same while its T3 lets this app read alone. */
export const READ_ONLY_NOTE =
  'T3 on this device can be read, but not answered. Allow replies on step 2, or later in Settings, Machines.';

/** A card that is picked already has nothing left to do on Enter, so there the key is the step's own. */
function onPickedCard(target: EventTarget | null): boolean {
  return Boolean((target as Partial<Element> | null)?.closest?.('[data-plan][aria-checked="true"]'));
}

export interface OnboardingFlowProps {
  mode: OnboardingMode;
  /** Settings lies under it. Going back from the first screen leads there, and leaves the page otherwise. */
  fromSettings?: boolean;
  /** The saved onboarding state, or null when it could not be read (a replay still works). */
  state: OnboardingStateDto | null;
  /** Which browsers get alerts, and how this page keeps its own among them. */
  pushStatus: DashboardSnapshot['pushStatus'];
  alerts?: RenewedAlerts;
  dark: boolean;
  /** Left out in T3's window, which has T3's light or dark. */
  onToggleTheme?: () => void;
  onDone: (result: OnboardingFinish) => void;
}

const STAGE_VARIANTS = {
  enter: (direction: number) => ({ opacity: 0, x: direction * 28 }),
  center: { opacity: 1, x: 0 },
  exit: (direction: number) => ({ opacity: 0, x: direction * -28 }),
};

/** A screen's own place in the browser's history, so that the back gesture does what the Back button does. */
function ScreenInHistory({ onBack }: { onBack: () => unknown }) {
  useBackLayer(BACK.setup, true, onBack);
  return null;
}

/**
 * Dusk's setup over a twilight backdrop: six screens, or five without a T3 on this computer. In a first run
 * every choice saves as a draft and "Open Dusk" commits them; Skip or Escape ends setup without changing
 * anything. A preview replays the same screens and saves nothing.
 */
export function OnboardingFlow({
  mode,
  fromSettings = false,
  state,
  pushStatus,
  alerts,
  dark,
  onToggleTheme,
  onDone,
}: OnboardingFlowProps) {
  const firstRun = mode === 'first-run';
  const touch = useTouchPrimary();
  const timeZone = useMemo(() => browserTimeZone(), []);
  const [flow, dispatch] = useReducer(flowReducer, null, () =>
    initialFlowState(
      state?.preferences ?? defaultOnboardingPreferences(), startStep(state, firstRun), firstRun && state?.status === 'in_progress',
      isSetUp(state?.environment.t3)
    )
  );
  const demo = useSampleInbox();

  const dialogRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const demoRef = useRef(demo);
  demoRef.current = demo;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const mounted = useRef(false);
  const done = useRef(false);
  const finishing = useRef(false);
  const pending = useRef<OnboardingStatePatch | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scanSeq = useRef(0);
  // When the tidying screen began waiting for this computer's T3.
  const waitingSince = useRef(0);
  // The server's setup as this window last saw it. Every write names its version, so a write based
  // on an older read is refused with 409 instead of undoing another window's choices.
  const base = useRef<OnboardingStateDto | undefined>(state ?? undefined);
  const version = useRef<number | undefined>(state?.version);
  const track = useMemo<SaveHooks>(() => ({
    onSaved: (next) => {
      base.current = next;
      version.current = next.version;
    },
    onConflict: (current) => {
      base.current = current;
      version.current = current.version;
    },
  }), []);
  const withVersion = useCallback(<T extends object>(body: T): T & { expectedVersion?: number } =>
    version.current === undefined ? body : { ...body, expectedVersion: version.current }, []);

  useFocusTrap(true, dialogRef, { autoFocus: false });

  /**
   * Shows choices and records them in `flowRef` at once, so a save or the final commit built before
   * the next render reads them. A merge after a conflict is never lost to a stale read.
   */
  const applyPrefs = useCallback((patch: OnboardingPreferencesPatch) => {
    flowRef.current = { ...flowRef.current, prefs: mergePreferences(flowRef.current.prefs, patch) };
    if (mounted.current) dispatch({ type: 'prefs', patch });
  }, []);

  /**
   * Brings in what another window saved, in this window's record at once too. When that takes this
   * window back to the tidying step, the saved place follows.
   */
  const applyNewer = useCallback((patch: OnboardingPreferencesPatch) => {
    if (Object.keys(patch).length === 0) return;
    const { step } = flowRef.current;
    flowRef.current = takeNewer(flowRef.current, patch);
    if (mounted.current) dispatch({ type: 'newer', patch });
    if (flowRef.current.step !== step) queueRef.current({ currentStep: savedPlace(flowRef.current.step) });
  }, []);
  const queueRef = useRef<(patch: OnboardingStatePatch) => void>(() => undefined);

  const cancelSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    pending.current = null;
  }, []);

  const flush = useCallback(() => {
    let patch = pending.current;
    cancelSave();
    if (!patch || done.current) return;
    // A lost draft save costs nothing: finishing sends every choice again. Saves leave in order and
    // finishing waits for them, so none lands after the commit.
    onboardingApi.patchState(() => withVersion(patch ?? {}), {
      onSaved: track.onSaved,
      // Another window saved first, and its newer choices win. They show here, they leave this patch
      // and the one still waiting, and only the rest is sent again.
      onConflict: (current) => {
        const before = base.current;
        patch = rebasePatch(patch ?? {}, before, current);
        if (pending.current) pending.current = rebasePatch(pending.current, before, current);
        track.onConflict?.(current);
        applyNewer(newerChoices(before, current));
      },
    }).catch(() => undefined);
  }, [applyNewer, cancelSave, track, withVersion]);

  const queue = useCallback(
    (patch: OnboardingStatePatch) => {
      if (!firstRun || done.current) return;
      pending.current = pending.current ? combinePatches(pending.current, patch) : patch;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(flush, SAVE_DELAY_MS);
    },
    [firstRun, flush]
  );
  queueRef.current = queue;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flush();
    };
  }, [flush]);

  const updatePrefs = useCallback(
    (patch: OnboardingPreferencesPatch) => {
      applyPrefs(patch);
      queue(patch);
    },
    [applyPrefs, queue]
  );

  const go = useCallback(
    (step: number) => {
      const target = clampStep(step);
      if (target === flowRef.current.step || finishing.current || done.current) return;
      dispatch({ type: 'go', step: target });
      queue({ currentStep: savedPlace(target) });
    },
    [queue]
  );
  // A screen moves on or back from itself only. While it animates out it still takes clicks, and the
  // second click of a double-click there must not skip the screen that is on its way in.
  const next = useCallback((from: number) => void (flowRef.current.step === from && go(screenBeside(flowRef.current, from, 1))), [go]);
  const back = useCallback((from: number) => void (flowRef.current.step === from && go(screenBeside(flowRef.current, from, -1))), [go]);
  // Only the main button or Enter can agree to a plan. Going on without one clears the draft.
  // The consent names the plan on screen and the T3 profile it was
  // listed under. It also needs the foot's sentence and the button fully on screen at this moment. In
  // a narrow window the whole page scrolls, so the first Enter may only bring the foot into view and
  // focus the button; the next one answers. Nothing is recorded until then. Where the window can never
  // show both together, as at a high zoom, the press after a reveal that could not fit them goes
  // through, so the step never traps the person.
  const footWontFit = useRef(false);
  // The answer Enter would give and since when it has been on screen, on a clock that cannot be set
  // back. The key handler checks it against the current state, so a press that comes before this
  // render's effect finds no record and is refused, which starts the clock.
  const seenPlan = useRef<SeenPlan>(null);
  const planShownKey = flow.step === TIDYING_STEP ? tidyingAnswer(flow)?.key ?? null : null;
  // The clock starts once the foot is fully on screen, which can be a few frames after the render
  // while the step animates in. Frames check again for a short while; after that a scroll or a resize
  // does, so a foot left off screen costs nothing. An answer that leaves the screen, by leaving the
  // step or a new read of the plans, loses its record, so the clock starts again when it comes back.
  useEffect(() => {
    if (planShownKey === null) {
      seenPlan.current = null;
      return;
    }
    const key = planShownKey;
    let frame = 0;
    let frames = 0;
    const stop = () => {
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      frame = 0;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('scroll', check, true);
        window.removeEventListener('resize', check);
      }
    };
    function check() {
      if (seenPlan.current?.key === key) return stop();
      const foot = tidyingFootInView();
      if (!foot || foot.inView) {
        seenPlan.current = { key, since: performance.now() };
        return stop();
      }
      if (frame === 0 && frames < FOOT_WATCH_FRAMES && typeof requestAnimationFrame === 'function') {
        frames += 1;
        frame = requestAnimationFrame(() => {
          frame = 0;
          check();
        });
      }
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('scroll', check, { capture: true, passive: true });
      window.addEventListener('resize', check, { passive: true });
    }
    check();
    return stop;
  }, [planShownKey]);
  const pickPlan = useCallback((pick: MaintenanceModelConfig) => {
    if (flowRef.current.step !== TIDYING_STEP) return;
    // Recorded at once, so an Enter that comes before the next render never agrees to the card picked before.
    flowRef.current = { ...flowRef.current, pick };
    dispatch({ type: 'pick', pick });
  }, []);
  const leaveTidying = useCallback((withoutPlan = false) => {
    const current = flowRef.current;
    if (current.step !== TIDYING_STEP) return;
    const answer = withoutPlan ? withoutPlanAnswer(current) : tidyingAnswer(current);
    if (!answer) return;
    const foot = withoutPlan ? null : tidyingFootInView();
    // Not on the page yet: nothing has been seen, so nothing is recorded and the step stays.
    if (foot && !foot.mounted) return;
    if (foot && !foot.inView && !footWontFit.current) {
      footWontFit.current = !foot.reveal();
      seenPlan.current = { key: answer.key, since: performance.now() };
      return;
    }
    footWontFit.current = false;
    seenPlan.current = null;
    if (answer.kind === 'agree') updatePrefs({ maintenanceModel: answer.consent.plan, maintenanceConsent: answer.consent });
    else if (answer.kind === 'later') updatePrefs({
      maintenanceModel: null, maintenanceConsent: null, ...(answer.declinedPlan && { declinedPlan: true }),
    });
    dispatch({ type: 'tidying-settled', later: answer.kind === 'later' });
    go(TIDYING_STEP + 1);
  }, [go, updatePrefs]);

  const loadScanRef = useRef<(refresh?: boolean, quiet?: boolean) => Promise<void>>(async () => undefined);
  const loadScan = useCallback(
    async (refresh = false, quiet = false, freshPlans = false) => {
      const id = ++scanSeq.current;
      if (!quiet) dispatch({ type: 'scan-start' });
      try {
        const result = await onboardingApi.scanPreview({ refresh, ...(freshPlans ? { freshPlans } : {}) });
        if (!mounted.current || id !== scanSeq.current) return;
        dispatch({ type: 'scan-done', result });
      } catch {
        if (!mounted.current || id !== scanSeq.current) return;
        dispatch({ type: 'scan-failed', quiet });
      }
    },
    []
  );
  loadScanRef.current = loadScan;
  // Refresh the in-use mark too, so it is still current after leaving the step and coming back.
  useEffect(() => {
    if (flow.elsewhere?.plan) void loadScan(false, true);
  }, [flow.elsewhere, loadScan]);
  /** "Check again": the person wants to see the plans that T3 has now. */
  const readAgain = useCallback(() => void loadScan(true, false, true), [loadScan]);
  useAgainWhenBack(flow.scan.status === 'error', readAgain);
  // This computer's T3 is still connecting, or is offline and may be back. Only while the tidying screen is
  // open and waiting, setup reads again quietly, each read a second after the last answer, for one minute.
  // Then what was read so far stands. Leaving the screen cancels the next read, and coming back to a scan
  // still waiting starts a new minute.
  const waitingScan = flow.step === TIDYING_STEP && waitsForPlans(flow.scan);
  useEffect(() => {
    if (!waitingScan) {
      waitingSince.current = 0;
      return;
    }
    const now = Date.now();
    if (!waitingSince.current) waitingSince.current = now;
    if (now - waitingSince.current >= CONNECTING_RESCAN_FOR_MS) {
      dispatch({ type: 'scan-waited' });
      return;
    }
    const timer = setTimeout(() => void loadScanRef.current(false, true), CONNECTING_RESCAN_MS);
    return () => clearTimeout(timer);
  }, [waitingScan, flow.scan]);

  // The person's T3 machines and what step 2's buttons do with them. The main button connects every
  // machine it can, and setup moves on by itself once they are all connected. Nothing but the button
  // that says so goes on without one. The later screens look too, for a machine that wakes up by then.
  const machines = useMachines(flow.step >= 2);
  const thisDevice = machines.machines?.find((m) => m.source === 'this_device');
  const { missing, beside, ask } = useMissingT3({ machines, t3: machines.t3 ?? state?.environment.t3, open: flow.step === 2, live: firstRun });
  // Going on without T3 while it is still opening keeps setup on its five-step path until the person returns or connects it.
  const [leftOpening, setLeftOpening] = useState(false);
  useEffect(() => {
    if (leftOpening && (flow.step <= 2 || Boolean(thisDevice?.paired))) setLeftOpening(false);
  }, [flow.step, leftOpening, thisDevice?.paired]);
  // The list of machines has the newest word on T3 here, and knows one that was here before and is gone from one that never
  // was. Whatever goes on in this very moment goes by it too.
  const hasT3 = !(missing || leftOpening) && (thisDevice ? !isAbsent(thisDevice) : isSetUp(machines.t3 ?? state?.environment.t3));
  useEffect(() => {
    flowRef.current = { ...flowRef.current, hasT3 };
    dispatch({ type: 't3', hasT3 });
  }, [hasT3]);
  // Whoever comes back to its screen gets a list from now, because that screen goes by what it has said since.
  const { reload: lookAgain } = machines;
  const stepBefore = useRef(flow.step);
  useEffect(() => {
    if (flow.step === 2 && stepBefore.current > 2) lookAgain(true);
    stepBefore.current = flow.step;
  }, [flow.step, lookAgain]);
  const plan = !firstRun ? REPLAY_PLAN : missing ? waitPlan(missing)
    : connectPlan(beside ? { ...machines, machines: machines.machines!.filter((m) => m !== thisDevice), looking: false } : machines);
  const connectRef = useRef({ machines, plan, missing });
  connectRef.current = { machines, plan, missing };
  /** Set while the main button connects machines: setup goes on once they are, to the next step or to the one that was pressed. */
  const opensNext = useRef<{ step?: number } | null>(null);
  /** The main button, and the marker of any later step, which opens that step in place of the next one. */
  const leaveConnect = useCallback((step?: number) => {
    if (flowRef.current.step !== 2) return;
    const { machines: now, plan: { main }, missing: noT3 } = connectRef.current;
    // Whoever has no T3 here was on that later step without it, and is not asked for one again.
    if (step && (noT3 || !flowRef.current.hasT3)) {
      if (noT3?.state === 'opening') setLeftOpening(true);
      go(step);
    } else if (main.kind === 'get') {
      window.open(T3_DOWNLOAD, '_blank', 'noopener,noreferrer');
      ask();
    } else if (main.kind === 'connect') {
      opensNext.current = { step };
      now.connect(main.ids);
    } else if (main.kind === 'reload') now.reload();
    else if (main.kind !== 'wait') go(step ?? screenBeside(flowRef.current, 2, 1));
  }, [ask, go]);
  // It runs for as long as a machine connects, also while the button already offers another one, or goes on without the
  // machines that T3 here has yet to name.
  const pressEnded = plan.main.kind !== 'wait' && !(beside && machines.looking) && !machines.machines?.some(isConnecting);
  const allConnected = plan.main.kind === 'continue';
  useEffect(() => {
    // Leaving the screen while machines connect is a choice of its own, and nothing moves after it.
    if (flow.step !== 2) opensNext.current = null;
    const to = opensNext.current;
    if (to === null || !pressEnded) return;
    opensNext.current = null;
    if (allConnected) go(to.step ?? screenBeside(flowRef.current, 2, 1));
  }, [allConnected, flow.step, go, pressEnded]);

  // Start reading T3 on the connect screen, so the plans are there when the next one opens. A first run
  // whose own device is not connected waits, because its T3 has the plans. When it connects later, or
  // again after it was away, they are read again, on whatever screen. Without a T3 there are none to read.
  const connected = machines.machines ? Boolean(thisDevice && thisDevice.connection.route !== null) : null;
  const waitsForDevice = firstRun && flow.step === 2 && !(thisDevice && isRead(thisDevice));
  /** Whether this device was connected as the plans were last read. At first whether it was as setup opened. */
  const readWith = useRef<boolean | null>(null);
  useEffect(() => {
    const before = readWith.current ?? connected;
    const came = connected === true && !before;
    const first = flow.scan.status === 'idle';
    const read = flow.hasT3 && flow.step >= 2 && (first ? !waitsForDevice : came);
    if (connected !== null) readWith.current = connected && (read || before === true);
    if (read) void loadScan(came, !first && flow.step > 2);
  }, [connected, flow.hasT3, flow.step, flow.scan.status, loadScan, waitsForDevice]);
  // A read that failed on an earlier screen is tried again as the tidying screen opens.
  useEffect(() => {
    if (flow.step === TIDYING_STEP && flowRef.current.scan.stale) void loadScan();
  }, [flow.step, loadScan]);

  // What the open screen still has to save: the chats picked on the tools screen, also without a press on
  // the list's own button, or a name typed on the workstreams screen. When that does not work, the screen
  // stays and says why. A dash to the open screen itself saves nothing.
  const saver = useRef<Saver | null>(null);
  const leaveSaved = useCallback(async (from: number, to = from + 1) => {
    if (to !== from && saver.current && !(await saver.current())) return;
    if (flowRef.current.step === from) go(to);
  }, [go]);

  const finish = useCallback(async () => {
    if (done.current || finishing.current) return;
    if (!firstRun) {
      done.current = true;
      onDoneRef.current({ outcome: 'closed', state });
      return;
    }
    cancelSave();
    finishing.current = true;
    dispatch({ type: 'finish-start' });
    const from = flowRef.current.step;
    try {
      // Built as it leaves, behind any draft save still on its way, so a conflict that save met has
      // already merged the other window's choices into what is committed. When that took this window
      // back to the tidying step, the plan the person agreed to here no longer counts: they are asked
      // first, and nothing is finished.
      const res = await onboardingApi.complete(() => {
        if (flowRef.current.step !== from) throw new Error(CHANGED_ELSEWHERE);
        return withVersion({ preferences: preferencesPatch(withTimeZone(flowRef.current.prefs, timeZone)) });
      }, track);
      done.current = true;
      onDoneRef.current({ outcome: 'completed', state: res.state, applied: res.applied, applyError: res.applyError });
    } catch (err) {
      finishing.current = false;
      const conflict = err instanceof OnboardingConflictError;
      // As with a draft, the other window's newer choices show here and win, and this window's other
      // choices stay. The next try commits what the screen then shows, on top of that save.
      const newer = conflict ? newerChoices(base.current, err.state) : {};
      if (conflict) {
        base.current = err.state;
        version.current = err.state.version;
      }
      const message = conflict ? CHANGED_ELSEWHERE : errorMessage(err, 'Setup was not saved. Try again.');
      if (mounted.current) dispatch({ type: 'finish-failed', error: message });
      applyNewer(newer);
    }
  }, [applyNewer, cancelSave, firstRun, state, timeZone, track, withVersion]);

  const skip = useCallback(() => {
    if (done.current || finishing.current) return;
    // Skip can beat the draft timer. Send the explicit no ahead of the queued Skip request.
    if (pending.current?.declinedPlan) flush();
    done.current = true;
    cancelSave();
    onDoneRef.current({ outcome: firstRun ? 'skipped' : 'closed', state });
  }, [cancelSave, firstRun, flush, state]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const step = flowRef.current.step;
      const { typing, ...target } = describeTarget(event.target);
      const onControl = target.onControl && !onPickedCard(event.target);
      const modifier = event.metaKey || event.ctrlKey || event.altKey;
      if (step === 1) {
        const sample = demoRef.current;
        const tried = completedCount(sample.state) === 3;
        if (event.key === 'Enter' && tried && sample.state.view === 'list' && !modifier && !typing && !onControl) {
          event.preventDefault();
          go(2);
          return;
        }
        if (sample.handleKey(event, 'down')) return;
      }
      const intent = flowKeyIntent({ key: event.key, typing, onControl, modifier, handled: false });
      if (intent === 'escape') {
        event.preventDefault();
        skip();
      } else if (intent === 'next') {
        event.preventDefault();
        if (step === 2) leaveConnect();
        else if (step === TIDYING_STEP) leaveTidying();
        else if (step < ONBOARDING_STEP_COUNT) void leaveSaved(step);
        else void finish();
      }
    };
    // Runs before anything else sees the key, the focused button included. A held Enter repeats, and a
    // repeat on a focused main button would click it, so one press moves one step at most. Just after
    // the tidying step brought its answer into view, Enter waits until it has been seen.
    const onEnterGuard = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;
      const refuse = () => {
        event.preventDefault();
        event.stopPropagation?.();
      };
      if (event.repeat) {
        // In a text of several lines it makes empty lines
        if (!(event.target as Partial<Element> | null)?.closest?.('textarea')) refuse();
        return;
      }
      if (flowRef.current.step !== TIDYING_STEP || done.current || finishing.current) return;
      const key = tidyingAnswer(flowRef.current)?.key ?? null;
      if (key === null) return;
      // Only a press that would give the answer is held back: one on the step's own button, on the
      // picked card, or on no control at all. Enter on another card, which picks it, in a list, with a
      // modifier or mid-composition is left alone.
      const onButton = Boolean((event.target as Partial<Element> | null)?.closest?.('[data-onb-continue]'));
      const { typing, ...target } = describeTarget(event.target);
      const onControl = target.onControl && !onPickedCard(event.target);
      const modifier = event.metaKey || event.ctrlKey || event.altKey;
      if (!onButton && (event.isComposing || flowKeyIntent({ key: event.key, typing, onControl, modifier, handled: false }) !== 'next')) return;
      const foot = tidyingFootInView();
      // Not on the page yet, as while the last step animates out: refuse and record nothing, so the
      // clock starts only once the plan is really on screen. Any press after that starts it too.
      if (foot && !foot.mounted) {
        seenPlan.current = null;
        return refuse();
      }
      // Off screen: the press only brings the foot into view, and the clock starts there.
      if (foot && !foot.inView && !footWontFit.current) {
        footWontFit.current = !foot.reveal();
        seenPlan.current = { key, since: performance.now() };
        return refuse();
      }
      const verdict = enterOnPlan(seenPlan.current, key, performance.now());
      seenPlan.current = verdict.seen;
      if (!verdict.pass) refuse();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (flowRef.current.step === 1) demoRef.current.handleKey(event, 'up');
    };
    const onBlur = () => demoRef.current.dispatch({ type: 'voice-stop' });
    window.addEventListener('keydown', onEnterGuard, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onEnterGuard, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [go, skip, finish, leaveConnect, leaveSaved, leaveTidying]);

  const screens = screensOf(flow);
  /** How many screens lie before the open one. */
  const before = screens.indexOf(flow.step);
  const crumb = ONBOARDING_STEPS[flow.step - 1].crumb;
  const agreed = agreedPlan(flow.prefs);
  const planName = agreed && (flow.scan.result?.maintenance.candidates.find((one) => one.providerInstanceId === agreed.providerInstanceId)?.displayName ?? 'Your plan');
  // After the connect screen, a first run that went on without this device, or without its replies, says so on every
  // screen. That there is no T3 here is no fault.
  const here = firstRun && flow.step >= 3 && flow.hasT3 ? thisDevice?.connection.state : undefined;
  const deviceNote = here === 'read_only' ? READ_ONLY_NOTE
    : here && !['connected', 'connecting', 'off'].includes(here) ? UNPAIRED_NOTE : null;

  let screen: ReactNode;
  switch (flow.step) {
    case 1:
      screen = <SampleInboxStep demo={demo} touch={touch} onContinue={() => next(1)} />;
      break;
    case 2:
      screen = (
        <ConnectT3Step
          live={firstRun}
          machines={beside ? { ...machines, machines: machines.machines!.map((m) => (m === thisDevice && !m.paired ? { ...m, connection: CONNECTING } : m)) } : machines}
          plan={plan}
          missing={missing}
          hostName={state?.environment.hostLabel}
          touch={touch}
          onAsk={ask}
          onContinue={() => leaveConnect()}
          onWithout={() => {
            const noT3 = connectRef.current.missing;
            if (!noT3) return next(2);
            if (flowRef.current.step !== 2) return;
            if (noT3.state === 'opening') setLeftOpening(true);
            go(TOOLS_STEP);
          }}
          onBack={() => back(2)}
        />
      );
      break;
    case TIDYING_STEP:
      screen = (
        <TidyingStep
          flow={flow}
          touch={touch}
          onPick={pickPlan}
          onCheckAgain={readAgain}
          onContinue={() => leaveTidying()}
          onWithoutPlan={() => leaveTidying(true)}
          onBack={() => back(TIDYING_STEP)}
        />
      );
      break;
    case TOOLS_STEP:
      screen = (
        <ConnectorsStep
          mode={mode}
          touch={touch}
          onContinue={() => void leaveSaved(TOOLS_STEP)}
          onBack={() => back(TOOLS_STEP)}
          saver={saver}
        />
      );
      break;
    case WORK_STEP:
      screen = (
        <WorkstreamsStep
          live={firstRun}
          t3={flow.hasT3 ? 'here' : machines.machines?.some((m) => m.paired) ? 'elsewhere' : 'none'}
          planName={planName}
          touch={touch}
          saver={saver}
          onPickPlan={() => void leaveSaved(WORK_STEP, TIDYING_STEP)}
          onContinue={() => void leaveSaved(WORK_STEP)}
          onBack={() => void leaveSaved(WORK_STEP, TOOLS_STEP)}
        />
      );
      break;
    default:
      screen = (
        <QuietHoursMobileStep
          live={firstRun}
          pushStatus={pushStatus}
          alerts={alerts}
          prefs={flow.prefs}
          timeZone={timeZone}
          onPrefsChange={updatePrefs}
          touch={touch}
          finishing={flow.finishing}
          finishError={flow.finishError}
          onFinish={() => void (flowRef.current.step === ONBOARDING_STEP_COUNT && finish())}
          onBack={() => back(ONBOARDING_STEP_COUNT)}
        />
      );
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={dialogRef}
        className={['onb onb-overlay', touch ? 'onb-touch' : ''].filter(Boolean).join(' ')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`onb-title-${flow.step}`}
        tabIndex={-1}
        data-onboarding={mode}
        style={SCENIC_SKY_STYLE}
      >
        {(fromSettings || !firstRun) && <ScreenInHistory onBack={skip} />}
        {/* One for each screen before the open one. By their number, since the screen for the plan can come in between. */}
        {screens.slice(0, before).map((_, i) => (
          <ScreenInHistory
            key={i}
            onBack={() => {
              const { step } = flowRef.current;
              // While setup is being saved, or when the screen before this one is still on its way, it stays.
              if (finishing.current || screensOf(flowRef.current).indexOf(step) !== i + 1) return false;
              if (step !== WORK_STEP) return back(step);
              // What is typed there is saved first. The screen goes once that is done, and its place in the history with it.
              void leaveSaved(WORK_STEP, TOOLS_STEP);
              return false;
            }}
          />
        ))}
        {flow.step === 1 && demo.state.view !== 'list' && (
          // The sample card stays open while it listens.
          <ScreenInHistory onBack={() => (demo.state.voicePhase === 'listening' ? false : demo.dispatch({ type: 'back' }))} />
        )}
        <div className="onb-window">
          <header className="onb-chrome">
            <div className="onb-brand">
              <DuskLogo size={18} />
              <span>{BRAND.name}</span>
              <span className="onb-crumb" aria-hidden="true">
                /
              </span>
              <span className="onb-crumb" data-onb-crumb>
                {crumb}
              </span>
            </div>
            <nav className="onb-steps" aria-label="Setup steps">
              <div className="onb-dashes">
                {screens.map((n, i) => {
                  const s = ONBOARDING_STEPS[n - 1];
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className="onb-dash"
                      data-onb-dash={n}
                      data-state={n === flow.step ? 'active' : n < flow.step ? 'done' : undefined}
                      aria-label={`Step ${i + 1}: ${s.crumb}`}
                      aria-current={n === flow.step ? 'step' : undefined}
                      disabled={!canOpen(flow, n) || flow.finishing}
                      // Going on from a screen does what its main button does.
                      onClick={() => (flow.step === 2 && n > 2 ? leaveConnect(n) : n > flow.step || flow.step === WORK_STEP ? void leaveSaved(flow.step, n) : go(n))}
                    >
                      <span />
                    </button>
                  );
                })}
              </div>
              <span className="onb-count" data-onb-count>
                {before + 1} of {screens.length}
              </span>
            </nav>
            <div className="onb-chrome-actions">
              {!firstRun && <span className="onb-preview-tag">Preview</span>}
              {onToggleTheme && (
                <button
                  type="button"
                  className="onb-icon-btn"
                  data-onb-theme
                  aria-label={dark ? 'Use the light theme' : 'Use the dark theme'}
                  onClick={onToggleTheme}
                >
                  {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
                </button>
              )}
              {firstRun ? (
                <button
                  type="button"
                  className="onb-link"
                  data-onb-skip
                  style={flow.step === ONBOARDING_STEP_COUNT ? { visibility: 'hidden' } : undefined}
                  onClick={skip}
                >
                  Skip
                </button>
              ) : (
                <button type="button" className="onb-icon-btn" data-onb-close aria-label="Close the preview" onClick={skip}>
                  <X aria-hidden="true" />
                </button>
              )}
            </div>
          </header>
          {deviceNote && (
            <p className="onb-status onb-unpaired" data-tone="warn" role="status" data-onb-unpaired>
              <CircleAlert aria-hidden="true" />
              <span>{deviceNote}</span>
            </p>
          )}
          <div className="onb-stage-wrap">
            <AnimatePresence mode="wait" custom={flow.direction} initial={false}>
              <motion.div
                key={flow.step}
                className="onb-stage"
                data-onb-step={flow.step}
                custom={flow.direction}
                variants={STAGE_VARIANTS}
                initial="enter"
                animate="center"
                exit="exit"
                transition={spring.slow}
              >
                {screen}
              </motion.div>
            </AnimatePresence>
          </div>
          <p className="sr-only" aria-live="polite">
            Step {before + 1} of {screens.length}: {crumb}
          </p>
        </div>
      </div>
    </MotionConfig>
  );
}
