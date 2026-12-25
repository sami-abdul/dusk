import { apiFetch } from './api';
import type { MaintenanceChat, MaintenanceNew, MaintenanceSay, MaintenanceStop, MaintenanceUndo, RememberedAnswer, RememberedNew, RememberedSentence } from './types';

const base = '/api/maintenance';
const at = (...parts: string[]) => [base, ...parts.map(encodeURIComponent)].join('/');
/** Longer than a slow network takes. Nothing here waits for the plan: what it answers comes live. */
const WITHIN_MS = 20_000;

/** A UUID v4 made on this device. Works on plain http too, where `crypto.randomUUID` is missing. */
export function newMaintenanceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function whole(answer: MaintenanceChat): MaintenanceChat {
  if (!Array.isArray(answer?.messages) || !Array.isArray(answer.examples) || !answer.plan || typeof answer.revision !== 'number') {
    throw new Error('Incomplete answer from the server');
  }
  return answer;
}

const ask = async (url: string, method = 'GET', body?: object): Promise<MaintenanceChat> =>
  whole(await apiFetch<MaintenanceChat>(url, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(WITHIN_MS) }));

/** The conversation with the maintenance agent. Each request answers with the whole of it as it is afterwards. */
export const maintenanceApi = {
  read: () => ask(base),
  say: (words: MaintenanceSay) => ask(at('say'), 'POST', words),
  /** Calls off an answer that is still being read. What it did before stays. */
  stop: (answer: string) => ask(at('stop'), 'POST', { answer } satisfies MaintenanceStop),
  /** Takes things back that an answer did. Each says afterwards how that went. */
  undo: (answer: string, changes: string[]) => ask(at('undo'), 'POST', { answer, changes } satisfies MaintenanceUndo),
  /** Empties the conversation. It names the one that is meant, so two devices do not empty two. */
  startOver: (chat: string) => ask(at('new'), 'POST', { chat } satisfies MaintenanceNew),
};

const list = async (url: string, method = 'GET', body?: object): Promise<RememberedSentence[]> => {
  const { sentences } = await apiFetch<RememberedAnswer>(url, {
    method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(WITHIN_MS),
  });
  if (!Array.isArray(sentences)) throw new Error('Incomplete answer from the server');
  return sentences;
};

/** What the agent keeps of what the person said about their work. Each request answers with all of it. */
export const rememberedApi = {
  read: () => list(at('remembered')),
  change: (id: string, text: string) => list(at('remembered', id), 'PUT', { text }),
  remove: (id: string) => list(at('remembered', id), 'DELETE'),
  /** Brings one back that was removed, under the ID that it had. */
  restore: ({ id, text }: RememberedNew) => list(at('remembered'), 'POST', { id, text } satisfies RememberedNew),
};
