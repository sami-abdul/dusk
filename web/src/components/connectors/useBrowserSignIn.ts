import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND, OAUTH_COMPLETE_CHANNEL, type SignInStartResponse, type SignInState, type SignInStatus } from '@dusk/shared';
import { ApiError } from '@/lib/api';
import { connectorsApi } from '@/lib/connectors-api';

/** The calls a sign-in makes. Tests pass their own. */
export interface BrowserSignInApi {
  start: (id: string) => Promise<SignInStartResponse>;
  status: (id: string, attempt: string) => Promise<SignInStatus>;
  paste: (id: string, attempt: string, address: string) => Promise<SignInStatus>;
}

const DEFAULT_API: BrowserSignInApi = {
  start: connectorsApi.startSignIn,
  status: connectorsApi.signInStatus,
  paste: connectorsApi.pasteSignIn,
};

const POLL_MS = 2_000;
/** A new link is asked for this long before the old one stops working. */
const RENEW_BEFORE_MS = 60_000;
/** Dusk did not answer this many times in a row, so the panel says so. */
const MISSES_SHOWN = 3;
const GONE = 'This sign-in is no longer open. Press the button again.';

/** Why a call failed, as a sentence. A call that got no answer has only the browser's words for it. */
function words(error: unknown): string {
  if (error instanceof TypeError || !(error instanceof Error)) return `${BRAND.name} did not answer. Check that it is running.`;
  return /^HTTP \d+$/.test(error.message) ? `${BRAND.name} answered with an error, ${error.message}.` : error.message;
}

export interface BrowserSignIn {
  /** Goes on to the company's page. Null until Dusk has made it. */
  openPath: string | null;
  state: SignInState;
  back: SignInStatus['back'];
  /** Why it did not work, or what is wrong with the pasted address. */
  problem: string | null;
  /** A pasted address is being checked. */
  sending: boolean;
  /** The link was opened. */
  press: () => void;
  paste: (address: string) => Promise<void>;
  /** Asks for the link again when Dusk could not make one. */
  retry: () => Promise<void>;
}

/**
 * Follows one sign-in, from the link to the connected row. Asking for the link calls nobody outside.
 * After the press Dusk is asked every moment how far it is, at once when the person comes back to
 * this page, and at once when the last page says that it is done.
 */
export function useBrowserSignIn({ id, onSignedIn, api = DEFAULT_API }: { id: string; onSignedIn: () => void; api?: BrowserSignInApi }): BrowserSignIn {
  const [signIn, setSignIn] = useState<SignInStartResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [sending, setSending] = useState(false);
  /** Counts presses that Dusk has not seen yet. Until then the page already says to finish there. */
  const [pressed, setPressed] = useState(0);

  const alive = useRef(true);
  /** Moves on with each thing the person does here. An answer asked for before it is older. */
  const turn = useRef(0);
  const misses = useRef(0);
  const current = useRef(signIn);
  current.current = signIn;
  const waited = pressed > 0 || (signIn !== null && signIn.status.state !== 'ready');

  const begin = useCallback(
    async (why: string | null = null) => {
      const mine = ++turn.current;
      try {
        const next = await api.start(id);
        if (!alive.current || mine !== turn.current) return;
        setSignIn(next);
        setProblem(why);
      } catch (error) {
        if (!alive.current || mine !== turn.current) return;
        setSignIn(null);
        setProblem(words(error));
      }
      misses.current = 0;
      setSilent(false);
      setPressed(0);
    },
    [api, id]
  );

  const take = useCallback((status: SignInStatus) => {
    misses.current = 0;
    setSilent(false);
    setSignIn((prev) => prev && { ...prev, status });
    if (status.state !== 'ready') setPressed(0);
  }, []);

  const look = useCallback(async () => {
    const at = current.current;
    if (!at) return;
    const mine = turn.current;
    try {
      const status = await api.status(id, at.attempt);
      if (alive.current && mine === turn.current) take(status);
    } catch (error) {
      if (!alive.current || mine !== turn.current) return;
      if (error instanceof ApiError && error.status === 404) return void begin(waited ? GONE : null);
      misses.current += 1;
      if (misses.current >= MISSES_SHOWN) setSilent(true);
    }
  }, [api, begin, id, take, waited]);

  useEffect(() => {
    alive.current = true;
    void begin();
    return () => {
      alive.current = false;
    };
  }, [begin]);

  // A new link before the old one stops working, unless the person is on the company's page with it.
  const endsAt = signIn?.endsAt;
  useEffect(() => {
    if (!endsAt || waited) return;
    const timer = setTimeout(() => void begin(), Math.max(Date.parse(endsAt) - Date.now() - RENEW_BEFORE_MS, RENEW_BEFORE_MS));
    return () => clearTimeout(timer);
  }, [begin, endsAt, waited]);

  const connected = signIn?.status.state === 'connected';
  useEffect(() => {
    if (!waited || connected) return;
    let off = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      timer = setTimeout(async () => {
        if (typeof document === 'undefined' || !document.hidden) await look();
        if (!off) wait();
      }, POLL_MS);
    };
    wait();
    return () => {
      off = true;
      clearTimeout(timer);
    };
    // Each press starts the wait again, so the first answer after it is not one from before it.
  }, [connected, look, pressed, waited]);

  const lookNow = useRef(look);
  lookNow.current = look;
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) void lookNow.current();
    };
    if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisible);
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(OAUTH_COMPLETE_CHANNEL) : null;
    if (channel) channel.onmessage = () => void lookNow.current();
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisible);
      channel?.close();
    };
  }, []);

  // The row takes over from here. If its answer got lost, it is told again.
  const tell = useRef(onSignedIn);
  tell.current = onSignedIn;
  useEffect(() => {
    if (!connected) return;
    tell.current();
    const timer = setInterval(() => tell.current(), POLL_MS * 2);
    return () => clearInterval(timer);
  }, [connected]);

  const press = useCallback(() => {
    turn.current += 1;
    setProblem(null);
    setPressed((count) => count + 1);
  }, []);

  const paste = useCallback(
    async (address: string) => {
      const at = current.current;
      if (!at) return;
      const mine = ++turn.current;
      setSending(true);
      setProblem(null);
      try {
        const status = await api.paste(id, at.attempt, address);
        if (alive.current && mine === turn.current) take(status);
      } catch (error) {
        if (!alive.current || mine !== turn.current) return;
        if (error instanceof ApiError && error.status === 404) await begin(GONE);
        else setProblem(words(error));
      } finally {
        if (alive.current) setSending(false);
      }
    },
    [api, begin, id, take]
  );

  const { state, back, message } = signIn?.status ?? { state: 'ready' as const, back: 'here' as const, message: null };
  return {
    openPath: signIn?.openPath ?? null,
    state: pressed > 0 && (state === 'ready' || state === 'failed') ? 'waiting' : state,
    back,
    problem: silent ? `${BRAND.name} does not answer right now. This page tries again by itself.` : problem ?? (pressed > 0 ? null : message),
    sending,
    press,
    paste,
    retry: () => begin(),
  };
}
