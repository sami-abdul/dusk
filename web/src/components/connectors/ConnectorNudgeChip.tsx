import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ToolLogo } from '../logos/Logo';

export interface ConnectorNudgeDefinition {
  connectorId: string;
  mentionLabel: string;
  ctaLabel: string;
  accessSummary: 'read-only' | 'draft-only';
  patterns: RegExp[];
}

export interface ConnectorNudgeMatch {
  connectorId: string;
  mentionLabel: string;
  ctaLabel: string;
  accessSummary: 'read-only' | 'draft-only';
  chipLabel: string;
}

export const DEFAULT_CONNECTOR_NUDGE_RULES: readonly ConnectorNudgeDefinition[] = [
  {
    connectorId: 'linear',
    mentionLabel: 'Linear',
    ctaLabel: 'Connect Linear (read-only)',
    accessSummary: 'read-only',
    patterns: [/\blinear\.app\b/i, /\blinear\b/i, /\bLIN-\d+\b/],
  },
  {
    connectorId: 'github',
    mentionLabel: 'GitHub',
    ctaLabel: 'Connect GitHub (read-only)',
    accessSummary: 'read-only',
    patterns: [/\bgithub\.com\b/i, /\bgithub\b/i, /\bPR\s*#\d+\b/i],
  },
  {
    connectorId: 'gitlab',
    mentionLabel: 'GitLab',
    ctaLabel: 'Connect GitLab (read-only)',
    accessSummary: 'read-only',
    patterns: [/\bgitlab\.com\b/i, /\bgitlab\b/i, /\bMR\s*!\d+\b/i],
  },
  {
    connectorId: 'plane',
    mentionLabel: 'Plane',
    ctaLabel: 'Connect Plane (read-only)',
    accessSummary: 'read-only',
    patterns: [/\bplane\.so\b/i, /\bplane\s+(?:issue|ticket|sprint|cycle|project)\b/i],
  },
  {
    connectorId: 'jira',
    mentionLabel: 'Jira',
    ctaLabel: 'Connect Jira (read-only)',
    accessSummary: 'read-only',
    patterns: [/\bjira\b/i, /\batlassian\.net\b/i],
  },
  {
    connectorId: 'gmail',
    mentionLabel: 'Gmail',
    ctaLabel: 'Connect Gmail (draft-only)',
    accessSummary: 'draft-only',
    patterns: [/\bgmail\b/i, /\bmail\.google\.com\b/i],
  },
  {
    connectorId: 'missive',
    mentionLabel: 'Missive',
    ctaLabel: 'Connect Missive (draft-only)',
    accessSummary: 'draft-only',
    patterns: [/\bmissive\b/i, /\bmissiveapp\.com\b/i],
  },
  {
    connectorId: 'slack',
    mentionLabel: 'Slack',
    ctaLabel: 'Connect Slack (read-only)',
    accessSummary: 'read-only',
    patterns: [/\bslack\b/i, /\bslack\.com\b/i],
  },
  {
    connectorId: 'outlook-zoho',
    mentionLabel: 'Outlook',
    ctaLabel: 'Connect Outlook (draft-only)',
    accessSummary: 'draft-only',
    patterns: [/\boutlook\b/i],
  },
  {
    connectorId: 'zoho-mail',
    mentionLabel: 'Zoho Mail',
    ctaLabel: 'Connect Zoho Mail',
    accessSummary: 'draft-only',
    patterns: [/\bzoho\s?mail\b/i, /\bmail\.zoho\./i],
  },
];

/**
 * Pure contextual detector that matches mentioned tools/services in a card or thread
 * while skipping any connector already connected or explicitly dismissed by the user.
 */
export function detectConnectorNudge(
  text: string,
  connectedIds: Iterable<string>,
  dismissedIds: Iterable<string>,
  rules: readonly ConnectorNudgeDefinition[] = DEFAULT_CONNECTOR_NUDGE_RULES
): ConnectorNudgeMatch | null {
  const haystack = text.trim();
  if (!haystack) return null;

  const connected = new Set(Array.from(connectedIds, (id) => id.toLowerCase()));
  const dismissed = new Set(Array.from(dismissedIds, (id) => id.toLowerCase()));

  for (const rule of rules) {
    const id = rule.connectorId.toLowerCase();
    if (connected.has(id) || dismissed.has(id)) continue;
    if (rule.patterns.some((pattern) => pattern.test(haystack))) {
      return {
        connectorId: rule.connectorId,
        mentionLabel: rule.mentionLabel,
        ctaLabel: rule.ctaLabel,
        accessSummary: rule.accessSummary,
        chipLabel: `${rule.mentionLabel} mentioned · ${rule.ctaLabel}`,
      };
    }
  }

  return null;
}

export interface ConnectorNudgeChipProps {
  match: ConnectorNudgeMatch;
  onConnect: (connectorId: string) => void;
  onDismiss: (connectorId: string) => void;
  busy?: boolean;
  className?: string;
}

/**
 * Subtle, dismissible 1-click in-card chip for contextual connector setup.
 * Never interrupts the operator with a modal or popup.
 */
export function ConnectorNudgeChip({
  match,
  onConnect,
  onDismiss,
  busy = false,
  className,
}: ConnectorNudgeChipProps) {
  return (
    <div
      role="group"
      aria-label={`Connector suggestion for ${match.mentionLabel}`}
      data-connector-nudge={match.connectorId}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] py-1 pr-1.5 pl-2.5 pointer-coarse:gap-2 pointer-coarse:py-1.5 pointer-coarse:pr-3.5 pointer-coarse:pl-3 text-[11.5px] leading-[16px] text-[var(--ink-secondary)]',
        className
      )}
    >
      <ToolLogo id={match.connectorId} name={match.mentionLabel} size={14} />
      <span className="truncate">
        <span className="font-medium text-[var(--ink)]">{match.mentionLabel} mentioned</span>
        <span className="mx-1 text-[var(--ink-tertiary)]" aria-hidden>
          ·
        </span>
      </span>
      <button
        type="button"
        disabled={busy}
        data-connector-nudge-connect={match.connectorId}
        onClick={() => onConnect(match.connectorId)}
        className="relative cursor-pointer rounded-full bg-[var(--brand-soft)] px-2 py-0.5 pointer-coarse:px-2.5 pointer-coarse:py-1 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2.5 text-[11px] font-medium text-[var(--brand-ink)] outline-none transition-colors hover:bg-[var(--selected)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)] disabled:opacity-50"
      >
        {match.ctaLabel}
      </button>
      <button
        type="button"
        disabled={busy}
        aria-label={`Dismiss ${match.mentionLabel} suggestion`}
        data-connector-nudge-dismiss={match.connectorId}
        onClick={() => onDismiss(match.connectorId)}
        className="relative ml-0.5 inline-flex size-4 cursor-pointer pointer-coarse:ml-1.5 pointer-coarse:after:absolute pointer-coarse:after:-inset-3.5 items-center justify-center rounded-full text-[var(--ink-tertiary)] outline-none transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] disabled:opacity-50"
      >
        <X className="size-3" aria-hidden />
      </button>
    </div>
  );
}
