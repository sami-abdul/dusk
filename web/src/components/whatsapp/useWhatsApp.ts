import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND } from '@dusk/shared/brand';
import type { WhatsAppChat, WhatsAppSelection, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { ApiError } from '@/lib/api';
import { tellElsewhere } from '@/lib/away';
import { registerUnsentWorkGuard } from '@/lib/chunk-recovery';
import { restartServer, type RestartStep } from '@/lib/restart-api';
import { whatsappApi, type WhatsAppApi } from '@/lib/whatsapp-api';
import { keepOrder, NO_PICKS, samePicks } from './chat-picks';
import { STEP_IDS, type StepId } from './whatsapp-words';

/** How often an open panel looks again while it has no chats to show. */
export const LOOK_EVERY_MS = 3_000;
/** Refused for this long after the person said that the permission is on, the panel offers a restart. */
export const RESTART_OFFER_MS = 15_000;
/** Only the step is kept for a page that is loaded again. A chat's ID is a phone number, so picks never are. */
const STEP_KEY = 'command-inbox-whatsapp-step';

/** The step a person was on when the page was loaded again, or null. */
export function storedStep(): StepId | null {
  try {
    const id = globalThis.localStorage?.getItem(STEP_KEY);
    return STEP_IDS.find((known) => known === id) ?? null;
  } catch {
    return null;
  }
}

export function keepStep(step: StepId | null): void {
  try {
    if (step) globalThis.localStorage?.setItem(STEP_KEY, step);
    else globalThis.localStorage?.removeItem(STEP_KEY);
  } catch {
    // A browser that stores nothing starts at the first step after a reload.
  }
}

/** Picks not saved yet, for a panel that is left and drawn again, as with Back in setup. Never stored, as above. */
export const leftPicks: { current: WhatsAppSelection | null } = { current: null };
registerUnsentWorkGuard(() => leftPicks.current !== null);

type Press = 'connect' | 'check' | 'save' | 'disconnect';

export interface WhatsAppView {
  status: WhatsAppStatusResponse;
  /** Null while the list was not read, as in a row that was never opened. */
  chats: WhatsAppChat[] | null;
}

export interface WhatsAppControl {
  /** Null until the first answer. */
  status: WhatsAppStatusResponse | null;
  chats: WhatsAppChat[] | null;
  /** What the list shows as chosen: picks not saved yet, else the saved ones. */
  picks: WhatsAppSelection;
  unsaved: boolean;
  pick: (picks: WhatsAppSelection) => void;
  busy: Press | null;
  problem: string | null;
  step: StepId;
  goTo: (step: StepId) => void;
  /** The person asked for a look and macOS still refused. */
  stillNo: boolean;
  /** Dusk was refused for a while after the person said that the permission is on. */
  restartOffered: boolean;
  restarting: RestartStep | null;
  restart: () => void;
  connect: () => Promise<unknown>;
  /** A look the person asked for. */
  check: () => Promise<void>;
  save: () => Promise<WhatsAppStatusResponse | null>;
  disconnect: () => Promise<WhatsAppStatusResponse | null>;
}

const isHidden = () => globalThis.document?.hidden === true;

/**
 * WhatsApp on the Mac, as the page follows it. While `open` and with no chats to show, it looks again
 * every few seconds and whenever the person comes back to the window, so nobody has to press for it.
 */
export function useWhatsApp({
  api = whatsappApi, open = true, initial = null,
}: {
  api?: WhatsAppApi;
  open?: boolean;
  /** A state already known, such as in a render test. The server is then not asked first. */
  initial?: WhatsAppView | null;
} = {}): WhatsAppControl {
  const [view, setView] = useState<WhatsAppView | null>(initial);
  const [draft, setDraft] = useState<WhatsAppSelection | null>(() => leftPicks.current);
  const [busy, setBusy] = useState<Press | null>(null);
  const [problem, setProblem] = useState<{ text: string; ofPress: boolean } | null>(null);
  const [step, setStep] = useState<StepId>(() => storedStep() ?? STEP_IDS[0]);
  const [stillNo, setStillNo] = useState(false);
  const [restartOffered, setRestartOffered] = useState(false);
  const [restarting, setRestarting] = useState<RestartStep | null>(null);
  /** Moves on with every finished look, which sets the clock for the next one. */
  const [looks, setLooks] = useState(0);

  /** Moves on with every press. An answer to something older than the last press is out of date. */
  const turn = useRef(0);
  /** A press is under way, so a look now could still see what was before it. */
  const pressing = useRef(false);
  const looking = useRef<{ run: Promise<void>; statusOnly: boolean } | null>(null);
  const misses = useRef(0);
  const saidOnAt = useRef(step === 'back' ? Date.now() : null);
  /** The person did something in System Settings since the last look, so the next one opens the file for sure. */
  const mayHaveChanged = useRef(false);

  const take = useCallback(({ status, chats }: WhatsAppView, asked: boolean) => {
    const { state, connected } = status;
    if (state === 'needs_full_disk_access') {
      if (asked) setStillNo(true);
      if (saidOnAt.current !== null && Date.now() - saidOnAt.current >= RESTART_OFFER_MS) setRestartOffered(true);
    } else if (state === 'ready' || !connected) {
      // The steps are done, or were given up.
      keepStep(null);
      setStep(STEP_IDS[0]);
      setStillNo(false);
      setRestartOffered(false);
      setRestarting(null);
      saidOnAt.current = null;
    }
    // Disconnected, also from another page: a pick made before that counts for nothing.
    if (!connected) setDraft(null);
    setView((was) => {
      // Busy passes within moments. A list on the page stays, with the search and the place in it.
      if (state === 'busy' && was?.chats?.length) return { status: { ...status, state: 'ready' }, chats: was.chats };
      return { status, chats: state === 'ready' && chats ? keepOrder(was?.chats ?? [], chats) : null };
    });
  }, []);

  /** `asked`: the person pressed for this look, or came back from System Settings. */
  const look = useCallback((asked = false, statusOnly = false): Promise<void> => {
    if (!asked && pressing.current) return Promise.resolve();
    if (!asked && looking.current && (statusOnly || !looking.current.statusOnly)) return looking.current.run;
    const mine = asked ? ++turn.current : turn.current;
    if (asked) {
      pressing.current = false;
      // This look is the sure one. One more on the next return could bring macOS's question back.
      mayHaveChanged.current = false;
      setBusy('check');
    }
    const answer: Promise<WhatsAppView> = statusOnly ? api.status().then((status) => ({ status, chats: null })) : api.chats(asked);
    const run: Promise<void> = answer.then(
      (next) => {
        if (mine !== turn.current) return;
        misses.current = 0;
        setProblem((was) => (was?.ofPress && !asked ? was : null));
        take(next, asked);
      },
      (err) => {
        if (mine !== turn.current) return;
        misses.current += 1;
        // One lost answer is nothing to report: the next look comes in a moment.
        if (!asked && misses.current < 2) return;
        setProblem((was) => (was?.ofPress && !asked ? was : {
          text: err instanceof ApiError
            ? `${BRAND.name} could not look at WhatsApp just now. It tries again by itself.`
            : `${BRAND.name} does not answer right now. This page tries again by itself.`,
          ofPress: false,
        }));
      }
    ).finally(() => {
      if (looking.current?.run === run) looking.current = null;
      if (mine !== turn.current) return;
      if (asked) setBusy(null);
      setLooks((n) => n + 1);
    });
    looking.current = { run, statusOnly };
    return run;
  }, [api, take]);

  /** `sent`: the picks that a save sends. */
  const press = useCallback(async (kind: Press, call: () => Promise<WhatsAppStatusResponse>, sent: WhatsAppSelection | null = null) => {
    const mine = ++turn.current;
    pressing.current = true;
    // Its answer no longer counts, so the next look must not wait for it.
    looking.current = null;
    setBusy(kind);
    setProblem(null);
    try {
      const status = await call();
      const listed = status.state === 'ready' && kind === 'connect' ? await api.chats() : null;
      if (mine !== turn.current) return null;
      // Saving leaves the list as it is.
      if (kind === 'save' && status.state === 'ready') setView((was) => ({ status, chats: was?.chats ?? null }));
      else take(listed ?? { status, chats: null }, false);
      // A pick made while the save was under way is not saved yet.
      if (kind === 'save') setDraft((was) => (was === sent ? null : was));
      return status;
    } catch (err) {
      if (mine === turn.current) {
        setProblem({
          text: err instanceof ApiError && err.isServerJsonError ? err.message : `${BRAND.name} did not answer. Check that it is running, then try again.`,
          ofPress: true,
        });
      }
      return null;
    } finally {
      if (mine === turn.current) {
        pressing.current = false;
        setBusy(null);
        setLooks((n) => n + 1);
      }
    }
  }, [api, take]);

  const goTo = useCallback((next: StepId) => {
    setStep(next);
    keepStep(next);
    setStillNo(false);
    // The steps after "open" are done in System Settings.
    if (next !== 'copy' && next !== 'open') mayHaveChanged.current = true;
    if (next === 'back') {
      saidOnAt.current ??= Date.now();
    } else {
      saidOnAt.current = null;
      setRestartOffered(false);
    }
    // What they change now can need another restart, so the last one no longer stands in its way. Also
    // on the way to the last step: the restart can have ended while an earlier step was open.
    setRestarting((was) => (was?.phase === 'restarting' || was?.phase === 'away' ? was : null));
  }, []);

  const restartRun = useRef<AbortController | null>(null);
  useEffect(() => () => restartRun.current?.abort(), []);
  const restart = useCallback(() => {
    restartRun.current?.abort();
    const mine = new AbortController();
    restartRun.current = mine;
    turn.current += 1;
    pressing.current = false;
    looking.current = null;
    setBusy(null);
    setProblem(null);
    setStillNo(false);
    void restartServer((next) => {
      if (mine.signal.aborted) return;
      setRestarting(next);
      if (next.phase === 'back') void look(true);
    }, mine.signal);
  }, [look]);

  const known = useRef(initial !== null);
  useEffect(() => {
    if (known.current) return;
    // A closed row needs only the state. Opening it asks for the chats.
    void look(false, !open);
  }, [open, look]);

  const state = view?.status.state;
  const settled = state === 'not_mac' || state === 'not_connected' || (state === 'ready' && (view?.chats?.length ?? 0) > 0);
  const away = restarting?.phase === 'restarting' || restarting?.phase === 'away';
  // The panel says how the restart goes, so the line on top of the page does not.
  useEffect(() => {
    if (!away) return;
    tellElsewhere(true);
    return () => tellElsewhere(false);
  }, [away]);
  const lost = problem !== null && !problem.ofPress;
  const waits = busy !== null || away || (view !== null && (!open || (settled && !lost)));
  useEffect(() => {
    if (waits) return;
    const timer = setTimeout(() => {
      if (!isHidden()) void look(false, !open);
    }, LOOK_EVERY_MS);
    return () => clearTimeout(timer);
  }, [waits, looks, look, open]);

  // A closed row listens only until it has its first answer.
  const deaf = (!open && view !== null) || busy !== null || away || state === 'not_mac';
  useEffect(() => {
    if (deaf || typeof window === 'undefined') return;
    const back = () => {
      if (isHidden()) return;
      void look(mayHaveChanged.current, !open);
    };
    window.addEventListener('focus', back);
    globalThis.document?.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      globalThis.document?.removeEventListener('visibilitychange', back);
    };
  }, [deaf, look, open]);

  const saved = view?.status.selection ?? NO_PICKS;
  const picks = draft ?? saved;
  const unsaved = draft !== null && !samePicks(draft, saved);
  // What is saved is not known before the first answer.
  useEffect(() => {
    leftPicks.current = unsaved || !view ? draft : null;
  }, [draft, unsaved, view]);
  return {
    status: view?.status ?? null,
    chats: view?.chats ?? null,
    picks,
    unsaved,
    pick: setDraft,
    busy,
    problem: problem?.text ?? null,
    step, goTo, stillNo, restartOffered, restarting, restart,
    connect: useCallback(() => press('connect', api.connect), [press, api]),
    check: useCallback(() => look(true), [look]),
    save: () => press('save', () => api.saveSelection(picks), picks),
    disconnect: useCallback(() => press('disconnect', api.disconnect), [press, api]),
  };
}
