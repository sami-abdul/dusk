import { ApiError, notifyUnauthorized } from '@/lib/api';
import type {
  MobilePairSession,
  OnboardingPreferencesPatch,
  OnboardingStateDto,
  OnboardingStatePatch,
  ScanPreviewResult,
  WorkspaceClusterOverride,
} from './onboarding-types';

/** Another window, or the phone pairing, saved setup first. `state` is what the server holds now. */
export class OnboardingConflictError extends ApiError {
  constructor(message: string, readonly state: OnboardingStateDto) {
    super(message, 409, true);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized();
    let message = `HTTP ${res.status}`;
    let serverMessage = false;
    let current: unknown;
    try {
      const body = (await res.json()) as { error?: unknown; state?: unknown };
      if (typeof body?.error === 'string' && body.error.trim()) {
        message = body.error;
        serverMessage = true;
      }
      current = body?.state;
    } catch {
      // not JSON
    }
    if (res.status === 409 && isOnboardingState(current)) throw new OnboardingConflictError(message, current);
    throw new ApiError(message, res.status, serverMessage);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError('Incomplete or malformed response from server', res.status, false);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** A shape check before the app acts on a state: a bad payload must never open onboarding. */
export function isOnboardingState(value: unknown): value is OnboardingStateDto {
  if (!isRecord(value)) return false;
  const prefs = value.preferences;
  return (
    typeof value.status === 'string' &&
    typeof value.currentStep === 'number' &&
    typeof value.shouldAutoStart === 'boolean' &&
    typeof value.version === 'number' &&
    isRecord(prefs) &&
    isRecord(prefs.quietHours) &&
    isRecord(prefs.alerts) &&
    Array.isArray(prefs.workspaceOverrides) &&
    isRecord(prefs.connectorIntents) &&
    isRecord(value.mobile) &&
    isRecord(value.environment)
  );
}

function state(body: { state?: unknown }): OnboardingStateDto {
  if (!isOnboardingState(body?.state)) throw new ApiError('Unexpected onboarding response', 200, false);
  return body.state;
}

/** Called inside the write, before the next one leaves, so a version kept from them is never stale. */
export interface SaveHooks {
  onSaved?: (state: OnboardingStateDto) => void;
  /**
   * Another window or the phone pairing saved first. The patch is built again and sent once more,
   * unless nothing is left of it: the builder takes out what the other window changed.
   */
  onConflict?: (state: OnboardingStateDto) => void;
}

interface CompleteBody {
  skipped?: boolean;
  preferences?: OnboardingPreferencesPatch;
  mobileNudgeDismissed?: boolean;
  /** Refuse the commit when another window saved setup since this one last read it. */
  expectedVersion?: number;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

let writes: Promise<unknown> = Promise.resolve();
/**
 * Onboarding writes leave one at a time, in the order they were made, so a draft save still on its
 * way never lands after `/complete` and undoes it.
 */
function inOrder<T>(write: () => Promise<T>): Promise<T> {
  const run = writes.then(write, write);
  writes = run.catch(() => undefined);
  return run;
}

export const onboardingApi = {
  async getState(): Promise<OnboardingStateDto> {
    return state(await request<{ state?: unknown }>('/api/onboarding/state'));
  },
  /**
   * Saves a draft. A patch built by a function is built as it leaves, so it carries the newest
   * `expectedVersion`. With `onConflict`, a refused patch is built and sent once more on top of what
   * the server holds; without it, the refusal throws OnboardingConflictError.
   */
  patchState(patch: OnboardingStatePatch | (() => OnboardingStatePatch), hooks: SaveHooks = {}): Promise<OnboardingStateDto> {
    return inOrder(async () => {
      const build = () => (typeof patch === 'function' ? patch() : patch);
      const send = async (body: OnboardingStatePatch) => state(await request<{ state?: unknown }>('/api/onboarding/state', {
        method: 'PATCH', body: JSON.stringify(body),
      }));
      let next: OnboardingStateDto;
      try {
        next = await send(build());
      } catch (err) {
        if (!(err instanceof OnboardingConflictError) || !hooks.onConflict) throw err;
        hooks.onConflict(err.state);
        const retry = build();
        // When the other window changed everything this patch held, its choices stay and nothing is sent.
        next = Object.keys(retry).some((key) => key !== 'expectedVersion') ? await send(retry) : err.state;
      }
      hooks.onSaved?.(next);
      return next;
    });
  },
  async scanPreview(body: { workspaceOverrides?: WorkspaceClusterOverride[]; refresh?: boolean } = {}): Promise<ScanPreviewResult> {
    const res = await request<{ preview?: ScanPreviewResult }>('/api/onboarding/scan-preview', post(body));
    if (!isRecord(res?.preview) || !Array.isArray(res.preview.clusters)) {
      throw new ApiError('Unexpected scan response', 200, false);
    }
    return res.preview;
  },
  complete(
    body: CompleteBody | (() => CompleteBody),
    hooks: Pick<SaveHooks, 'onSaved'> = {}
  ): Promise<{ state: OnboardingStateDto; applied: boolean; applyError: string | null }> {
    return inOrder(async () => {
      const res = await request<{ state?: unknown; applied?: boolean; applyError?: string | null }>(
        '/api/onboarding/complete',
        post(typeof body === 'function' ? body() : body)
      );
      const next = state(res);
      hooks.onSaved?.(next);
      return { state: next, applied: res.applied !== false, applyError: res.applyError ?? null };
    });
  },
  reset(): Promise<OnboardingStateDto> {
    return inOrder(async () => state(await request<{ state?: unknown }>('/api/onboarding/reset', post({}))));
  },
  async mobilePairCode(): Promise<MobilePairSession> {
    const res = await request<{ session?: MobilePairSession }>('/api/onboarding/mobile-pair-code', post({}));
    const s = res?.session;
    if (!isRecord(s) || !isRecord(s.qr) || !Array.isArray(s.qr.modules) || typeof s.shortCode !== 'string') {
      throw new ApiError('Unexpected pairing response', 200, false);
    }
    return s;
  },
};
