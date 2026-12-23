/**
 * The `code` of a 409 that asks before a draft goes to T3: something came after the draft in its
 * thread. Nothing was sent. The client may repeat the request with `sendAnyway` set to
 * `laterActivity.messageId`, and the server sends only while that is still the newest such message.
 */
export const LATER_ACTIVITY_CODE = 'later_activity';

/** What came after a draft: the operator wrote, a newer draft for the same person and channel, or the agent finished. */
export interface DraftLaterActivity {
  reason: 'user' | 'draft' | 'done';
  messageId: string;
  /** A short plain excerpt: the operator's words, or the newer draft's first line. Null for `done`. */
  excerpt: string | null;
  at: string | null;
  /** For `draft`: the person and channel the newer draft is for. */
  contact?: string;
  channel?: string;
}

/** Reads a `laterActivity` value from an answer, or null when it is not one. */
export function readDraftLaterActivity(value: unknown): DraftLaterActivity | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.reason !== 'user' && v.reason !== 'draft' && v.reason !== 'done') return null;
  if (typeof v.messageId !== 'string' || !v.messageId) return null;
  const text = (x: unknown) => (typeof x === 'string' ? x : null);
  return {
    reason: v.reason,
    messageId: v.messageId,
    excerpt: text(v.excerpt),
    at: text(v.at),
    ...(typeof v.contact === 'string' ? { contact: v.contact } : {}),
    ...(typeof v.channel === 'string' ? { channel: v.channel } : {}),
  };
}

/** What `GET /api/comms/:id/later-activity` answers: the check a confirm makes, without sending. */
export interface DraftCheckAnswer {
  /**
   * `clear`: a confirm would go out. `later`: a confirm would ask about `laterActivity`. `gone`: T3 no
   * longer holds the draft as written. `sent`: the agent already knows that it was sent. `unknown`:
   * T3 could not be read, or nobody knows yet whether an earlier confirm arrived.
   */
  state: 'clear' | 'later' | 'gone' | 'sent' | 'unknown';
  laterActivity: DraftLaterActivity | null;
}

/** Reads a `DraftCheckAnswer`, or null when the value is not one. */
export function readDraftCheckAnswer(value: unknown): DraftCheckAnswer | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { state, laterActivity } = value as Record<string, unknown>;
  if (state === 'later') {
    const later = readDraftLaterActivity(laterActivity);
    return later && { state, laterActivity: later };
  }
  return state === 'clear' || state === 'gone' || state === 'sent' || state === 'unknown'
    ? { state, laterActivity: null }
    : null;
}
