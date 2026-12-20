import { ApiError, notifyUnauthorized } from '@/lib/api';
import type {
  MobilePairSession,
  OnboardingPreferencesPatch,
  OnboardingStateDto,
  OnboardingStatePatch,
  ScanPreviewResult,
  WorkspaceClusterOverride,
} from './onboarding-types';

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
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body?.error === 'string' && body.error.trim()) {
        message = body.error;
        serverMessage = true;
      }
    } catch {
      // not JSON
    }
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

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const onboardingApi = {
  async getState(): Promise<OnboardingStateDto> {
    return state(await request<{ state?: unknown }>('/api/onboarding/state'));
  },
  async patchState(patch: OnboardingStatePatch): Promise<OnboardingStateDto> {
    return state(await request<{ state?: unknown }>('/api/onboarding/state', { method: 'PATCH', body: JSON.stringify(patch) }));
  },
  async scanPreview(body: { workspaceOverrides?: WorkspaceClusterOverride[]; refresh?: boolean } = {}): Promise<ScanPreviewResult> {
    const res = await request<{ preview?: ScanPreviewResult }>('/api/onboarding/scan-preview', post(body));
    if (!isRecord(res?.preview) || !Array.isArray(res.preview.clusters)) {
      throw new ApiError('Unexpected scan response', 200, false);
    }
    return res.preview;
  },
  async complete(body: {
    skipped?: boolean;
    preferences?: OnboardingPreferencesPatch;
    mobileNudgeDismissed?: boolean;
  }): Promise<{ state: OnboardingStateDto; applied: boolean; applyError: string | null }> {
    const res = await request<{ state?: unknown; applied?: boolean; applyError?: string | null }>(
      '/api/onboarding/complete',
      post(body)
    );
    return { state: state(res), applied: res.applied !== false, applyError: res.applyError ?? null };
  },
  async reset(): Promise<OnboardingStateDto> {
    return state(await request<{ state?: unknown }>('/api/onboarding/reset', post({})));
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
