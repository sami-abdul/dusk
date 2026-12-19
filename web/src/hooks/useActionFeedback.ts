import { useCallback, useEffect, useRef, useState } from 'react';

export type ActionConfirmTone = 'ok' | 'brand' | 'high';

export interface ActionConfirmation {
  label: string;
  tone: ActionConfirmTone;
  at: number;
}

export interface RunActionOptions {
  /** Optimistic confirmation badge shown on the row/control immediately after success. */
  confirmLabel?: string;
  confirmTone?: ActionConfirmTone;
  /** Keep the confirmation badge until cleared or unmounted (useful for rows leaving the list). */
  keepConfirmed?: boolean;
  /** Override auto-clear timeout (ms) for this confirmation badge. */
  confirmTtlMs?: number;
  /** Optional error callback; if omitted, errors reject the returned promise. */
  onError?: (err: unknown) => void;
}

const DEFAULT_CONFIRM_TTL_MS = 4500;

/**
 * Per-action loading and optimistic confirmation state for interactive controls
 * (tracker triage rows, card header actions, settings task runners, etc.).
 *
 * Prevents double-submit races synchronously via a ref, exposes `busyByKey` for
 * per-item spinners/disabled states, and renders immediate confirmation badges
 * ("Moved to tomorrow", "Closed", "Saved") before the next snapshot round-trip.
 */
export function useActionFeedback(opts: { confirmTtlMs?: number } = {}) {
  const defaultTtlMs = opts.confirmTtlMs ?? DEFAULT_CONFIRM_TTL_MS;
  const [busyByKey, setBusyByKey] = useState<Record<string, string>>({});
  const [confirmedByKey, setConfirmedByKey] = useState<Record<string, ActionConfirmation>>({});

  const busyRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const timers = timersRef.current;
    return () => {
      mountedRef.current = false;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const clearConfirmation = useCallback((key: string) => {
    const existing = timersRef.current.get(key);
    if (existing !== undefined) {
      clearTimeout(existing);
      timersRef.current.delete(key);
    }
    if (!mountedRef.current) return;
    setConfirmedByKey((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  const setConfirmation = useCallback(
    (
      key: string,
      label: string,
      tone: ActionConfirmTone = 'ok',
      ttlMs?: number,
      keepConfirmed = false
    ) => {
      const existing = timersRef.current.get(key);
      if (existing !== undefined) {
        clearTimeout(existing);
        timersRef.current.delete(key);
      }
      if (!mountedRef.current) return;
      setConfirmedByKey((prev) => ({
        ...prev,
        [key]: { label, tone, at: Date.now() },
      }));
      if (!keepConfirmed) {
        const ms = ttlMs ?? defaultTtlMs;
        if (ms > 0) {
          const timer = setTimeout(() => {
            timersRef.current.delete(key);
            if (!mountedRef.current) return;
            setConfirmedByKey((prev) => {
              if (!(key in prev)) return prev;
              const next = { ...prev };
              delete next[key];
              return next;
            });
          }, ms);
          timersRef.current.set(key, timer);
        }
      }
    },
    [defaultTtlMs]
  );

  const runAction = useCallback(
    async <T,>(
      key: string,
      actionLabel: string,
      fn: () => Promise<T>,
      actionOpts?: RunActionOptions
    ): Promise<T | undefined> => {
      if (busyRef.current.has(key)) return undefined;
      busyRef.current.add(key);
      setBusyByKey((prev) => ({ ...prev, [key]: actionLabel }));
      try {
        const result = await fn();
        if (mountedRef.current && actionOpts?.confirmLabel) {
          setConfirmation(
            key,
            actionOpts.confirmLabel,
            actionOpts.confirmTone ?? 'ok',
            actionOpts.confirmTtlMs,
            actionOpts.keepConfirmed ?? false
          );
        }
        return result;
      } catch (err) {
        if (actionOpts?.onError) {
          actionOpts.onError(err);
          return undefined;
        }
        throw err;
      } finally {
        busyRef.current.delete(key);
        if (mountedRef.current) {
          setBusyByKey((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
    },
    [setConfirmation]
  );

  const isBusy = useCallback((key: string): boolean => key in busyByKey, [busyByKey]);
  const busyAction = useCallback((key: string): string | null => busyByKey[key] ?? null, [busyByKey]);
  const getConfirmation = useCallback(
    (key: string): ActionConfirmation | null => confirmedByKey[key] ?? null,
    [confirmedByKey]
  );

  const isAnyBusy = Object.keys(busyByKey).length > 0;

  return {
    busyByKey,
    confirmedByKey,
    isBusy,
    busyAction,
    isAnyBusy,
    getConfirmation,
    setConfirmation,
    clearConfirmation,
    runAction,
  };
}

export type ActionFeedbackState = ReturnType<typeof useActionFeedback>;
