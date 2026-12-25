import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EnvironmentPaired, MachineConnection, PairRequest, SetupMap, SetupMapMachine, T3InstallState } from '@dusk/shared';
import { asksFirst, environmentsApi, saidByServer, type Machine } from '@/lib/environments-api';
import { isConnecting } from '@/lib/machines';
import { NoAnswerError } from '@/lib/reach';

/** What a screen of machines asks the server for. Tests pass their own. */
export interface MachinesApi {
  setupMap: () => Promise<SetupMap>;
  scanTailnet: () => Promise<SetupMap>;
  connect: (environmentIds: readonly string[], options?: { automatic?: boolean }) => Promise<SetupMap>;
  pair: (input: PairRequest) => Promise<Pick<EnvironmentPaired, 'canReply'> & { environment: Pick<Machine, 'name'> }>;
}

/** How often an open screen asks again how the machines stand. */
export const MACHINES_RECHECK_MS = 5_000;
/** The same while one connects or T3 is still being asked for its links, whether or not the screen is open. */
export const MACHINES_MOVING_MS = 1_000;

export interface Machines {
  /** Every machine this app can see, this device first. Null until the server has answered. */
  machines: readonly SetupMapMachine[] | null;
  /** The machines pressed here that the server has not answered for yet. In the list they show as connecting. */
  pressed: readonly string[];
  /** T3 is still being asked which machines it links to. */
  looking: boolean;
  /** Tailscale is on where this app runs, so `scan` can find more, or this page has looked before. */
  tailscale: boolean;
  /** The server is there, and did not say how the machines stand when it was last asked. */
  lost: boolean;
  /** How far T3 is set up on the computer this app runs on. Undefined until the server has answered. */
  t3: T3InstallState | undefined;
  /** What went wrong with a press, until something about its machines changes, or with a look through Tailscale, or that the look found nothing. */
  note: string | null;
  /** A look through Tailscale is running. */
  scanning: boolean;
  connect: (ids: readonly string[], options?: { automatic?: boolean }) => void;
  scan: () => void;
  reload: (fresh?: boolean) => void;
  /** Pairs with a link or a code. Resolves with what happened, and fails with the reason. */
  pair: (request: PairRequest) => Promise<string>;
}

/** A machine that is being connected, as its row shows it. */
export const CONNECTING: MachineConnection = { state: 'connecting', route: null, reason: null, fix: null };

const hidden = () => typeof document !== 'undefined' && document.hidden;

/** What is said under the list. Words about a press are old once one of its machines stands otherwise than it did on the page then. */
interface Note { words: string; ids: readonly string[]; stood: string }
const stand = (map: SetupMap | null, ids: readonly string[]) =>
  JSON.stringify(ids.map((id) => map?.machines.find((m) => m.environmentId === id)?.connection));

/**
 * The person's machines and how each stands. The server works on a press, not this page, so the page
 * only asks again: every few seconds while `open`, and every second while something is under way.
 */
export function useMachines(open: boolean, api: MachinesApi = environmentsApi): Machines {
  const [map, setMap] = useState<SetupMap | null>(null);
  const [pressed, setPressed] = useState<readonly string[]>([]);
  const [lost, setLost] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [scanning, setScanning] = useState(false);
  /** Looked through Tailscale here. That button stays when Tailscale goes off then, so it keeps the keyboard's place. */
  const [looked, setLooked] = useState(false);
  /** Counts the answers, so the next question waits for the last one. */
  const [answers, setAnswers] = useState(0);
  const apiRef = useRef(api);
  apiRef.current = api;
  const alive = useRef(true);
  const asked = useRef(0);
  const shown = useRef(0);
  const onScreen = useRef<SetupMap | null>(null);

  /** Shows an answer, unless a newer one is already on screen. `turn` is when it was asked for. */
  const show = useCallback((next: SetupMap, turn: number) => {
    if (!alive.current || turn < shown.current) return;
    shown.current = turn;
    onScreen.current = next;
    setMap(next);
    setLost(false);
    setNote((now) => (now && stand(next, now.ids) !== now.stood ? null : now));
  }, []);
  const say = useCallback((words: string, ids: readonly string[] = []) => {
    if (alive.current) setNote({ words, ids, stood: stand(onScreen.current, ids) });
  }, []);
  const ask = useCallback(async (request: () => Promise<SetupMap>, fresh = false) => {
    const turn = ++asked.current;
    if (fresh) shown.current = turn;
    show(await request(), turn);
  }, [show]);

  const reload = useCallback((fresh = false) => {
    void ask(() => apiRef.current.setupMap(), fresh)
      // That no answer came at all is said by the line on top of every page.
      .catch((err) => { if (alive.current) setLost(!(err instanceof NoAnswerError)); })
      .finally(() => { if (alive.current) setAnswers((n) => n + 1); });
  }, [ask]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  // Asked when setup opens, so the list is there before its screen is, and again when the screen opens.
  useEffect(() => { reload(open); }, [open, reload]);

  const moving = Boolean(map?.looking || map?.machines.some(isConnecting));
  const waiting = pressed.length > 0;
  useEffect(() => {
    // An answer from before a press was made would say that nothing happened.
    if (!answers || waiting || (!open && !moving)) return;
    const timer = setTimeout(() => {
      // A tab nobody looks at asks for nothing until something is under way, or it is looked at again.
      if (!moving && hidden()) setAnswers((n) => n + 1);
      else reload();
    }, moving ? MACHINES_MOVING_MS : MACHINES_RECHECK_MS);
    return () => clearTimeout(timer);
  }, [answers, moving, open, reload, waiting]);

  // Somebody who comes back to this page, as from installing T3, sees at once how things stand.
  useEffect(() => {
    if (!open || waiting) return;
    const look = () => { if (!hidden()) reload(); };
    window.addEventListener('focus', look);
    globalThis.document?.addEventListener?.('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      globalThis.document?.removeEventListener?.('visibilitychange', look);
    };
  }, [open, reload, waiting]);

  const connect = useCallback((ids: readonly string[], options?: { automatic?: boolean }) => {
    setNote(null);
    setPressed((now) => [...now, ...ids]);
    void ask(() => apiRef.current.connect(ids, options))
      .catch((err) => say(saidByServer(err), ids))
      .finally(() => {
        if (!alive.current) return;
        setPressed((now) => now.filter((id) => !ids.includes(id)));
        setAnswers((n) => n + 1);
      });
  }, [ask, say]);

  const scan = useCallback(() => {
    setNote(null);
    setLooked(true);
    setScanning(true);
    void apiRef.current.scanTailnet().then((next) => {
      // A look takes a while, and its answer is as new as its end.
      show(next, ++asked.current);
      if (!next.machines.some((m) => m.source === 'tailnet')) say('No other T3 found through Tailscale.');
    }, (err) => say(saidByServer(err))).finally(() => { if (alive.current) setScanning(false); });
  }, [say, show]);

  const pair = useCallback(async (request: PairRequest) => {
    try {
      const { environment, canReply } = await apiRef.current.pair(request);
      return canReply ? `Connected ${environment.name}.` : `${environment.name} can now be read, but not answered.`;
    } catch (err) {
      throw asksFirst(err) ? err : new Error(saidByServer(err));
    } finally {
      reload();
    }
  }, [reload]);

  const machines = useMemo(() => (map && pressed.length
    ? map.machines.map((m) => (pressed.includes(m.environmentId) ? { ...m, connection: CONNECTING } : m))
    : map?.machines ?? null), [map, pressed]);
  return { machines, pressed, looking: map?.looking ?? false, tailscale: looked || (map?.tailscale ?? false), lost, t3: map?.t3, note: note?.words ?? null, scanning, connect, scan, reload, pair };
}
