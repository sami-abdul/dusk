import crypto from 'node:crypto';
import { BRAND } from '@dusk/shared/brand';
import { getConnectorCatalogEntry } from './catalog.js';
import type { ConnectorSendPolicy } from './types.js';

const DEFAULT_CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const MAX_PENDING_CONFIRMATIONS = 256;

export class ConfirmationRequiredError extends Error {
  readonly statusCode = 403;
  constructor(
    readonly code: 'CONFIRMATION_REQUIRED' | 'SEND_NOT_PERMITTED',
    readonly connectorId: string,
    readonly sendPolicy: ConnectorSendPolicy | null,
    message: string
  ) {
    super(message);
    this.name = 'ConfirmationRequiredError';
  }

  toResponseBody(): Record<string, unknown> {
    return {
      error: this.message,
      code: this.code,
      connectorId: this.connectorId,
      sendPolicy: this.sendPolicy,
      confirmationRequired: true,
    };
  }
}

/** The connector has no working linked account, so there is nothing to send through. */
export class ConnectorNotLinkedError extends Error {
  readonly statusCode = 409;
  readonly code = 'CONNECTOR_NOT_LINKED';
  constructor(
    readonly connectorId: string,
    message: string
  ) {
    super(message);
    this.name = 'ConnectorNotLinkedError';
  }

  toResponseBody(): Record<string, unknown> {
    return { error: this.message, code: this.code, connectorId: this.connectorId };
  }
}

/** Whether a connector has a real linked account right now, and which one. */
export interface LinkedAccountState {
  linked: boolean;
  /** Names the account, so a confirmation made for one account never sends through another. */
  account: string | null;
  /** The connector's disconnect generation. A reconnect starts a new one. */
  generation: number;
  /** Why it is not linked, in words for the operator. */
  reason?: string;
}

export interface OutboundSendPayload {
  /** Identifies a single inbound event, including its account and thread. */
  commsId?: string;
  connectorId: string;
  recipient: string;
  subject?: string;
  body: string;
}

export interface OutboundSendRequest extends OutboundSendPayload {
  /** Must be explicitly `true` from an interactive human confirmation gesture: a slide, or a press on Send for words the person typed. */
  humanConfirmed?: boolean;
  /** Short-lived, single-use token issued by `issueConfirmationToken` for this exact payload. */
  confirmationToken?: string;
  /** Unconditionally rejected if true. */
  automated?: boolean;
  /** Unconditionally rejected if true. */
  background?: boolean;
  /**
   * Must be exactly `'human'`. A missing initiator is refused like `'agent'`, `'scheduler'` or
   * `'background'`.
   */
  initiator?: 'human' | 'agent' | 'scheduler' | 'background' | string;
}

interface PendingConfirmationRecord {
  token: string;
  connectorId: string;
  payloadHash: string;
  expiresAtMs: number;
  /** The linked account and generation the operator confirmed for, when the guard knows them. */
  account: string | null;
  generation: number | null;
}

/**
 * Hashes the message exactly as it will go out. Nothing is trimmed or lower-cased, so a token
 * confirms one recipient, subject and body and no variant of them.
 */
export function computeOutboundPayloadHash(payload: OutboundSendPayload): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        'outbound-send-v2',
        payload.connectorId,
        payload.recipient,
        payload.subject ?? null,
        payload.body,
        payload.commsId ?? null,
      ])
    )
    .digest('hex');
}

/**
 * Hard policy guard enforcing Dusk's non-negotiable invariant:
 * ZERO unattended or background external outbound sends.
 *
 * Every outbound send via a Comms connector MUST:
 * 1. Target a connector whose policy is `confirm_before_send` (read-only connectors can never send).
 * 2. Originate from an explicit human action (`initiator: 'human'`, `automated !== true`, `background !== true`).
 * 3. Present a valid, unexpired, single-use confirmation token cryptographically bound to the exact
 *    `connectorId + recipient + subject + body`.
 */
export class OutboundSendGuard {
  private readonly tokens = new Map<string, PendingConfirmationRecord>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly linkedAccount?: (connectorId: string, commsId?: string) => LinkedAccountState;

  constructor(opts?: {
    ttlMs?: number;
    now?: () => number;
    /** Reports the connector's linked account. Without it the guard checks the message only. */
    linkedAccount?: (connectorId: string, commsId?: string) => LinkedAccountState;
  }) {
    this.ttlMs = opts?.ttlMs ?? DEFAULT_CONFIRMATION_TTL_MS;
    this.now = opts?.now ?? (() => Date.now());
    this.linkedAccount = opts?.linkedAccount;
  }

  private requireLinked(connectorId: string, name: string, commsId?: string): LinkedAccountState | null {
    if (!this.linkedAccount) return null;
    const link = this.linkedAccount(connectorId, commsId);
    if (!link.linked) {
      throw new ConnectorNotLinkedError(
        connectorId,
        link.reason ?? `${name} has no linked account, so nothing can be sent through it. Connect it first.`
      );
    }
    return link;
  }

  private pruneExpired(): void {
    const current = this.now();
    for (const [key, rec] of this.tokens.entries()) {
      if (rec.expiresAtMs <= current) {
        this.tokens.delete(key);
      }
    }
  }

  issueConfirmationToken(payload: OutboundSendPayload): {
    confirmationToken: string;
    payloadHash: string;
    expiresAt: string;
  } {
    const entry = getConnectorCatalogEntry(payload.connectorId);
    if (!entry) {
      throw new ConfirmationRequiredError(
        'SEND_NOT_PERMITTED',
        payload.connectorId,
        null,
        `Unknown connector "${payload.connectorId}" cannot perform outbound sends.`
      );
    }
    if (entry.sendPolicy !== 'confirm_before_send') {
      throw new ConfirmationRequiredError(
        'SEND_NOT_PERMITTED',
        entry.id,
        entry.sendPolicy,
        `${entry.name} is strictly read-only and cannot send outbound messages.`
      );
    }
    if (!payload.recipient.trim() || !payload.body.trim()) {
      throw new ConfirmationRequiredError(
        'CONFIRMATION_REQUIRED',
        entry.id,
        entry.sendPolicy,
        'Outbound confirmation requires a non-empty recipient and message body.'
      );
    }

    const link = this.requireLinked(entry.id, entry.name, payload.commsId);

    this.pruneExpired();
    if (this.tokens.size >= MAX_PENDING_CONFIRMATIONS) {
      const oldest = this.tokens.keys().next().value;
      if (oldest) this.tokens.delete(oldest);
    }

    const token = `hconf_${crypto.randomBytes(24).toString('base64url')}`;
    const payloadHash = computeOutboundPayloadHash(payload);
    const expiresAtMs = this.now() + this.ttlMs;
    this.tokens.set(token, {
      token,
      connectorId: entry.id,
      payloadHash,
      expiresAtMs,
      account: link?.account ?? null,
      generation: link?.generation ?? null,
    });

    return {
      confirmationToken: token,
      payloadHash,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  assertHumanConfirmedSend(req: OutboundSendRequest): {
    ok: true;
    connectorId: string;
    payloadHash: string;
    confirmedAt: string;
  } {
    const entry = getConnectorCatalogEntry(req.connectorId);
    if (!entry) {
      throw new ConfirmationRequiredError(
        'SEND_NOT_PERMITTED',
        req.connectorId,
        null,
        `Unknown connector "${req.connectorId}" cannot send outbound messages.`
      );
    }

    if (entry.sendPolicy === 'read_only') {
      throw new ConfirmationRequiredError(
        'SEND_NOT_PERMITTED',
        entry.id,
        entry.sendPolicy,
        `${entry.name} is a read-only connector and cannot perform external sends.`
      );
    }

    if (req.automated === true || req.background === true || req.initiator !== 'human') {
      throw new ConfirmationRequiredError(
        'CONFIRMATION_REQUIRED',
        entry.id,
        entry.sendPolicy,
        `Blocked unattended send via ${entry.name}: ${BRAND.name} forbids automated or background outbound sends. Explicit human confirmation is required.`
      );
    }

    if (req.humanConfirmed !== true || !req.confirmationToken?.trim()) {
      throw new ConfirmationRequiredError(
        'CONFIRMATION_REQUIRED',
        entry.id,
        entry.sendPolicy,
        `Explicit human confirmation is required before sending via ${entry.name}.`
      );
    }

    const tokenKey = req.confirmationToken.trim();
    const record = this.tokens.get(tokenKey);
    // Consume immediately (single-use)
    this.tokens.delete(tokenKey);

    const nowMs = this.now();
    if (!record || record.expiresAtMs <= nowMs) {
      throw new ConfirmationRequiredError(
        'CONFIRMATION_REQUIRED',
        entry.id,
        entry.sendPolicy,
        `Human confirmation token for ${entry.name} is invalid, expired, or already used.`
      );
    }

    const expectedHash = computeOutboundPayloadHash(req);
    if (record.connectorId !== entry.id || record.payloadHash !== expectedHash) {
      throw new ConfirmationRequiredError(
        'CONFIRMATION_REQUIRED',
        entry.id,
        entry.sendPolicy,
        `Human confirmation token does not match the outbound message payload for ${entry.name}.`
      );
    }

    const link = this.requireLinked(entry.id, entry.name, req.commsId);
    if (link && (record.account !== link.account || record.generation !== link.generation)) {
      throw new ConfirmationRequiredError(
        'CONFIRMATION_REQUIRED',
        entry.id,
        entry.sendPolicy,
        `${entry.name} is now linked to a different session than the one you confirmed for. Confirm the message again.`
      );
    }

    return {
      ok: true,
      connectorId: entry.id,
      payloadHash: expectedHash,
      confirmedAt: new Date(nowMs).toISOString(),
    };
  }
}
