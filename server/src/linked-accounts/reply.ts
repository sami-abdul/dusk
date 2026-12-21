import type { ConnectorRouteDeps } from '../connectors/routes.js';
import type { OutboundSendPayload } from '../connectors/send-guard.js';
import type { Store } from '../db.js';
import { fetchLinkedHttp } from './feed.js';
import { messageServices, refused } from './messages.js';
import type { LinkedHttp } from './types.js';

export function closeLinkedCard(store: Store, id: string) {
  const card = store.getCardByFingerprint(id);
  if (card && (card.status === 'open' || card.status === 'snoozed')) {
    store.updateCardStatus(card.id, 'done', { resolutionNote: 'comms_closed' });
  }
}

const changed = { status: 409, error: 'This conversation changed. Open the latest message and review your reply again.' };
const unknown = { status: 502, error: 'Could not confirm delivery. Check the conversation before trying again.' };
const escapeText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Called only after the guard consumes a confirmation for this exact message and linked session. */
export function createReplyDelivery(
  store: Store,
  runtime: Pick<ConnectorRouteDeps, 'tokenStore' | 'connectorStore' | 'healthMonitor'>,
  http: LinkedHttp = fetchLinkedHttp
) {
  const pending = new Set<string>();
  return async (request: OutboundSendPayload & { commsId: string }) => {
    const item = store.getCommsById(request.commsId);
    const target = item?.linkedReply;
    if (!target || !item?.sourceMessageId || !item.conversationKey || item.state !== 'needs_reply' ||
        target.connectorId !== request.connectorId || target.recipient !== request.recipient ||
        target.subject !== request.subject || pending.has(item.id)) return changed;
    const id = target.connectorId;
    const current = () => target.generation === runtime.connectorStore.getGeneration(id);
    const token = runtime.tokenStore.getToken(id);
    if (!current() || !token?.accessToken) return changed;
    const scope = id === 'slack' ? 'chat:write' : id === 'missive' ? 'drafts:write' : 'Mail.ReadWrite';
    if (token.authMode === 'oauth_pkce' && !token.scopes.includes(scope)) {
      return { status: 403, error: 'Reconnect this account with permission to reply.' };
    }
    if (id === 'slack' && request.body.length > 4000) {
      return { status: 400, error: 'Keep Slack replies under 4,001 characters.' };
    }
    const path = id === 'slack' ? 'chat.postMessage' : id === 'missive' ? 'drafts'
      : `messages/${encodeURIComponent(item.sourceMessageId)}/createReply`;
    const body = id === 'slack' ? {
      channel: item.conversationKey, thread_ts: item.sourceMessageId, text: escapeText(request.body),
      mrkdwn: false, unfurl_links: false, unfurl_media: false, parse: 'none',
    } : id === 'missive' ? {
      drafts: {
        conversation: item.conversationKey, subject: target.subject, to_fields: [{ address: target.recipient }],
        ...(target.from ? { from_field: { address: target.from } } : {}),
        body: '<div style="white-space:pre-wrap">' + escapeText(request.body).replaceAll('\n', '<br>') + '</div>',
        send: true, quote_previous_message: false, add_default_signature: false,
      },
    } : {
      message: {
        body: { contentType: 'Text', content: request.body },
        toRecipients: [{ emailAddress: { address: target.recipient } }],
      },
    };
    pending.add(item.id);
    try {
      const res = await http({
        method: 'POST', url: messageServices[id] + path, body: JSON.stringify(body),
        headers: { Authorization: `Bearer ${token.accessToken}`, 'Content-Type': 'application/json' },
      });
      if (refused(id, res)) {
        if (current()) runtime.healthMonitor.fileRecoveryAlert(id, 'token_revoked');
        return { status: 409, error: 'Sign in again to reply. Nothing went out.' };
      }
      const answer = res.body as { ok?: boolean; isDraft?: boolean; error?: string } | null;
      if (answer?.error === 'missing_scope') return { status: 403, error: 'Reconnect this account with permission to reply.' };
      if (res.status < 200 || res.status >= 300 || answer?.error ||
          (id === 'slack' && answer?.ok !== true) || (id === 'outlook-zoho' && answer?.isDraft !== true)) return unknown;
      store.transaction(() => {
        store.updateCommsState(item.id, 'archived');
        closeLinkedCard(store, item.id);
      });
      return { sent: id !== 'outlook-zoho', draftSaved: id === 'outlook-zoho' };
    } catch {
      // Delivery might have succeeded. Never retry here or forward a provider's error body.
      return unknown;
    } finally {
      pending.delete(item.id);
    }
  };
}
