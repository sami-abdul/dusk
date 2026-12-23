import type { WhatsAppChatsResponse, WhatsAppSelection, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { apiFetch } from './api';

/** The page looks again by itself, so one answer that never comes must not hold it up. */
const LOOK_TIMEOUT_MS = 10_000;

export const whatsappApi = {
  status: () => apiFetch<WhatsAppStatusResponse>('/api/whatsapp', { signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) }),
  connect: () => apiFetch<WhatsAppStatusResponse>('/api/whatsapp/connect', { method: 'POST', body: '{}' }),
  /** `now`: the person pressed for this look, so the chats file is opened even right after a refusal. */
  chats: (now = false) =>
    apiFetch<WhatsAppChatsResponse>(`/api/whatsapp/chats${now ? '?now=1' : ''}`, { signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) }),
  saveSelection: (selection: WhatsAppSelection) =>
    apiFetch<WhatsAppStatusResponse>('/api/whatsapp/selection', {
      method: 'PUT',
      body: JSON.stringify(selection),
    }),
  disconnect: () => apiFetch<WhatsAppStatusResponse>('/api/whatsapp/disconnect', { method: 'POST', body: '{}' }),
};

export type WhatsAppApi = typeof whatsappApi;
