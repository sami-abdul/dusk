import { useEffect, useRef, useSyncExternalStore } from 'react';
import { UPDATE_LIMIT_MS, type Away } from './away-words';
import { onDuskComputer } from './dusk-computer';

/**
 * Whether Dusk still answers this page.
 *
 * The live connection says when something came in, and when it broke. After a break, after a long
 * silence, or when a request takes long, the page asks for a sign of life, and goes on asking while
 * none comes. Only then does it say that Dusk is away. When Dusk answers, it connects again.
 */

/** Time between two questions while Dusk is away. */
export const ASK_EVERY_MS = 2_000;
/** A gap up to this long, such as a restart, passes without a word. */
export const GRACE_MS = 3_000;
/** The server sends something every 15 seconds. After this long without anything the page asks. */
export const QUIET_MS = 20_000;
/**
 * After this long what the page shows is old, and the connection is dead even if the browser has not noticed. A page
 * that ran nothing for this long was frozen, as in a pocket: a hidden one on a computer still hears what Dusk sends.
 */
export const OLD_MS = 35_000;
const ANSWER_LIMIT_MS = 5_000;
/**
 * The connection that a question goes out on can be dead, so each time this long passes the page puts it again. At a
 * plain address the browser takes another connection for that. At an https one all requests can share a connection,
 * and only the browser can give up a dead one.
 */
export const REPEAT_MS = 1_500;

let away: Away | null = null;
/** Until when an update that Dusk spoke of is why it is away. */
let updateEnds = 0;
let toldElsewhere = false;
const readers = new Set<() => void>();
const changed = () => { for (const reader of readers) reader(); };

function setAway(next: Away | null): void {
  if (next === away) return;
  away = next;
  changed();
}

/** Why Dusk cannot be reached, or `null` while it answers. */
export const awayNow = (): Away | null => away;

/** What a page finds while Dusk is away, or that Dusk is being updated when it said so. */
export const whyAway = (found: Away): Away => (found !== 'offline' && Date.now() < updateEnds ? 'updating' : found);

export function subscribeAway(reader: () => void): () => void {
  readers.add(reader);
  return () => readers.delete(reader);
}

export const useAway = (): Away | null => useSyncExternalStore(subscribeAway, awayNow, awayNow);

/** Whether another message says that Dusk is away, as while a restart asked for on this page runs. */
export function tellElsewhere(on: boolean): void {
  toldElsewhere = on;
  changed();
}

const toTell = () => (toldElsewhere ? null : away);
/** The same as `useAway`, for the line on top: `null` while another message says it. */
export const useAwayToTell = (): Away | null => useSyncExternalStore(subscribeAway, toTell, toTell);

/** One question to Dusk. `null` when it answers, `slow` when no answer came in time. */
async function ask(): Promise<Away | 'slow' | null> {
  let repeat: ReturnType<typeof setInterval> | undefined;
  try {
    const { status } = await new Promise<Response>((answer, fail) => {
      const signal = AbortSignal.timeout(ANSWER_LIMIT_MS);
      const put = () => void fetch('/api/health', { cache: 'no-store', signal }).then(answer, fail);
      put();
      repeat = setInterval(put, REPEAT_MS);
    });
    // A proxy, such as Tailscale Serve, answers in place of a program that is stopped.
    if (status === 502 || status === 503) return 'stopped';
    return status === 504 ? 'silent' : null;
  } catch (err) {
    if (!(err instanceof TypeError)) return 'slow';
    // On its own computer a request fails only when the program is not there.
    if (onDuskComputer()) return 'stopped';
    return navigator.onLine === false ? 'offline' : 'silent';
  } finally {
    clearInterval(repeat);
  }
}

/** Ends when Dusk answers, at once or as soon as it is there again, or when nobody waits for it any more. */
export async function untilDuskAnswers(stopped?: AbortSignal): Promise<void> {
  while (!stopped?.aborted && (await ask()) !== null) await new Promise((done) => setTimeout(done, ASK_EVERY_MS));
}

const waiters = new Set<() => void>();
/** How often Dusk came back to this page. */
let returns = 0;

/** Calls `waiter` each time Dusk is back on the live connection. */
export function subscribeBack(waiter: () => void): () => void {
  waiters.add(waiter);
  return () => { waiters.delete(waiter); };
}

type Name = string | number;
const ALL: readonly Name[] = ['all'];

/**
 * Calls `again` when Dusk is back, for a screen that `failed` to load while it was away. A request
 * can hang while Dusk comes back and fail only then, and is made again at once. A screen with
 * several requests names those that failed, because each can fail at a time of its own.
 */
export function useAgainWhenBack(failed: boolean | readonly Name[], again: () => void): void {
  const latest = useRef(again);
  useEffect(() => { latest.current = again; });
  const lost = failed === true ? ALL : failed || [];
  const opened = useRef(returns);
  const seen = useRef(new Map<Name, number>());
  useEffect(() => {
    if (!lost.length) return;
    const waiter = () => {
      for (const name of lost) seen.current.set(name, returns);
      latest.current();
    };
    const leave = subscribeBack(waiter);
    if (lost.some((name) => (seen.current.get(name) ?? opened.current) !== returns)) waiter();
    return leave;
  }, [lost.join('\n')]);
}

export interface DuskWatch {
  /** Something came in over the live connection. */
  alive(): void;
  /** Dusk said that it stops for an update. */
  updating(): void;
  /** The live connection broke. */
  broken(): void;
  stop(): void;
}

let askNow: (() => void) | null = null;
let hearNow: (() => void) | null = null;
let aliveAt = 0;
let losses = 0;

/** A request takes long, so the page asks whether Dusk is still there. */
export const doubtDusk = (): void => askNow?.();
/** Something else on the page found Dusk back, such as the message of a restart. */
export const foundDusk = (): void => hearNow?.();

/** When Dusk last gave a sign of life. What the page shows is from then. */
export const lastAlive = (): number => aliveAt;
/** How often the page found its connection lost. A request from before the last time may never get an answer. */
export const timesLost = (): number => losses;

/**
 * Watches over one open page until `stop`. When the live connection was lost and Dusk answers again,
 * it calls `connect` once, with the time Dusk was last found gone and the time of the question it
 * answered. From then on the connection tries again by itself.
 */
export function watchDusk(connect: (goneAt: number, askedAt: number) => void): DuskWatch {
  aliveAt = Date.now();
  let connected = true;
  let due = false;
  let failingSince: number | null = null;
  let goneAt = 0;
  let slowOnes = 0;
  let asking = false;
  let stopped = false;
  /** When the page last ran anything: its timer, or something from Dusk. */
  let ranAt = Date.now();
  let frozen = false;

  const runs = () => {
    const now = Date.now();
    frozen ||= now - ranAt > OLD_MS;
    ranAt = now;
  };

  const lose = () => {
    due ||= connected;
    connected = false;
    losses += 1;
  };

  const answered = (askedAt: number) => {
    // A connection from before a time away or a long silence is dead, even if the browser has not noticed.
    if (away !== null || (connected && Date.now() - aliveAt > OLD_MS)) lose();
    failingSince = null;
    slowOnes = 0;
    setAway(null);
    if (due) connect(goneAt, askedAt);
    due = false;
  };

  const step = async () => {
    // Nobody sees a hidden page. It asks as soon as somebody does.
    if (stopped || asking || document.hidden) return;
    asking = true;
    const askedAt = Date.now();
    const found = await ask();
    asking = false;
    // The live connection brought something meanwhile, which says more than this answer.
    if (stopped || (connected && aliveAt >= askedAt)) return;
    if (found === null) return answered(askedAt);
    const old = Date.now() - aliveAt > OLD_MS;
    failingSince ??= askedAt;
    // A late answer says nothing about the connection: on a slow network that one may still be loading.
    if (found !== 'slow') goneAt = askedAt;
    // What the lost connection tries meanwhile fails too, and the longer that lasts, the longer it waits.
    due ||= !connected;
    slowOnes = found === 'slow' ? slowOnes + 1 : 0;
    // One late answer can be a slow network. Two in a row are not, nor is one after a long silence.
    if (slowOnes === 1 && !old && away === null) return;
    if (away === null && !old && Date.now() - failingSince < GRACE_MS) return;
    setAway(whyAway(found === 'slow' ? 'silent' : found));
  };

  const look = () => {
    runs();
    if (frozen && !document.hidden) {
      // What came in before the page froze is read only now, so it is no sign that the connection still works.
      lose();
      frozen = due = false;
      connect(ranAt, ranAt);
    }
    if (away !== null || !connected || failingSince !== null || ranAt - aliveAt > QUIET_MS) void step();
  };
  /** Somebody looks again. What the server sent meanwhile is here by then, so a silent connection is dead. */
  const looked = () => {
    if (!document.hidden && Date.now() - aliveAt > QUIET_MS) lose();
    look();
  };
  const asked = () => void step();
  // A device that goes offline knows it before the live connection does.
  const wakers = [
    [document, 'visibilitychange', looked], [window, 'pageshow', looked], [window, 'online', looked], [window, 'offline', asked],
  ] as const;
  for (const [target, event, wake] of wakers) target.addEventListener(event, wake);
  const timer = setInterval(look, ASK_EVERY_MS);
  const heard = () => answered(Date.now());
  askNow = asked;
  hearNow = heard;

  return {
    alive() {
      runs();
      // It came over a new connection, so that one works, however long the page was frozen before.
      if (!connected) frozen = false;
      const back = !connected || failingSince !== null;
      aliveAt = Date.now();
      connected = true;
      due = false;
      failingSince = null;
      slowOnes = 0;
      setAway(null);
      if (!back) return;
      updateEnds = 0;
      returns += 1;
      for (const waiter of waiters) waiter();
    },
    updating() {
      updateEnds = Date.now() + UPDATE_LIMIT_MS;
    },
    broken() {
      lose();
      void step();
    },
    stop() {
      stopped = true;
      updateEnds = 0;
      clearInterval(timer);
      for (const [target, event, wake] of wakers) target.removeEventListener(event, wake);
      if (askNow === asked) askNow = null;
      if (hearNow === heard) hearNow = null;
      setAway(null);
    },
  };
}
