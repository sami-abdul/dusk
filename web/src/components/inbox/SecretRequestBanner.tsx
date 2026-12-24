import { useCallback, useState } from 'react';
import { Check, Copy, ExternalLink, Lock, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ToneBadge } from '@/components/ToneBadge';
import { formatRelativeTime, safeHttpUrl } from '@/lib/api';
import type { T3ApprovalRequest, T3RuntimeRequest, T3SecretRequest } from '@/lib/pr11-types';

/**
 * Validates a T3 deep-link: accepts `https:`, `http:`, and `t3-thread:` URLs only.
 * Rejects `javascript:`, `data:`, and malformed URLs.
 */
export function safeT3Link(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' ||
      parsed.protocol === 'http:' ||
      parsed.protocol === 't3-thread:'
    ) {
      return parsed.toString();
    }
  } catch {
    // invalid URL
  }
  return null;
}

/**
 * Safely parses `card.metadata.t3RuntimeRequest` into a strongly typed `T3RuntimeRequest`: a secret or an
 * approval. A question of the agent is in `metadata.t3Question`.
 */
export function parseT3RuntimeRequest(
  metadata: Record<string, unknown> | null | undefined
): T3RuntimeRequest | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const raw = metadata.t3RuntimeRequest;
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawKind = (typeof obj.kind === 'string' ? obj.kind : typeof obj.type === 'string' ? obj.type : '')
    .trim()
    .toLowerCase();

  if (rawKind === 'secret_request' || rawKind === 'secret') {
    const title =
      typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim()
        : typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim()
          : typeof obj.secretName === 'string' && obj.secretName.trim()
            ? `Sign-in required for ${obj.secretName.trim()}`
            : 'Secure sign-in required';
    return {
      kind: 'secret_request',
      id: typeof obj.id === 'string' ? obj.id : typeof obj.turnItemId === 'string' ? obj.turnItemId : undefined,
      requestId: typeof obj.requestId === 'string' && obj.requestId.trim() ? obj.requestId.trim() : undefined,
      title,
      reason: typeof obj.reason === 'string' ? obj.reason : typeof obj.message === 'string' ? obj.message : null,
      url:
        typeof obj.url === 'string'
          ? obj.url
          : typeof obj.signInUrl === 'string'
            ? obj.signInUrl
            : typeof obj.verificationUri === 'string'
              ? obj.verificationUri
              : null,
      urlLabel: typeof obj.urlLabel === 'string' ? obj.urlLabel : null,
      deviceCode:
        typeof obj.deviceCode === 'string'
          ? obj.deviceCode
          : typeof obj.userCode === 'string'
            ? obj.userCode
            : null,
      expiresAt: typeof obj.expiresAt === 'string' ? obj.expiresAt : null,
      t3Url: typeof obj.t3Url === 'string' ? obj.t3Url : null,
      secretName: typeof obj.secretName === 'string' ? obj.secretName : null,
    } satisfies T3SecretRequest;
  }

  if (rawKind === 'approval_request' || rawKind === 'approval') {
    const title =
      typeof obj.title === 'string' && obj.title.trim()
        ? obj.title.trim()
        : typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim()
          : typeof obj.requestKind === 'string' && obj.requestKind.trim()
            ? `Approval required (${obj.requestKind.trim()})`
            : 'Approval required';
    const detail =
      typeof obj.detail === 'string' && obj.detail.trim()
        ? obj.detail.trim()
        : typeof obj.prompt === 'string' && obj.prompt.trim()
          ? obj.prompt.trim()
          : null;
    const fallbackId =
      typeof obj.id === 'string' ? obj.id : typeof obj.turnItemId === 'string' ? obj.turnItemId : undefined;
    return {
      kind: 'approval_request',
      id: fallbackId,
      requestId:
        typeof obj.requestId === 'string' && obj.requestId.trim() ? obj.requestId.trim() : fallbackId,
      title,
      reason: typeof obj.reason === 'string' ? obj.reason : null,
      command: typeof obj.command === 'string' ? obj.command : null,
      detail,
      t3Url: typeof obj.t3Url === 'string' ? obj.t3Url : null,
    } satisfies T3ApprovalRequest;
  }

  return null;
}

export interface SecretRequestBannerProps {
  request: T3RuntimeRequest;
  /** Fallback link to the thread in T3 (`card.threadLink`). */
  threadLink?: string | null;
}

function SecretRequestCard({
  request,
  threadLink,
}: {
  request: T3SecretRequest;
  threadLink?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const signInUrl = safeHttpUrl(request.url);
  const t3OpenUrl = safeT3Link(request.t3Url ?? threadLink);

  const copyCode = useCallback(async () => {
    if (!request.deviceCode) return;
    try {
      await navigator.clipboard.writeText(request.deviceCode);
      setCopyFailed(false);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  }, [request.deviceCode]);

  return (
    <section
      data-runtime-request="secret_request"
      aria-label={request.title}
      className="rounded-2xl border border-[var(--u-high-edge)] bg-[var(--surface-raised)] p-3.5 shadow-[0_1px_2px_rgb(17_25_48/0.04)] dark:shadow-none"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-[var(--u-high-soft)] text-[var(--u-high-ink)]">
          <Lock className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              className="text-[13.5px] leading-[19px] text-[var(--ink)]"
              style={{ fontVariationSettings: '"wght" 600' }}
            >
              {request.title}
            </h3>
            <ToneBadge tone="high">Secure sign-in</ToneBadge>
            {request.expiresAt && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
                expires {formatRelativeTime(request.expiresAt)}
              </span>
            )}
          </div>
          {request.reason && (
            <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
              {request.reason}
            </p>
          )}

          {request.deviceCode && (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] text-[var(--ink-tertiary)]">Device code</span>
              <button
                type="button"
                data-copy-device-code
                onClick={() => void copyCode()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-1.5 font-mono text-[13px] font-semibold tracking-[0.12em] text-[var(--ink)] transition-colors hover:border-[var(--brand)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
              >
                <span>{request.deviceCode}</span>
                {copied ? (
                  <span className="inline-flex items-center gap-1 font-sans text-[11px] font-medium tracking-normal text-[var(--ok-ink)]">
                    <Check className="size-3" strokeWidth={2.5} aria-hidden />
                    Copied
                  </span>
                ) : copyFailed ? (
                  <span role="alert" className="font-sans text-[11px] font-medium tracking-normal text-[var(--u-urgent-ink)]">
                    Copy blocked — select code manually
                  </span>
                ) : (
                  <Copy className="size-3.5 text-[var(--ink-tertiary)]" aria-hidden />
                )}
              </button>
            </div>
          )}

          <p className="mt-2 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
            Secret and sign-in requests require direct action in T3 and cannot be submitted through pending-question tools.
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {signInUrl && (
              <Button asChild size="compact" variant="primary" trailingIcon={ExternalLink}>
                <a
                  href={signInUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-secret-signin-link
                >
                  {request.urlLabel || 'Open sign-in page'}
                </a>
              </Button>
            )}
            {t3OpenUrl && (
              <Button
                asChild
                size="compact"
                variant={signInUrl ? 'secondary' : 'primary'}
                leadingIcon={Lock}
                trailingIcon={ExternalLink}
              >
                <a
                  href={t3OpenUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-open-t3-secret
                >
                  Open in T3 to save securely
                </a>
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function ApprovalRequestCard({
  request,
  threadLink,
}: {
  request: T3ApprovalRequest;
  threadLink?: string | null;
}) {
  const t3OpenUrl = safeT3Link(request.t3Url ?? threadLink);

  return (
    <section
      data-runtime-request="approval_request"
      aria-label={request.title}
      className="rounded-2xl border border-[var(--u-urgent-edge)] bg-[var(--surface-raised)] p-3.5 shadow-[0_1px_2px_rgb(17_25_48/0.04)] dark:shadow-none"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]">
          <ShieldAlert className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              className="text-[13.5px] leading-[19px] text-[var(--ink)]"
              style={{ fontVariationSettings: '"wght" 600' }}
            >
              {request.title}
            </h3>
            <ToneBadge tone="urgent">Native T3 approval</ToneBadge>
          </div>
          {request.reason && (
            <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
              {request.reason}
            </p>
          )}
          {request.command && (
            <pre className="mt-2 overflow-x-auto rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-2.5 py-2 font-mono text-[11.5px] leading-[16px] text-[var(--ink)]">
              <code>{request.command}</code>
            </pre>
          )}
          {request.detail && (
            <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-[17px] text-[var(--ink-tertiary)]">
              {request.detail}
            </p>
          )}
          <p className="mt-2 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
            Native T3 permission approvals cannot be submitted through pending-question tools or chat messages. Approve or deny this prompt directly in T3.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {t3OpenUrl && (
              <Button asChild size="compact" variant="primary" trailingIcon={ExternalLink}>
                <a href={t3OpenUrl} target="_blank" rel="noopener noreferrer" data-open-t3-approval>
                  Open in T3 to approve or deny
                </a>
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * Renders T3's `secret_request` or `approval_request` (`card.metadata.t3RuntimeRequest`) inside
 * `CardDetail`. What the agent asks in words is a form of its own, `T3Question`.
 */
export function SecretRequestBanner({ request, threadLink }: SecretRequestBannerProps) {
  if (request.kind === 'secret_request') return <SecretRequestCard request={request} threadLink={threadLink} />;
  return <ApprovalRequestCard request={request} threadLink={threadLink} />;
}
