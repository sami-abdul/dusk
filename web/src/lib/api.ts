import type { CardStatus, DashboardSnapshot, Priority, ThreadMessageItem } from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = (await res.json()) as { error?: string };
      if (err.error) msg = err.error;
    } catch {
      // ignore
    }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

export interface CardStateSnapshot {
  id: string;
  status: CardStatus;
  snoozedUntil: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  expectedStatus?: CardStatus;
  expectedSnoozedUntil?: string | null;
  expectedResolutionNote?: string | null;
}

export const api = {
  authenticateSession: (token: string) =>
    apiFetch<{ ok: boolean; authRequired: boolean }>('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  getSnapshot: () => apiFetch<DashboardSnapshot>('/api/snapshot'),
  syncNow: () => apiFetch<DashboardSnapshot>('/api/sync', { method: 'POST', body: '{}' }),

  replyCard: (id: string, message: string, markDone = true, confirmSent = false) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/cards/${id}/reply`, {
      method: 'POST',
      body: JSON.stringify({ message, markDone, confirmSent }),
    }),

  takeDefault: (id: string) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/cards/${id}/take-default`, {
      method: 'POST',
      body: '{}',
    }),

  setCardStatus: (
    id: string,
    status: CardStatus,
    opts?: {
      snoozedUntil?: string | null;
      note?: string | null;
      rememberRule?: {
        matchField: 'thread_id' | 'source' | 'sender' | 'keyword' | 'kind';
        matchValue: string;
        reason: string;
      };
    }
  ) =>
    apiFetch<{ ok: boolean; createdRuleId?: string; snapshot: DashboardSnapshot }>(
      `/api/cards/${id}/status`,
      {
        method: 'POST',
        body: JSON.stringify({ status, ...opts }),
      }
    ),

  setCardPriority: (id: string, priority: Priority, remember = true) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/cards/${id}/priority`, {
      method: 'POST',
      body: JSON.stringify({ priority, remember }),
    }),

  batchSetCardStatus: (
    ids: string[],
    status: CardStatus,
    opts?: { snoozedUntil?: string | null; note?: string | null }
  ) =>
    apiFetch<{
      ok: boolean;
      updatedCount: number;
      updatedIds: string[];
      previousStates: CardStateSnapshot[];
      snapshot: DashboardSnapshot;
    }>('/api/cards/batch-status', {
      method: 'POST',
      body: JSON.stringify({ ids, status, ...opts }),
    }),

  batchRestoreCardStates: (entries: CardStateSnapshot[]) =>
    apiFetch<{
      ok: boolean;
      restoredCount: number;
      skippedCount: number;
      snapshot: DashboardSnapshot;
    }>('/api/cards/batch-restore', {
      method: 'POST',
      body: JSON.stringify({ entries }),
    }),

  startThread: (payload: {
    projectId: string;
    message: string;
    title?: string;
    provider?: string;
    model?: string;
    worktree?: string;
    branch?: string;
  }) =>
    apiFetch<{
      ok: boolean;
      threadId: string | null;
      threadLink: string | null;
      snapshot: DashboardSnapshot;
    }>('/api/threads/start', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getThreadMessages: (threadId: string, limit = 16) =>
    apiFetch<{ ok: boolean; threadId: string; messages: ThreadMessageItem[] }>(
      `/api/threads/${encodeURIComponent(threadId)}/messages?limit=${limit}`
    ),

  configureThread: (threadId: string, provider: string, model: string, skipSync = false) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/configure`,
      {
        method: 'POST',
        body: JSON.stringify({ provider, model, skipSync }),
      }
    ),

  setThreadLane: (threadId: string, lane: 'min' | 'max') =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/threads/${encodeURIComponent(threadId)}/lane`,
      {
        method: 'POST',
        body: JSON.stringify({ lane }),
      }
    ),

  confirmComms: (
    id: string,
    action: 'approved_sent' | 'archive' | 'request_revision',
    revisionNote?: string
  ) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/comms/${id}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ action, revisionNote }),
    }),

  mutateTracker: (id: string, mutation: { close?: boolean; dueDate?: string }) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(
      `/api/trackers/${encodeURIComponent(id)}/mutate`,
      {
        method: 'POST',
        body: JSON.stringify(mutation),
      }
    ),

  toggleRule: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),

  deleteRule: (id: string) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>(`/api/rules/${id}`, {
      method: 'DELETE',
    }),

  subscribePush: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    apiFetch<{ ok: boolean; snapshot: DashboardSnapshot }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(sub),
    }),

  testPush: () =>
    apiFetch<{ sent: number; failed: number }>('/api/push/test', {
      method: 'POST',
      body: '{}',
    }),

  transcribeAudio: async (blob: Blob) => {
    const fd = new FormData();
    fd.append('file', blob, 'voice.webm');
    return apiFetch<{ ok: boolean; text: string; durationSeconds: number; model: string }>(
      '/api/voice/transcribe',
      { method: 'POST', body: fd }
    );
  },
};

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'syncing...';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts) || ts < 946684800000) return 'syncing...';
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 0) {
    const mins = Math.round(-diffSec / 60);
    if (mins < 60) return `in ${mins}m`;
    const hrs = Math.round(mins / 60);
    if (hrs < 48) return `in ${hrs}h`;
    return `in ${Math.round(hrs / 24)}d`;
  }
  if (diffSec < 60) return 'just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function formatPktTime(iso: string | null | undefined): string {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso)) + ' PKT';
  } catch {
    return iso;
  }
}

export function pktDateOffset(days: number, nowMs = Date.now()): string {
  const pkt = new Date(nowMs + 5 * 3600 * 1000 + days * 24 * 3600 * 1000);
  return pkt.toISOString().slice(0, 10);
}

export function tomorrowPktDate(): string {
  return pktDateOffset(1);
}

export function tomorrowMorningPktIso(): string {
  // PKT is fixed UTC+5 with no DST; 04:00 UTC is 09:00 PKT.
  return `${tomorrowPktDate()}T04:00:00.000Z`;
}

export function nextMondayPktDate(): string {
  const nowMs = Date.now();
  const pkt = new Date(nowMs + 5 * 3600 * 1000);
  const dow = pkt.getUTCDay(); // 0=Sun .. 6=Sat
  const daysUntilMon = dow === 0 ? 1 : 8 - dow;
  return pktDateOffset(daysUntilMon, nowMs);
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return null;
}
