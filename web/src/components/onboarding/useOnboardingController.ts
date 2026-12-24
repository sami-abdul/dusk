import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BRAND } from '@dusk/shared/brand';
import { useSignInChanges } from '@/components/access/usePhoneCode';
import { toast } from '@/components/liquid-glass/glass-toast';
import { restartWithToast } from '@/components/restart/restart-toast';
import { letInByCode } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { onboardingApi } from './onboarding-api';
import type { OnboardingFinish, OnboardingMode, OnboardingStateDto } from './onboarding-types';

/** `?onboarding=1` opens a replay that saves nothing. */
export const ONBOARDING_QUERY = 'onboarding';

export function previewRequested(search: string): boolean {
  const value = new URLSearchParams(search).get(ONBOARDING_QUERY);
  return value === '1' || value === 'true' || value === 'preview';
}

const replayAskedFor = () => typeof window !== 'undefined' && previewRequested(window.location.search);

/** The address without the preview flag, or null when it carries none. */
export function withoutPreviewParam(href: string): string | null {
  const url = new URL(href);
  if (!url.searchParams.has(ONBOARDING_QUERY)) return null;
  url.searchParams.delete(ONBOARDING_QUERY);
  return url.pathname + url.search + url.hash;
}

/**
 * What opens on load: a requested preview, else setup for a brand-new install that has not
 * finished or skipped it. An install that already had live data is never sent into setup. Neither is
 * a phone that got in with a code: setup is open where that code was shown.
 */
export function initialMode(state: OnboardingStateDto | null, preview: boolean, byCode = false): OnboardingMode | null {
  if (preview) return 'preview';
  return state?.shouldAutoStart && !byCode ? 'first-run' : null;
}

export interface OnboardingController {
  state: OnboardingStateDto | null;
  mode: OnboardingMode | null;
  /** Somebody opened setup in Settings, so going back from its first screen leads there. */
  fromSettings: boolean;
  /** The sidebar's reminder of Dusk on a phone. */
  showPill: boolean;
  openPreview: () => void;
  restart: () => Promise<void>;
  finish: (result: OnboardingFinish) => void;
  dismissPill: () => void;
}

/** Owns when onboarding shows, and the app shell's view of its state. */
export function useOnboardingController({ enabled }: { enabled: boolean }): OnboardingController {
  const [state, setState] = useState<OnboardingStateDto | null>(null);
  const [mode, setMode] = useState<OnboardingMode | null>(null);
  const [fromSettings, setFromSettings] = useState(false);
  const [reads, setReads] = useState(1);
  const [skipLost, setSkipLost] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  /** The inbox whose setup had its turn in this page, by when that inbox was made. */
  const met = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    onboardingApi.getState().then(
      (next) => {
        if (!cancelled) setState(next);
      },
      () => {
        // Without its state, onboarding stays closed unless a replay was asked for.
        if (!cancelled && replayAskedFor()) setMode((current) => current ?? 'preview');
      }
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, reads]);
  // Dusk may have been started over while it was away. The answer to a skip that is sent again says how setup stands too.
  useAgainWhenBack(true, () => { if (!skipLost) setReads((n) => n + 1); });

  // An inbox that this page has not met opens the setup it waits for, at the first read as well as after Dusk was started
  // over. A replay is closed first. Setup that was closed here stays closed, also while another device runs it again.
  useLayoutEffect(() => {
    if (!state || mode === 'preview' || met.current === state.createdAt) return;
    met.current = state.createdAt;
    setMode((current) => current ?? initialMode(state, replayAskedFor(), letInByCode()));
  }, [state, mode]);

  // Once a phone is signed in, wherever its code was shown, the reminder has nothing left to say.
  useSignInChanges(() => {
    if (enabled && stateRef.current?.mobile.showPill) onboardingApi.getState().then(setState, () => undefined);
  });

  const close = useCallback(() => {
    setMode(null);
    setFromSettings(false);
    if (typeof window === 'undefined') return;
    const clean = () => {
      const href = withoutPreviewParam(window.location.href);
      if (href === null) return false;
      window.history.replaceState(window.history.state, '', href);
      return true;
    };
    // The screens of setup have entries of their own. Each one under them, such as an open card's and the
    // inbox's, carries the flag as well and loses it when the page comes back to it.
    if (clean()) window.addEventListener('popstate', clean);
  }, []);

  const skip = useCallback(() => {
    onboardingApi.complete({ skipped: true }).then(
      (res) => {
        setSkipLost(false);
        setState(res.state);
      },
      () => setSkipLost(true)
    );
  }, []);
  // The plan agreed to in setup counts until the server hears of the skip.
  useAgainWhenBack(skipLost, skip);

  const finish = useCallback(
    (result: OnboardingFinish) => {
      close();
      if (result.state) setState(result.state);
      if (result.outcome === 'skipped') {
        skip();
      } else if (result.outcome === 'completed') {
        if (result.applied === false && result.applyError) {
          toast.error('Setup saved, not applied yet', {
            description: result.applyError,
            duration: Infinity,
            action: { label: `Restart ${BRAND.name}`, onAction: restartWithToast },
          });
        } else {
          toast.success('Setup saved');
        }
      }
    },
    [close, skip]
  );

  const openPreview = useCallback(() => {
    setFromSettings(true);
    setMode('preview');
  }, []);

  const restart = useCallback(async () => {
    try {
      const next = await onboardingApi.reset();
      setSkipLost(false);
      setState(next);
      setFromSettings(true);
      setMode('first-run');
    } catch (err) {
      toast.error('Could not start setup', { description: (err as Error).message });
    }
  }, []);

  const dismissPill = useCallback(() => {
    const before = stateRef.current?.mobile ?? null;
    setState((s) => (s ? { ...s, mobile: { ...s.mobile, nudgeDismissed: true, showPill: false } } : s));
    onboardingApi.patchState({ mobileNudgeDismissed: true }).then(setState, () => {
      setState((s) => (s && before && s.mobile.nudgeDismissed ? { ...s, mobile: before } : s));
      toast.error('Could not hide the reminder');
    });
  }, []);

  return {
    state,
    mode,
    fromSettings,
    showPill: Boolean(state?.mobile.showPill) && mode === null,
    openPreview,
    restart,
    finish,
    dismissPill,
  };
}
