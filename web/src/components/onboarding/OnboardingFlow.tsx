import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { CircleAlert, Moon, Sun, X } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useTouchPrimary } from '@/hooks/use-touch-primary';
import { useAgainWhenBack } from '@/lib/away';
import { spring } from '@/lib/springs';
import type { Saver } from '../whatsapp/WhatsAppSetupRow';
import { ConnectorsStep } from './ConnectorsStep';
import { ConnectT3Step, type ConnectSignInHandler, type DirectPairRequest } from './ConnectT3Step';
import type { MapSelection } from './environments';
import {
  canOpen,
  clampStep,
  enterOnPlan,
  errorMessage,
  flowKeyIntent,
  flowReducer,
  initialFlowState,
  newerChoices,
  preferencesPatch,
  rebasePatch,
  startStep,
  takeNewer,
  tidyingAnswer,
  TIDYING_STEP,
  TOOLS_STEP,
  withTimeZone,
  type SeenPlan,
} from './flow-state';
import { waitsForThreads } from './import-plan';
import { ImportPreviewStep } from './ImportPreviewStep';
import { onboardingApi, OnboardingConflictError, type SaveHooks } from './onboarding-api';
import {
  browserTimeZone,
  combinePatches,
  defaultOnboardingPreferences,
  mergePreferences,
  ONBOARDING_STEP_COUNT,
  ONBOARDING_STEPS,
  type LocalConnectState,
  type LocalMachine,
  type MaintenanceModelConfig,
  type OnboardingEnvironment,
  type OnboardingFinish,
  type OnboardingMode,
  type OnboardingPreferencesPatch,
  type OnboardingStateDto,
  type OnboardingStatePatch,
} from './onboarding-types';
import { QuietHoursMobileStep } from './QuietHoursMobileStep';
import { completedCount } from './sample-inbox';
import { SampleInboxStep } from './SampleInboxStep';
import { SCENIC_SKY_STYLE } from './scenic';
import { tidyingFootInView } from './tidying-foot';
import { TidyingStep } from './TidyingStep';
import { describeTarget, useSampleInbox } from './useSampleInbox';
import './onboarding.css';

export type { OnboardingFinish } from './onboarding-types';

/** Draft choices save this long after the last change, so a burst of clicks is one request. */
export const SAVE_DELAY_MS = 450;
/** How many frames the tidying step watches for its foot to settle on screen before waiting for a scroll or resize. */
const FOOT_WATCH_FRAMES = 90;
/** How soon setup reads T3 again while a paired machine is still sending its threads. */
export const CONNECTING_RESCAN_MS = 1_000;
/**
 * How long the import screen keeps reading T3 again for a machine still sending its threads, from
 * when it first showed the wait. A read can itself wait a few seconds on the server, so this is a
 * time, not a count of reads.
 */
export const CONNECTING_RESCAN_FOR_MS = 60_000;
/** What the import screen says when that time is up and no thread came at all. */
export const CONNECTING_GAVE_UP = 'T3 is paired, and its threads have not arrived yet. Scan again in a moment.';

/** What the last screen says when another window saved setup while this one finished it. */
const CHANGED_ELSEWHERE = 'Setup was changed in another window. Check your choices here, then finish again.';

/** What every screen after the connect screen says while this device is not paired. */
export const UNPAIRED_NOTE =
  'This device is not paired, so replies cannot reach its T3. You can pair it later in Settings, Connections.';

/** Whether T3 has run on this device, so pairing can work. An older server only says whether it found T3. */
function t3Ready(environment: OnboardingStateDto['environment']): boolean {
  return (environment.t3 ?? (environment.localT3Detected ? 'ready' : 'not_installed')) === 'ready';
}

/** A card that is picked already has nothing left to do on Enter, so there the key is the step's own. */
function onPickedCard(target: EventTarget | null): boolean {
  return Boolean((target as Partial<Element> | null)?.closest?.('[data-plan][aria-checked="true"]'));
}

export interface OnboardingFlowProps {
  mode: OnboardingMode;
  /** The saved onboarding state, or null when it could not be read (a replay still works). */
  state: OnboardingStateDto | null;
  dark: boolean;
  onToggleTheme: () => void;
  onDone: (result: OnboardingFinish) => void;
  /** Other machines for the map, from the environments work. */
  environments?: readonly OnboardingEnvironment[];
  /** The map's choices, kept outside the connect screen so they last across screens. */
  environmentSelection?: MapSelection;
  onEnvironmentsChange?: (selection: MapSelection) => void;
  onSignInT3Connect?: ConnectSignInHandler;
  onDirectPair?: (request: DirectPairRequest) => Promise<string | void> | string | void;
  /** False when this server has no T3 Connect client ID. */
  connectAvailable?: boolean;
  /** This device in Connections, null when it is not paired yet, undefined while loading. */
  thisDevice?: LocalMachine | null;
  /** The server's word that the T3 on this computer is another profile than this inbox's. */
  profileMessage?: string | null;
  /**
   * Pairs this device with its T3. A first run calls it when the operator continues from the connect
   * screen and T3 was found here; a failure keeps the screen open once, with the reason.
   */
  onConnectLocal?: () => Promise<string | void>;
  /** Where a phone can open this Dusk, or null when none is known. */
  phoneAddress?: string | null;
}

const STAGE_VARIANTS = {
  enter: (direction: number) => ({ opacity: 0, x: direction * 28 }),
  center: { opacity: 1, x: 0 },
  exit: (direction: number) => ({ opacity: 0, x: direction * -28 }),
};

/**
 * Dusk's six-screen setup over a twilight backdrop. In a first run every choice saves as a draft
 * and "Open Dusk" commits them; Skip or Escape ends setup without changing anything. A preview
 * replays the same screens and saves nothing.
 */
export function OnboardingFlow({
  mode,
  state,
  dark,
  onToggleTheme,
  onDone,
  environments,
  environmentSelection,
  onEnvironmentsChange,
  onSignInT3Connect,
  onDirectPair,
  connectAvailable,
  thisDevice,
  profileMessage,
  onConnectLocal,
  phoneAddress = null,
}: OnboardingFlowProps) {
  const firstRun = mode === 'first-run';
  const touch = useTouchPrimary();
  const timeZone = useMemo(() => browserTimeZone(), []);
  const [flow, dispatch] = useReducer(flowReducer, null, () =>
    initialFlowState(state?.preferences ?? defaultOnboardingPreferences(), startStep(state, firstRun), firstRun && state?.status === 'in_progress')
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
  // When the import screen began waiting for a paired machine still sending its threads.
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
    if (flowRef.current.step !== step) queueRef.current({ currentStep: flowRef.current.step });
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
      queue({ currentStep: target });
    },
    [queue]
  );
  // A screen moves on or back from itself only. While it animates out it still takes clicks, and the
  // second click of a double-click there must not skip the screen that is on its way in.
  const next = useCallback((from: number) => void (flowRef.current.step === from && go(from + 1)), [go]);
  const back = useCallback((from: number) => void (flowRef.current.step === from && go(from - 1)), [go]);
  // Leaving the tidying step by its button or Enter is the person's answer: the plan the button names,
  // or going on without one where there is none to pick. `tidyingAnswer` decides which, from the plans
  // on screen, for the button and for this. The consent names that plan and the T3 profile it was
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
  const leaveTidying = useCallback(() => {
    const answer = flowRef.current.step === TIDYING_STEP ? tidyingAnswer(flowRef.current) : null;
    if (!answer) return;
    const foot = tidyingFootInView();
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
    else if (answer.kind === 'later') updatePrefs({ maintenanceModel: null, maintenanceConsent: null });
    dispatch({ type: 'tidying-settled', later: answer.kind === 'later' });
    go(TIDYING_STEP + 1);
  }, [go, updatePrefs]);

  const loadScanRef = useRef<(refresh?: boolean, quiet?: boolean) => Promise<void>>(async () => undefined);
  const loadScan = useCallback(
    async (refresh = false, quiet = false, freshPlans = false) => {
      const id = ++scanSeq.current;
      if (!quiet) dispatch({ type: 'scan-start' });
      try {
        // Raw clusters: renames and merges apply here, so they show at once and can be undone.
        const result = await onboardingApi.scanPreview({ workspaceOverrides: [], refresh, ...(freshPlans ? { freshPlans } : {}) });
        if (!mounted.current || id !== scanSeq.current) return;
        dispatch({ type: 'scan-done', result });
      } catch (err) {
        if (!mounted.current || id !== scanSeq.current) return;
        dispatch({ type: 'scan-failed', error: errorMessage(err, 'The scan did not finish. Try again.'), quiet });
      }
    },
    []
  );
  loadScanRef.current = loadScan;
  /** "Scan again" and "Check again": the person wants to see what is in T3 now, plans included. */
  const readAgain = useCallback(() => void loadScan(true, false, true), [loadScan]);
  useAgainWhenBack(flow.scan.status === 'error', readAgain);
  // A paired machine is still sending its threads, or is offline and may be back. Only while the import
  // or the tidying screen is open and waiting, setup reads again quietly, each read a second after the
  // last answer, for one minute of waiting. The server reads T3 again for each while a machine is
  // sending or no thread is here yet, and otherwise may answer from its last read. Then the import
  // screen says so and offers the scan, and what was read so far stands. The plans come from this
  // computer's T3, so the tidying screen does not wait for another machine.
  // Leaving the two screens cancels the next read, and coming back to a scan still waiting starts a
  // new minute.
  const waitingScan = (flow.step === 3 || flow.step === TIDYING_STEP) && waitsForThreads(flow.scan, flow.step === TIDYING_STEP);
  useEffect(() => {
    if (!waitingScan) {
      waitingSince.current = 0;
      return;
    }
    const now = Date.now();
    if (!waitingSince.current) waitingSince.current = now;
    if (now - waitingSince.current >= CONNECTING_RESCAN_FOR_MS) {
      dispatch(flow.scan.result?.connecting ? { type: 'scan-failed', error: CONNECTING_GAVE_UP, threadsOnly: true } : { type: 'scan-waited' });
      return;
    }
    const timer = setTimeout(() => void loadScanRef.current(false, true), CONNECTING_RESCAN_MS);
    return () => clearTimeout(timer);
  }, [waitingScan, flow.scan]);

  // Leaving the connect screen in a first run pairs this device first, when T3 is ready here and
  // Connections does not list it yet. When T3 is not ready or pairing failed, the button says it goes
  // on without pairing, and does. Try again reads T3's state again, then pairs.
  const [localConnect, setLocalConnectState] = useState<LocalConnectState>({ status: 'idle' });
  // T3's state as Try again last read it, ahead of the one setup opened with.
  const [checkedEnvironment, setCheckedEnvironment] = useState<OnboardingStateDto['environment'] | null>(null);
  // This device paired from here. Connections may not list it yet if its read failed just after.
  const [pairedHere, setPairedHere] = useState(false);
  const environment = checkedEnvironment ?? state?.environment ?? { localT3Detected: false, hostLabel: 'This device' };
  const localConnectRef = useRef<LocalConnectState>(localConnect);
  const setLocalConnect = useCallback((next: LocalConnectState) => {
    localConnectRef.current = next;
    setLocalConnectState(next);
  }, []);
  const connectInputs = useRef({ onConnectLocal, thisDevice, ready: false });
  connectInputs.current = { onConnectLocal, thisDevice, ready: t3Ready(environment) };
  const leaveConnect = useCallback(async (retry = false) => {
    const current = localConnectRef.current;
    if (flowRef.current.step !== 2 || current.status === 'connecting') return;
    const { onConnectLocal: connect, thisDevice: device, ready } = connectInputs.current;
    if (!firstRun || !connect || device || (!retry && (!ready || current.status === 'failed'))) {
      // Going on without this device. A later visit to this screen tries to pair it again.
      if (current.status === 'failed') setLocalConnect({ status: 'idle' });
      go(3);
      return;
    }
    setLocalConnect({ status: 'connecting' });
    if (retry) {
      // T3 may have been installed, opened or started since setup read its state.
      try {
        const fresh = (await onboardingApi.getState()).environment;
        if (mounted.current) setCheckedEnvironment(fresh);
        if (!t3Ready(fresh)) {
          setLocalConnect({ status: 'idle' });
          return;
        }
      } catch {
        // The pairing below says what is wrong.
      }
    }
    try {
      await connect();
      setPairedHere(true);
      setLocalConnect({ status: 'idle' });
      // Read T3 again now that it is paired: a scan read before showed the sample threads.
      void loadScan(true);
      // The operator may have gone back while it connected: the flow moves on only from this screen.
      if (flowRef.current.step === 2) go(3);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : 'This device did not connect.';
      setLocalConnect({ status: 'failed', message });
    }
  }, [firstRun, go, loadScan, setLocalConnect]);

  // Start reading T3 on the connect screen, so the import screen is ready when it opens. A first
  // run with nothing paired waits: a scan read now would show the sample threads, and a pairing on
  // this screen reads T3 again in any case.
  const unpaired = firstRun && !thisDevice;
  useEffect(() => {
    if (flow.step < 2 || flow.scan.status !== 'idle') return;
    if (flow.step === 2 && unpaired) return;
    void loadScan();
  }, [flow.step, flow.scan.status, loadScan, unpaired]);

  // A read that failed on an earlier screen is tried again as the tidying screen opens.
  useEffect(() => {
    if (flow.step === TIDYING_STEP && flowRef.current.scan.stale) void loadScan();
  }, [flow.step, loadScan]);

  // A machine paired on the connect screen changes what the import screen should show.
  const directPair = useMemo(
    () =>
      onDirectPair &&
      (async (request: DirectPairRequest) => {
        const result = await onDirectPair(request);
        void loadScan(true);
        return result;
      }),
    [loadScan, onDirectPair]
  );
  const signInConnect = useMemo<ConnectSignInHandler | undefined>(
    () =>
      onSignInT3Connect &&
      (async (session) => {
        const result = await onSignInT3Connect(session);
        void loadScan(true);
        return result;
      }),
    [loadScan, onSignInT3Connect]
  );

  // Chats picked on the tools screen count when the person goes on, also without a press on the list's
  // own button. When they could not be saved, the screen stays and says why.
  const toolsSaver = useRef<Saver | null>(null);
  const leaveTools = useCallback(async () => {
    if (toolsSaver.current && !(await toolsSaver.current())) return;
    next(TOOLS_STEP);
  }, [next]);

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
    done.current = true;
    cancelSave();
    onDoneRef.current({ outcome: firstRun ? 'skipped' : 'closed', state });
  }, [cancelSave, firstRun, state]);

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
        if (step === 2) void leaveConnect();
        else if (step === TIDYING_STEP) leaveTidying();
        else if (step === TOOLS_STEP) void leaveTools();
        else if (step < ONBOARDING_STEP_COUNT) go(step + 1);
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
      if (event.repeat) return refuse();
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
  }, [go, skip, finish, leaveConnect, leaveTidying, leaveTools]);

  const crumb = ONBOARDING_STEPS[flow.step - 1].crumb;
  // After the connect screen, a first run that went on without this device says so on every screen.
  const unpairedNote = firstRun && thisDevice === null && !pairedHere && flow.step >= 3;

  let screen: ReactNode;
  switch (flow.step) {
    case 1:
      screen = <SampleInboxStep demo={demo} touch={touch} onContinue={() => next(1)} />;
      break;
    case 2:
      screen = (
        <ConnectT3Step
          mode={mode}
          environment={environment}
          environments={environments}
          onSignInT3Connect={signInConnect}
          onDirectPair={directPair}
          selection={environmentSelection}
          onEnvironmentsChange={onEnvironmentsChange}
          connectAvailable={connectAvailable}
          thisDevice={thisDevice}
          profileMessage={profileMessage}
          localConnect={localConnect}
          touch={touch}
          onContinue={() => void leaveConnect()}
          onRetryConnect={() => void leaveConnect(true)}
          onBack={() => back(2)}
        />
      );
      break;
    case 3:
      screen = (
        <ImportPreviewStep
          scan={flow.scan}
          prefs={flow.prefs}
          onPrefsChange={updatePrefs}
          onRescan={readAgain}
          touch={touch}
          onContinue={() => next(3)}
          onBack={() => back(3)}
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
          onContinue={leaveTidying}
          onBack={() => back(TIDYING_STEP)}
        />
      );
      break;
    case TOOLS_STEP:
      screen = (
        <ConnectorsStep
          mode={mode}
          touch={touch}
          onContinue={() => void leaveTools()}
          onBack={() => back(TOOLS_STEP)}
          saver={toolsSaver}
        />
      );
      break;
    default:
      screen = (
        <QuietHoursMobileStep
          prefs={flow.prefs}
          timeZone={timeZone}
          onPrefsChange={updatePrefs}
          touch={touch}
          finishing={flow.finishing}
          finishError={flow.finishError}
          phoneAddress={phoneAddress}
          onFinish={() => void (flowRef.current.step === ONBOARDING_STEP_COUNT && finish())}
          onBack={() => back(6)}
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
                {ONBOARDING_STEPS.map((s, i) => {
                  const n = i + 1;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className="onb-dash"
                      data-onb-dash={n}
                      data-state={n === flow.step ? 'active' : n < flow.step ? 'done' : undefined}
                      aria-label={`Step ${n}: ${s.crumb}`}
                      aria-current={n === flow.step ? 'step' : undefined}
                      disabled={!canOpen(flow, n) || flow.finishing}
                      // Leaving the connect screen for the import screen pairs this device first, as Scan T3 does.
                      onClick={() => (flow.step === 2 && n === 3 ? void leaveConnect() : flow.step === TOOLS_STEP && n === TOOLS_STEP + 1 ? void leaveTools() : go(n))}
                    >
                      <span />
                    </button>
                  );
                })}
              </div>
              <span className="onb-count" data-onb-count>
                {flow.step} of {ONBOARDING_STEP_COUNT}
              </span>
            </nav>
            <div className="onb-chrome-actions">
              {!firstRun && <span className="onb-preview-tag">Preview</span>}
              <button
                type="button"
                className="onb-icon-btn"
                data-onb-theme
                aria-label={dark ? 'Use the light theme' : 'Use the dark theme'}
                onClick={onToggleTheme}
              >
                {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
              </button>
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
          {unpairedNote && (
            <p className="onb-status onb-unpaired" data-tone="warn" role="status" data-onb-unpaired>
              <CircleAlert aria-hidden="true" />
              <span>{UNPAIRED_NOTE}</span>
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
            Step {flow.step} of {ONBOARDING_STEP_COUNT}: {crumb}
          </p>
        </div>
      </div>
    </MotionConfig>
  );
}
