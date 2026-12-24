import { isOnItsWay } from '@dusk/shared/sorting';
import { asClosed } from '../connectors/closed.js';
import type { ConnectorRouteDeps } from '../connectors/routes.js';
import type { OutboundSendPayload } from '../connectors/send-guard.js';
import type { Store } from '../db.js';
import type { CommsItem } from '../types.js';
import { fetchLinkedHttp } from './feed.js';
import { messageServices, refused } from './messages.js';
import type { LinkedHttp } from './types.js';

export type ReplyRequest = OutboundSendPayload & { commsId: string };
/** A conversation in a linked account that a reply can go to. */
export type Answerable = CommsItem & { linkedReply: NonNullable<CommsItem['linkedReply']>; sourceMessageId: string; conversationKey: string };
/** Why nothing went out, in words for the person. */
export interface Refusal { status: number; error: string }

const changed: Refusal = { status: 409, error: 'This conversation changed. Open the latest message and review your reply again.' };
const relinked: Refusal = { status: 409, error: 'The account was disconnected or connected again. Look at your reply once more.' };
/** The service may have the reply. Everything else says that it does not. */
export const unknown: Refusal = { status: 502, error: 'Could not confirm delivery. Check the conversation before trying again.' };
const escapeText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Hands replies to the linked accounts. Each has a confirmation for this exact message and session, which the guard has consumed. */
export function createReplyDelivery(
  store: Store,
  runtime: Pick<ConnectorRouteDeps, 'tokenStore' | 'connectorStore' | 'healthMonitor'>,
  http: LinkedHttp = fetchLinkedHttp
) {
  const pending = new Set<string>();

  /** The key of the account that a conversation came from, or why it cannot reply. */
  const keyOf = ({ connectorId: id, generation }: Answerable['linkedReply']): string | Refusal => {
    if (generation !== runtime.connectorStore.getGeneration(id)) return relinked;
    const token = runtime.tokenStore.getToken(id);
    if (!token?.accessToken) return relinked;
    const scope = id === 'slack' ? 'chat:write' : id === 'missive' ? 'drafts:write' : 'Mail.ReadWrite';
    if (token.authMode === 'oauth_pkce' && !token.scopes.some(value => value.toLowerCase() === scope.toLowerCase())) {
      return { status: 403, error: 'Reconnect this account with permission to reply.' };
    }
    return token.accessToken;
  };

  /** The conversation that takes this reply, as it is now, or why it does not take it. */
  const accept = (request: ReplyRequest): Answerable | Refusal => {
    const item = store.getCommsById(request.commsId);
    const target = item?.linkedReply;
    if (!target || target.draftSaved || !item?.sourceMessageId || !item.conversationKey || item.state !== 'needs_reply' ||
        target.connectorId !== request.connectorId || target.recipient !== request.recipient ||
        target.subject !== request.subject || pending.has(item.id) || isOnItsWay(target.outgoing)) return changed;
    const key = keyOf(target);
    if (typeof key !== 'string') return key;
    if (target.connectorId === 'slack' && request.body.length > 4000) {
      return { status: 400, error: 'Keep Slack replies under 4,001 characters.' };
    }
    return item as Answerable;
  };

  /** Hands it over once, and never again. `arrived` stores that the service has it. */
  const hand = async (item: Answerable, text: string, arrived: () => void): Promise<Refusal | null> => {
    const target = item.linkedReply;
    const id = target.connectorId;
    let key: string | Refusal;
    try {
      key = keyOf(target);
    } catch (err) {
      // The saved sign-ins can close after the press. Nothing has left yet
      const { statusCode: status, message: error } = asClosed(err);
      return { status, error };
    }
    if (typeof key !== 'string') return key;
    const path = id === 'slack' ? 'chat.postMessage' : id === 'missive' ? 'drafts'
      : `messages/${encodeURIComponent(item.sourceMessageId)}/createReply`;
    const body = id === 'slack' ? {
      channel: item.conversationKey, thread_ts: target.slackThreadTs ?? item.sourceMessageId, text: escapeText(text),
      mrkdwn: false, unfurl_links: false, unfurl_media: false, parse: 'none',
    } : id === 'missive' ? {
      drafts: {
        conversation: item.conversationKey, subject: target.subject, to_fields: [{ address: target.recipient }],
        ...(target.from ? { from_field: { address: target.from } } : {}),
        body: '<div style="white-space:pre-wrap">' + escapeText(text).replaceAll('\n', '<br>') + '</div>',
        send: true, quote_previous_message: false, add_default_signature: false,
      },
    } : {
      message: {
        body: { contentType: 'Text', content: text },
        toRecipients: [{ emailAddress: { address: target.recipient } }],
      },
    };
    pending.add(item.id);
    try {
      const res = await http({
        method: 'POST', url: messageServices[id] + path, body: JSON.stringify(body),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      });
      if (refused(id, res)) {
        if (target.generation === runtime.connectorStore.getGeneration(id)) runtime.healthMonitor.fileRecoveryAlert(id, 'token_revoked');
        return { status: 409, error: 'Sign in again to reply. Nothing went out.' };
      }
      const answer = res.body as { ok?: boolean; isDraft?: boolean; error?: string } | null;
      if (res.status === 403) return { status: 403, error: 'This account cannot reply to that message.' };
      if (answer?.error === 'missing_scope') return { status: 403, error: 'Reconnect this account with permission to reply.' };
      if (res.status < 200 || res.status >= 300 || answer?.error ||
          (id === 'slack' && answer?.ok !== true) || (id === 'outlook-zoho' && answer?.isDraft !== true)) return unknown;
      store.transaction(arrived);
      return null;
    } catch {
      // Delivery might have succeeded. Never retry here or forward a provider's error body.
      return unknown;
    } finally {
      pending.delete(item.id);
    }
  };

  /** Hands a reply over at once. Outlook only saves it as a draft. */
  const deliver = async (request: ReplyRequest) => {
    const item = accept(request);
    if ('error' in item) return item;
    const draftSaved = item.linkedReply.connectorId === 'outlook-zoho';
    const refusal = await hand(item, request.body, () => {
      if (draftSaved) store.markOutlookDraftSaved(item.id);
      else store.markReplySent(item.id, request.body);
    });
    return refusal ?? { sent: !draftSaved, draftSaved };
  };

  return { accept, hand, deliver };
}
