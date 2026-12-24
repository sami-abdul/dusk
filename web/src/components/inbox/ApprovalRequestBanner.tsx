import { ExternalLink, ShieldAlert } from 'lucide-react';
import { plainWords } from '@dusk/shared/markdown';
import { InlineMarkdown, MarkdownText } from '@/components/MarkdownText';
import { Button } from '@/components/ui/button';
import { InTheBrowser } from '@/components/inbox/InTheBrowser';
import { ToneBadge } from '@/components/ToneBadge';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { T3ApprovalRequest } from '@/lib/pr11-types';

/** The ways to a request in T3: the address it came with, or its thread when that is no address. */
function useT3Links(t3Url: string | null | undefined, threadLink: string | null | undefined) {
  const open = useOpenInT3();
  const own = open(t3Url);
  return own.link ? own : open(threadLink);
}

/**
 * Safely parses `card.metadata.t3RuntimeRequest` into an approval. A question of the agent is in
 * `metadata.t3Question`, and a sign-in in `metadata.t3SignIn`.
 */
export function parseT3Approval(
  metadata: Record<string, unknown> | null | undefined
): T3ApprovalRequest | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const raw = metadata.t3RuntimeRequest;
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawKind = (typeof obj.kind === 'string' ? obj.kind : typeof obj.type === 'string' ? obj.type : '')
    .trim()
    .toLowerCase();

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

/** An approval that this computer's history reader found. `threadLink` is its thread in T3. */
export function ApprovalRequestBanner({
  request,
  threadLink,
}: {
  request: T3ApprovalRequest;
  threadLink?: string | null;
}) {
  const { link: t3Link, inBrowser } = useT3Links(request.t3Url, threadLink);

  return (
    <section
      data-runtime-request="approval_request"
      aria-label={plainWords(request.title)}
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
              <InlineMarkdown plainLinks text={request.title} />
            </h3>
            <ToneBadge tone="urgent">Native T3 approval</ToneBadge>
          </div>
          {request.reason && (
            <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
              <InlineMarkdown plainLinks text={request.reason} />
            </p>
          )}
          {request.command && (
            <pre className="mt-2 overflow-x-auto rounded-lg border border-[var(--hairline)] bg-[var(--surface-subtle)] px-2.5 py-2 font-mono text-[11.5px] leading-[16px] text-[var(--ink)]">
              <code>{request.command}</code>
            </pre>
          )}
          {request.detail && (
            <div className="mt-1.5 max-h-40 overflow-y-auto break-words text-[12px] leading-[17px] text-[var(--ink-tertiary)]">
              <MarkdownText content={request.detail} />
            </div>
          )}
          <p className="mt-2 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
            Native T3 permission approvals cannot be submitted through pending-question tools or chat messages. Approve or deny this prompt directly in T3.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {t3Link && (
              <Button asChild size="compact" variant="primary" trailingIcon={ExternalLink}>
                <a {...t3Link} data-open-t3-approval>
                  Open in T3 to approve or deny
                </a>
              </Button>
            )}
            <InTheBrowser link={inBrowser} size="compact" />
          </div>
        </div>
      </div>
    </section>
  );
}
