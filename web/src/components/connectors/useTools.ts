import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BRAND, OAUTH_COMPLETE_CHANNEL, toolState,
  type ConnectorProbeResponse, type ConnectorSetupResponse, type ConnectorSetupService, type ConnectRequest,
  type ConnectResponse, type OAuthStartResponse, type ToolState,
} from '@dusk/shared';
import { isSignedInT3 } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { ApiError } from '@/lib/api';
import { connectorsApi } from '@/lib/connectors-api';
import { subscribeLiveSnapshot } from '@/lib/live-events';
import type { DashboardSnapshot } from '@/lib/types';
import type { ConnectValues } from './ConnectPanel';

/** The calls the list of tools makes. Tests pass their own. */
export interface ToolsApi {
  getSetup: () => Promise<ConnectorSetupResponse>;
  /** `yes` when the person pressed the button, not when the page looks again by itself. */
  runMachineCheck: (yes: boolean) => Promise<ConnectorSetupResponse>;
  connect: (id: string, request: ConnectRequest) => Promise<ConnectResponse>;
  /** `note` says what is left at the company, when it did not say that it ended the session. */
  revoke: (id: string) => Promise<{ note?: string | null } | void>;
  /** Asks the tool whether it still takes this account. */
  probe: (id: string) => Promise<ConnectorProbeResponse>;
  startOAuth: (id: string) => Promise<OAuthStartResponse>;
  startNewFile: () => Promise<ConnectorSetupResponse>;
}

const DEFAULT_API: ToolsApi = {
  getSetup: connectorsApi.getSetup,
  runMachineCheck: connectorsApi.runMachineCheck,
  connect: connectorsApi.connect,
  revoke: connectorsApi.revoke,
  probe: connectorsApi.probe,
  startNewFile: connectorsApi.startNewFile,
  // The company's page sends the browser back to the address this page is open on.
  startOAuth: (id) =>
    connectorsApi.startOAuth(id, { redirectUri: `${window.location.origin}/api/connectors/${encodeURIComponent(id)}/oauth/callback` }),
};

/** The list waits this long for the first scan. After that it shows, and the scan fills it in. */
export const FIRST_SCAN_WAIT_MS = 1_200;
/** The pointer or the keyboard is in the list, so no row may move under it. */
const listInUse = () => typeof document !== 'undefined' && document.querySelector('.onb-svc-list:is(:hover, :focus-within)') !== null;
const hidden = () => typeof document !== 'undefined' && document.hidden;
const POLL_SOON_MS = 1_500;
const POLL_LATER_MS = 5_000;
const POLL_FAILED_MS = 10_000;
const SOON_FOR_MS = 30_000;
/** A sign-in page that was opened is waited for this long. The server forgets it by then too. */
const SIGN_IN_WAIT_MS = 10 * 60_000;
/** Dusk did not answer this many times in a row, so the page says so. */
const MISSES_SHOWN = 3;
/** The notice about the saved keys and sign-ins that cannot be opened works and fails like a row. */
export const NEW_FILE = 'new-file';

export type ToolPlace = { id: string; state: ToolState };

export interface ToolRowState {
  open: boolean;
  /** Disconnect was pressed once, and the row asks. */
  asking: boolean;
  busy: boolean;
  error: string | null;
  /** What a Disconnect left at the company, until something else is done here. */
  note: string | null;
  values: ConnectValues;
  /** The address of the sign-in page that was opened for this tool, while the row waits for it. */
  signInUrl: string | null;
  /** Moves on when this row was connected, disconnected or checked here, so it takes the keyboard back. */
  landed: number;
}

export interface Tools {
  /** The answer of the server, or null until the first one. */
  setup: ConnectorSetupResponse | null;
  /** The tools in the order of `places`. Null while the page waits for the first scan. */
  services: ConnectorSetupService[] | null;
  /** Where each tool stood when the order was set. */
  places: ToolPlace[];
  scanning: boolean;
  loadError: string | null;
  scanError: string | null;
  row: (id: string) => ToolRowState;
  start: () => Promise<void>;
  /** The person pressed the button that looks for tools. The first press is the yes to every later scan. */
  scan: () => Promise<void>;
  connect: (service: ConnectorSetupService, request: ConnectRequest) => Promise<void>;
  signIn: (service: ConnectorSetupService) => Promise<void>;
  /** A sign-in on the company's page is done and stored, so its row changes now. */
  signedIn: () => Promise<void>;
  disconnect: (service: ConnectorSetupService) => Promise<void>;
  /** Asks the tool again, after its account could not be checked or read. */
  check: (service: ConnectorSetupService) => Promise<void>;
  /** Puts a new file in the place of saved keys and sign-ins that cannot be opened. `row(NEW_FILE)` says how it goes. */
  startNewFile: () => Promise<void>;
  /** Opens or closes the panel of a row. One panel is open at a time. */
  toggle: (id: string) => void;
  ask: (id: string | null) => void;
  type: (id: string, values: ConnectValues) => void;
  /** In a replay of setup nothing is connected, so no row prepares a sign-in. */
  replay: boolean;
}

/** Why a call failed, as a sentence. */
export function words(err: unknown): string {
  const message = err instanceof Error ? err.message : '';
  if (/^HTTP \d+$/.test(message)) return `${BRAND.name} answered with an error, ${message}.`;
  return message || 'Something went wrong. Try again.';
}
const placesOf = (setup: ConnectorSetupResponse): ToolPlace[] => setup.services.map((s) => ({ id: s.id, state: toolState(s) }));

/**
 * What says that a row may be different now: how each account is, and when the server last read T3 or everything,
 * for what no account's state tells, such as a scan on another device.
 */
const accountsAt = ({ syncedAt, health }: DashboardSnapshot): string =>
  JSON.stringify([syncedAt, ...health.filter((row) => row.category === 'connector').map(({ id, state, summary }) => [id, state, summary])]);

export function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  if (!(id in record)) return record;
  const { [id]: _gone, ...rest } = record;
  return rest;
}

/**
 * The list of tools with its scan, for setup and for Settings. The page asks for the list. The
 * first scan waits for the person's yes. After it the page scans by itself when the last scan is
 * missing or old. The order is set when the first scan ends and when the person presses the button.
 * In between, and while the person is at the list, every row keeps its place. While a connected
 * tool is being read, or a sign-in page is open, the list is asked for again every moment, so a row
 * changes by itself. After that it is asked for again when the server has checked the accounts.
 *
 * With `preview`, as in a replay of setup, nothing is connected or disconnected: the row shows
 * that text instead.
 */
export function useTools({ api = DEFAULT_API, preview = null }: { api?: ToolsApi; preview?: string | null } = {}): Tools {
  const [setup, setSetup] = useState<ConnectorSetupResponse | null>(null);
  const [places, setPlaces] = useState<ToolPlace[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, true>>({});
  /** What the last press in a row ran into. With `stays`, only the next press in it takes the text away. */
  const [errors, setErrors] = useState<Record<string, { text: string; stays: boolean }>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, ConnectValues>>({});
  const [signIns, setSignIns] = useState<Record<string, { url: string; since: number }>>({});
  const [landed, setLanded] = useState<{ id: string; at: number } | null>(null);

  const alive = useRef(true);
  /** Moves on with every connect, disconnect and check here. An answer asked for before one is older than the row. */
  const changes = useRef(0);
  const working = useRef(new Set<string>());
  const scanRunning = useRef(false);
  /** The person pressed the button, and no scan came back since. The next one carries that yes. */
  const saidYes = useRef(false);
  const misses = useRef(0);
  /** Counts the questions for the list: the last one asked, and the last one whose answer was taken. */
  const asked = useRef(0);
  const answered = useRef(0);

  const take = useCallback((next: ConnectorSetupResponse) => {
    misses.current = 0;
    setLoadError(null);
    setSetup(next);
    // A tool that is connected now needs no panel, no typed key and no sign-in page any more.
    for (const { id, status, intake } of next.services.filter((s) => toolState(s) === 'connected')) {
      setSignIns((prev) => without(prev, id));
      setValues((prev) => without(prev, id));
      setOpen((prev) => (prev === id ? null : prev));
      // Nor what a press ran into before the account answered.
      if (status === 'connected' && intake?.state !== 'failed') setErrors((prev) => (prev[id]?.stays === false ? without(prev, id) : prev));
    }
  }, []);

  /**
   * Asks for the list again. An answer is dropped when a change was made here meanwhile, or when a later question was
   * answered first. False when what the answer had is not on the page: none came, or a change was made.
   */
  const refresh = useCallback(async () => {
    const at = changes.current;
    const mine = ++asked.current;
    try {
      const next = await api.getSetup();
      if (!alive.current || at !== changes.current) return false;
      if (mine < answered.current) return true;
      answered.current = mine;
      take(next);
      return true;
    } catch {
      misses.current += 1;
      if (alive.current && misses.current >= MISSES_SHOWN) setLoadError(`${BRAND.name} does not answer right now. This page tries again by itself.`);
      return false;
    }
  }, [api, take]);

  /** An answer that is not older than a change made here while it was asked for. */
  const latest = useCallback(
    async (ask: () => Promise<ConnectorSetupResponse>) => {
      let at = changes.current;
      let next = await ask();
      while (at !== changes.current) {
        at = changes.current;
        next = await api.getSetup();
      }
      return next;
    },
    [api]
  );

  const look = useCallback(
    async (pressed: boolean) => {
      if (scanRunning.current) return;
      scanRunning.current = true;
      saidYes.current ||= pressed;
      setScanning(true);
      setScanError(null);
      const from = answered.current;
      try {
        const next = await latest(() => api.runMachineCheck(saidYes.current));
        saidYes.current = false;
        if (!alive.current) return;
        // A question for the list asked meanwhile may still bring an older answer than this one, or have brought a newer one.
        const meanwhile = asked.current > from;
        answered.current = ++asked.current;
        take(next);
        if (meanwhile) void refresh();
        setPlaces((prev) => (pressed || !prev || !listInUse() ? placesOf(next) : prev));
      } catch (err) {
        if (alive.current) setScanError(`Could not look for tools. ${words(err)}`);
      } finally {
        scanRunning.current = false;
        if (alive.current) setScanning(false);
      }
    },
    [api, latest, refresh, take]
  );

  const start = useCallback(async () => {
    setLoadError(null);
    let first: ConnectorSetupResponse;
    try {
      first = await latest(api.getSetup);
    } catch (err) {
      if (alive.current) setLoadError(`Could not load your tools. ${words(err)}`);
      return;
    }
    if (!alive.current) return;
    take(first);
    const show = () => alive.current && setPlaces((prev) => prev ?? placesOf(first));
    if (!first.scanDue) return void show();
    const wait = setTimeout(show, FIRST_SCAN_WAIT_MS);
    await look(false);
    clearTimeout(wait);
    show();
  }, [api, latest, look, take]);

  useAgainWhenBack(scanError ? ['scan'] : loadError ? ['list'] : [], () => void (scanError ? look(false) : setup ? refresh() : start()));

  useEffect(() => {
    alive.current = true;
    void start();
    return () => {
      alive.current = false;
    };
  }, [start]);

  // A sign-in finished in its own window.
  useEffect(() => {
    if (typeof BroadcastChannel !== 'function') return;
    const channel = new BroadcastChannel(OAUTH_COMPLETE_CHANNEL);
    channel.onmessage = () => void refresh();
    return () => channel.close();
  }, [refresh]);

  // A sign-in ran out, or a tool was connected on another device. A hidden page asks once somebody looks at it.
  const loaded = setup !== null;
  useEffect(() => {
    if (!loaded) return;
    let known = '';
    let due = false;
    const ask = () => {
      if (!due || hidden()) return;
      due = false;
      // What it did not bring is asked for with the next state that comes.
      void refresh().then((heard) => { due ||= !heard; });
    };
    const stop = subscribeLiveSnapshot((snapshot) => {
      const now = accountsAt(snapshot);
      due ||= now !== known;
      known = now;
      ask();
    });
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', ask);
    return () => {
      stop();
      if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', ask);
    };
  }, [loaded, refresh]);

  const services = useMemo(() => {
    if (!setup || !places) return null;
    const byId = new Map(setup.services.map((s) => [s.id, s]));
    const held = places.flatMap(({ id }) => byId.get(id) ?? []);
    return [...held, ...setup.services.filter((s) => !places.some((p) => p.id === s.id))];
  }, [setup, places]);

  const shown = services ?? [];
  const soon = shown.some((s) => s.intake?.state === 'reading') || Object.keys(signIns).length > 0;
  // The list says that Dusk does not answer until an answer comes, so it goes on asking.
  // So it does while the saved sign-ins cannot be opened or are gone, since the person may be putting the file back.
  const failed = setup?.closed !== undefined || shown.some((s) => s.status === 'error' || s.gone || s.intake?.state === 'failed');
  const pace = !setup ? null : soon ? 'soon' : loadError || failed ? 'later' : null;
  useEffect(() => {
    if (!pace) return;
    const began = Date.now();
    let off = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void poll(), pace === 'later' ? POLL_FAILED_MS : Date.now() - began < SOON_FOR_MS ? POLL_SOON_MS : POLL_LATER_MS);
    };
    const poll = async () => {
      const late = Date.now() - SIGN_IN_WAIT_MS;
      setSignIns((prev) => Object.keys(prev).reduce((kept, id) => (prev[id].since < late ? without(kept, id) : kept), prev));
      if (!hidden()) await refresh();
      if (!off) wait();
    };
    wait();
    // Coming back from the sign-in page asks at once.
    const onVisible = () => {
      if (hidden()) return;
      clearTimeout(timer);
      void poll();
    };
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisible);
    return () => {
      off = true;
      clearTimeout(timer);
      if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisible);
    };
  }, [pace, refresh]);

  const fail = useCallback((id: string, text: string, stays = true) => setErrors((prev) => ({ ...prev, [id]: { text, stays } })), []);

  /** One piece of work at a time in a row. Its last error goes away when new work starts. */
  const work = useCallback(
    async (id: string, run: () => Promise<void>, stays = false) => {
      if (preview) return fail(id, preview);
      if (working.current.has(id)) return;
      working.current.add(id);
      setBusy((prev) => ({ ...prev, [id]: true }));
      setErrors((prev) => without(prev, id));
      setNotes((prev) => without(prev, id));
      try {
        await run();
      } catch (err) {
        if (alive.current) fail(id, words(err), stays);
        // What the row offers may have changed, such as a sign-in that is gone.
        await refresh();
      } finally {
        working.current.delete(id);
        if (alive.current) setBusy((prev) => without(prev, id));
      }
    },
    [fail, preview, refresh]
  );

  const change = useCallback((service: ConnectorSetupService) => {
    changes.current += 1;
    setSetup((prev) => (prev ? { ...prev, services: prev.services.map((s) => (s.id === service.id ? service : s)) } : prev));
    setOpen((prev) => (prev === service.id ? null : prev));
    setAsking((prev) => (prev === service.id ? null : prev));
    setSignIns((prev) => without(prev, service.id));
    setLanded({ id: service.id, at: changes.current });
  }, []);

  const connect = useCallback(
    (service: ConnectorSetupService, request: ConnectRequest) =>
      work(service.id, async () => {
        const { service: next } = await api.connect(service.id, request).catch((err: unknown) => {
          // A code works once. Only when the server did not even ask with it is it still good.
          if (alive.current && !(err instanceof ApiError && err.status === 400)) {
            setValues((prev) => (prev[service.id]?.code ? { ...prev, [service.id]: { ...prev[service.id], code: '' } } : prev));
          }
          throw err;
        });
        if (!alive.current) return;
        change(next);
        // The key leaves the page once it is stored.
        setValues((prev) => without(prev, service.id));
      }),
    [api, change, work]
  );

  const signIn = useCallback(
    async (service: ConnectorSetupService) => {
      // The company's page opens in the browser, and Dusk knows it there by a cookie that a frame cannot set.
      if (await isSignedInT3()) return fail(service.id, `Open ${BRAND.name} in your browser to sign in to ${service.name}. In T3's window it cannot finish.`);
      await work(service.id, async () => {
        const started = await api.startOAuth(service.id);
        if (!alive.current) return;
        window.open(started.authorizationUrl, '_blank', 'noopener,noreferrer');
        setSignIns((prev) => ({ ...prev, [service.id]: { url: started.authorizationUrl, since: Date.now() } }));
      });
    },
    [api, fail, work]
  );

  const signedIn = useCallback(async () => {
    changes.current += 1;
    await refresh();
  }, [refresh]);

  const disconnect = useCallback(
    (service: ConnectorSetupService) =>
      work(service.id, async () => {
        const answer = await api.revoke(service.id);
        if (!alive.current) return;
        const left = answer?.note;
        if (left) setNotes((prev) => ({ ...prev, [service.id]: left }));
        change({ ...service, status: 'disconnected', authMode: null, accountLabel: null, intake: null });
        // Not waited for: the row is done, and a busy row that is not connected says "Connecting…".
        void refresh();
        // One that failed leaves a tool that is connected and answers, so its text stays.
      }, true),
    [api, change, refresh, work]
  );

  const check = useCallback(
    (service: ConnectorSetupService) =>
      work(service.id, async () => {
        const { probe } = await api.probe(service.id);
        if (probe.status === 'error') {
          // The check of a sign-in says what is wrong. The check of a key only has the code of the answer.
          throw new Error(service.authMode === 'remote_oauth' ? probe.summary : `${service.name} did not answer the check. Try again in a few minutes.`);
        }
        changes.current += 1;
        await refresh();
        if (alive.current) setLanded({ id: service.id, at: changes.current });
      }),
    [api, refresh, work]
  );

  const startNewFile = useCallback(
    () =>
      work(NEW_FILE, async () => {
        const next = await api.startNewFile();
        if (!alive.current) return;
        changes.current += 1;
        take(next);
        // The notice went away with its button, so the first tool that needs the person takes the keyboard.
        setLanded({ id: (next.services.find((s) => s.gone) ?? next.services[0])?.id ?? NEW_FILE, at: changes.current });
      }, true),
    [api, take, work]
  );

  const toggle = useCallback(
    (id: string) => {
      if (preview) return fail(id, preview);
      setErrors((prev) => without(prev, id));
      setNotes((prev) => without(prev, id));
      setSignIns((prev) => without(prev, id));
      setAsking(null);
      setOpen((prev) => (prev === id ? null : id));
    },
    [fail, preview]
  );

  const ask = useCallback(
    (id: string | null) => {
      if (id && preview) return fail(id, preview);
      if (id) setErrors((prev) => without(prev, id));
      setAsking(id);
    },
    [fail, preview]
  );

  const type = useCallback((id: string, next: ConnectValues) => setValues((prev) => ({ ...prev, [id]: next })), []);

  return {
    setup, services, places: places ?? [], scanning, loadError, scanError,
    row: (id) => ({
      open: open === id,
      asking: asking === id,
      busy: busy[id] === true,
      error: errors[id]?.text ?? null,
      note: notes[id] ?? null,
      values: values[id] ?? {},
      signInUrl: signIns[id]?.url ?? null,
      landed: landed?.id === id ? landed.at : 0,
    }),
    start, scan: () => look(true), connect, signIn, signedIn, disconnect, check, startNewFile, toggle, ask, type, replay: preview !== null,
  };
}
