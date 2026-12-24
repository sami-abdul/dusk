import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectorSetupResponse, T3Plans, WhatsAppStatusResponse } from '@dusk/shared';
import { apiFetch } from '@/lib/api';
import { connectorsApi } from '@/lib/connectors-api';
import { whatsappApi } from '@/lib/whatsapp-api';

/** What Health reads besides the state every page gets. Tests pass their own. */
export interface HealthReadsApi {
  tools: () => Promise<ConnectorSetupResponse>;
  whatsapp: () => Promise<WhatsAppStatusResponse>;
  /** `fresh` asks T3 for the room of each plan again. */
  plans: (fresh: boolean) => Promise<T3Plans>;
}

const DEFAULT_API: HealthReadsApi = {
  tools: connectorsApi.getSetup,
  whatsapp: whatsappApi.status,
  plans: (fresh) => apiFetch<T3Plans>(`/api/plans${fresh ? '?fresh=1' : ''}`),
};

/** The lower part of the page waits this long for its first answers, then shows with what there is. */
export const FIRST_ANSWERS_MS = 1_500;
/** The tools are asked for this often while one that was just connected is read for the first time. */
export const READING_MS = 3_000;

interface Answers {
  tools: ConnectorSetupResponse | null;
  whatsapp: WhatsAppStatusResponse | null;
  plans: T3Plans | null;
}

export interface HealthReads extends Answers {
  /** The tools could not be read, and nothing is known from before. */
  toolsFailed: boolean;
  /** The first answers are in, or were waited for long enough. */
  ready: boolean;
  refresh: (fresh?: boolean) => Promise<void>;
}

/**
 * The tools and the plans, read when the page opens and again each time `at` changes, as after every
 * check of the server. Nothing is asked while the page does not hear the server. An answer that comes
 * after a newer one is dropped.
 */
export function useHealthReads({ at, lost, api = DEFAULT_API }: { at: string; lost: boolean; api?: HealthReadsApi }): HealthReads {
  const [answers, setAnswers] = useState<Answers>({ tools: null, whatsapp: null, plans: null });
  const [toolsFailed, setToolsFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const alive = useRef(true);
  const asked = useRef(0);
  const newest = useRef<Partial<Record<keyof Answers, number>>>({});
  /** How many reads that ask T3 itself for the plans are on their way. */
  const askingT3 = useRef(0);

  const take = useCallback(async <K extends keyof Answers>(key: K, ask: () => Promise<Answers[K]>) => {
    const mine = ++asked.current;
    const answer = await ask().catch(() => null);
    if (!alive.current || mine < (newest.current[key] ?? 0)) return;
    if (key === 'tools') setToolsFailed(!answer);
    // What was read before stays when a new read fails: the next one is half a minute away.
    if (!answer) return;
    newest.current[key] = mine;
    setAnswers((prev) => ({ ...prev, [key]: answer }));
  }, []);

  const refresh = useCallback(async (fresh = false) => {
    // The state that a check brings asks again too. What T3 says itself takes longer, and must not lose to that.
    const plans = async () => {
      if (!fresh && askingT3.current > 0) return;
      if (fresh) askingT3.current++;
      await take('plans', () => api.plans(fresh));
      if (fresh) askingT3.current--;
    };
    await Promise.all([take('tools', api.tools), take('whatsapp', api.whatsapp), plans()]);
    if (alive.current) setReady(true);
  }, [api, take]);

  useEffect(() => {
    alive.current = true;
    const wait = setTimeout(() => setReady(true), FIRST_ANSWERS_MS);
    return () => {
      alive.current = false;
      clearTimeout(wait);
    };
  }, []);

  useEffect(() => {
    if (!lost) void refresh();
  }, [at, lost, refresh]);

  const reading = !lost && (answers.tools?.services.some((service) => service.intake?.state === 'reading') ?? false);
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => void take('tools', api.tools), READING_MS);
    return () => clearInterval(timer);
  }, [api, reading, take]);

  return { ...answers, toolsFailed: toolsFailed && answers.tools === null, ready, refresh };
}
