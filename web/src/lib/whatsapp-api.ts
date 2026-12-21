import type { WhatsAppChatsResponse, WhatsAppSelection, WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { apiFetch } from './api';

export const whatsappApi = {
  status: () => apiFetch<WhatsAppStatusResponse>('/api/whatsapp'),
  connect: () => apiFetch<WhatsAppStatusResponse>('/api/whatsapp/connect', { method: 'POST', body: '{}' }),
  chats: () => apiFetch<WhatsAppChatsResponse>('/api/whatsapp/chats'),
  saveSelection: (selection: WhatsAppSelection) =>
    apiFetch<WhatsAppStatusResponse>('/api/whatsapp/selection', {
      method: 'PUT',
      body: JSON.stringify(selection),
    }),
  disconnect: () => apiFetch<WhatsAppStatusResponse>('/api/whatsapp/disconnect', { method: 'POST', body: '{}' }),
};

export type WhatsAppApi = typeof whatsappApi;
