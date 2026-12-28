import { isOnItsWay } from '@dusk/shared/sorting';
import { asClosed } from '../connectors/closed.js';
import type { ConnectorRouteDeps } from '../connectors/routes.js';
import type { OutboundSendPayload } from '../connectors/send-guard.js';
import type { Store } from '../db.js';
import type { CommsItem } from '../types.js';
import { fetchLinkedHttp } from './feed.js';
import { messageServices, refused } from './messages.js';
import type { LinkedHttp } from './types.js';
import { sendZohoReply } from './zoho-reply.js';

/** `replaces`: the reply that came back, which the person has seen. */
export type ReplyRequest = OutboundSendPayload & { commsId: string; replaces?: string };
/** A conversation in a linked account that a reply can go to. */
export type Answerable = CommsItem & { linkedReply: NonNullable<CommsItem['linkedReply']>; sourceMessageId: string; conversationKey: string };
/** Why nothing went out, in words for the person. */
export interface Refusal { status: number; error: string }

export const changed: Refusal = { status: 409, error: 'This conversation changed. Open the latest message and review your reply again.' };
export const relinked: Refusal = { status: 409, error: 'The account was disconnected or connected again. Look at your reply once more.' };
const cameBack: Refusal = { status: 409, error: 'Your reply before this one did not go out. Look at it first, so that you do not lose its words.' };
const unsettled = (channel: string): Refusal =>
  ({ status: 409, error: `Your last reply may have arrived. Look in ${channel} first, then say here whether it did.` });
/** The service may have the reply. Everything else says that it does not. */
export const unknown: Refusal = { status: 502, error: 'Could not confirm delivery. Check the conversation before trying again.' };
export const alsoAnswered = (channel: string): Refusal => ({ status: 409, error: `It was answered or closed in ${channel} meanwhile.` });
/** How far the account's clock and this one may differ. */
const CLOCK_SLACK_MS = 2 * 60_000;
/** What one answer settles: in Slack a thread, elsewhere the whole conversation. */
const talkOf = ({ linkedReply, sourceMessageId }: CommsItem) =>
  (linkedReply?.connectorId === 'slack' ? linkedReply.slackThreadTs ?? sourceMessageId : null);
const escapeText = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** Hands replies to the linked accounts. Each has a confirmation for this exact message and session, which the guard has consumed. */
export function createReplyDelivery(
  store: Store,
  runtime: Pick<ConnectorRouteDeps, 'tokenStore' | 'connectorStore' | 'healthMonitor' | 'linkedAccount'> & Partial<Pick<ConnectorRouteDeps, 'zoho'>>,
  http: LinkedHttp = fetchLinkedHttp
) {
  const pending = new Set<string>();

  /** The key of the account that a conversation came from, or why it cannot reply now. */
  const keyOf = ({ id: commsId, linkedReply: { connectorId: id, generation } }: Answerable): string | Refusal => {
    try {
      if (generation !== runtime.connectorStore.getGeneration(id)) return relinked;
      const { linked, reason } = runtime.linkedAccount(id, commsId);
      if (!linked) return reason ? { status: 409, error: reason } : relinked;
      // Its session is renewed and used by `connectors/zoho`.
      if (id === 'zoho-mail') return '';
      const token = runtime.tokenStore.getToken(id);
      if (!token?.accessToken) return relinked;
      const scope = id === 'slack' ? 'chat:write' : id === 'missive' ? 'drafts:write' : 'Mail.ReadWrite';
      if (token.authMode === 'oauth_pkce' && !token.scopes.some(value => value.toLowerCase() === scope.toLowerCase())) {
        return { status: 403, error: 'Reconnect this account with permission to reply.' };
      }
      return token.accessToken;
    } catch (err) {
      const { statusCode: status, message: error } = asClosed(err);
      return { status, error };
    }
  };

  /**
   * Whether somebody answered or closed it in the account itself. The account lists a message as little once a reply
   * from here to another message of the same talk is there, or when they wrote again or changed what they wrote. None
   * of that answers for the person.
   */
  const isAnsweredThere = (item: Answerable): boolean => {
    if (store.getCommsById(item.id)?.state !== 'waiting') return false;
    const since = Date.parse(item.lastInboundAt ?? item.createdAt) - CLOCK_SLACK_MS;
    return !store.commsInLinkedConversation(item.linkedReply.connectorId, item.conversationKey).some((other) => {
      if (other.id === item.id || talkOf(other) !== talkOf(item)) return false;
      const { outgoing, answer } = other.linkedReply ?? {};
      const times = [answer?.at, outgoing?.state === 'unsure' || outgoing?.state === 'sent' ? outgoing.goesAt : undefined];
      return other.state === 'needs_reply' || times.some((left) => left !== undefined && Date.parse(left) >= since);
    });
  };

  /** Why a reply that was taken a moment ago does not leave any more, or null. */
  const heldBack = (item: Answerable): Refusal | null => {
    const key = keyOf(item);
    if (typeof key !== 'string') return key;
    return isAnsweredThere(item) ? alsoAnswered(item.channel) : null;
  };

  /** The conversation that takes this reply, as it is now, or why it does not take it. */
  const accept = (request: ReplyRequest): Answerable | Refusal => {
    const item = store.getCommsById(request.commsId);
    const target = item?.linkedReply;
    if (!target || target.draftSaved || !item?.sourceMessageId || !item.conversationKey || item.state !== 'needs_reply' ||
        target.connectorId !== request.connectorId || target.recipient !== request.recipient ||
        target.subject !== request.subject || pending.has(item.id) || isOnItsWay(target.outgoing)) return changed;
    // Until the person has looked, a second one could say the same twice.
    if (target.outgoing?.state === 'unsure') return unsettled(item.channel);
    if (target.outgoing?.state === 'back' && target.outgoing.id !== request.replaces) return cameBack;
    const key = keyOf(item as Answerable);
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
    const key = keyOf(item);
    if (typeof key !== 'string') return key;
    const html = `<div style="white-space:pre-wrap">${escapeText(text).replaceAll('\n', '<br>')}</div>`;
    if (id === 'zoho-mail') {
      if (!runtime.zoho) return relinked;
      pending.add(item.id);
      try {
        const refusal = await sendZohoReply(runtime.zoho, item, () => store.listLinkedMails(id), html);
        if (!refusal) store.transaction(arrived);
        return refusal;
      } catch {
        // As below: it may have gone out.
        return unknown;
      } finally {
        pending.delete(item.id);
      }
    }
    const path = id === 'slack' ? 'chat.postMessage' : id === 'missive' ? 'drafts'
      : `messages/${encodeURIComponent(item.sourceMessageId)}/createReply`;
    const body = id === 'slack' ? {
      channel: item.conversationKey, thread_ts: target.slackThreadTs ?? item.sourceMessageId, text: escapeText(text),
      mrkdwn: false, unfurl_links: false, unfurl_media: false, parse: 'none',
    } : id === 'missive' ? {
      drafts: {
        conversation: item.conversationKey, subject: target.subject, to_fields: [{ address: target.recipient }],
        ...(target.from ? { from_field: { address: target.from } } : {}),
        body: html,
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

  return { accept, heldBack, hand, deliver };
}
