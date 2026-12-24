import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BRAND } from '@dusk/shared';
import {
  Check,
  Copy,
  ExternalLink,
  HelpCircle,
  Loader2,
  Lock,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ToneBadge } from '@/components/ToneBadge';
import { ApiError, formatRelativeTime, safeHttpUrl } from '@/lib/api';
import type { IconComponent } from '@/lib/icon-context';
import {
  clearScopedDraft,
  readScopedDraft,
  scopedDraftKey,
  simpleTextHash,
  subscribeDraftMigrations,
  writeScopedDraft,
} from '@/lib/draft-store';
import type {
  T3ApprovalRequest,
  T3RuntimeRequest,
  T3SecretRequest,
  T3UserInputOption,
  T3UserInputQuestion,
  T3UserInputRequest,
} from '@/lib/pr11-types';
import { cn } from '@/lib/utils';

const Sending: IconComponent = (props) => <Loader2 {...props} className="motion-safe:animate-spin" />;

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

function normalizeUserInputOption(raw: unknown, idx: number): T3UserInputOption | null {
  if (typeof raw === 'string' && raw.trim()) {
    const v = raw.trim();
    return { value: v, label: v };
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const label =
    typeof obj.label === 'string' && obj.label.trim()
      ? obj.label.trim()
      : typeof obj.value === 'string' && obj.value.trim()
        ? obj.value.trim()
        : `Option ${idx + 1}`;
  const value =
    typeof obj.value === 'string' && obj.value.trim() ? obj.value.trim() : label;
  const description =
    typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim()
      : null;
  return { value, label, description };
}

function normalizeQuestions(raw: Record<string, unknown>): T3UserInputQuestion[] {
  if (Array.isArray(raw.questions)) {
    const out: T3UserInputQuestion[] = [];
    raw.questions.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const q = entry as Record<string, unknown>;
      const question =
        typeof q.question === 'string' && q.question.trim()
          ? q.question.trim()
          : typeof q.prompt === 'string' && q.prompt.trim()
            ? q.prompt.trim()
            : '';
      if (!question) return;
      const options = Array.isArray(q.options)
        ? q.options
            .map((opt, optIdx) => normalizeUserInputOption(opt, optIdx))
            .filter((x): x is T3UserInputOption => x !== null)
        : [];
      out.push({
        id: typeof q.id === 'string' && q.id.trim() ? q.id.trim() : `q-${idx + 1}`,
        header: typeof q.header === 'string' && q.header.trim() ? q.header.trim() : null,
        question,
        multiSelect: Boolean(q.multiSelect ?? q.is_multi_select),
        allowCustom: q.allowCustom !== false,
        options,
      });
    });
    return out;
  }

  const singlePrompt =
    typeof raw.question === 'string' && raw.question.trim()
      ? raw.question.trim()
      : typeof raw.prompt === 'string' && raw.prompt.trim()
        ? raw.prompt.trim()
        : '';
  const singleOptions = Array.isArray(raw.options)
    ? raw.options
        .map((opt, idx) => normalizeUserInputOption(opt, idx))
        .filter((x): x is T3UserInputOption => x !== null)
    : [];
  if (!singlePrompt && singleOptions.length === 0) return [];
  return [
    {
      id: 'q-1',
      question: singlePrompt || 'Choose an option',
      multiSelect: Boolean(raw.multiSelect ?? raw.is_multi_select),
      allowCustom: raw.allowCustom !== false,
      options: singleOptions,
    },
  ];
}

/**
 * Safely parses `card.metadata.t3RuntimeRequest` into a strongly typed `T3RuntimeRequest`.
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

  if (rawKind === 'user_input_request' || rawKind === 'user_input') {
    const questions = normalizeQuestions(obj);
    if (questions.length === 0) return null;
    const fallbackId =
      typeof obj.id === 'string' ? obj.id : typeof obj.turnItemId === 'string' ? obj.turnItemId : undefined;
    const requestId =
      typeof obj.requestId === 'string' && obj.requestId.trim() ? obj.requestId.trim() : fallbackId;
    return {
      kind: 'user_input_request',
      id: fallbackId,
      requestId,
      questionsHash:
        typeof obj.questionsHash === 'string' && obj.questionsHash.trim() ? obj.questionsHash.trim() : null,
      title: typeof obj.title === 'string' ? obj.title : typeof obj.label === 'string' ? obj.label : null,
      reason: typeof obj.reason === 'string' ? obj.reason : null,
      questions,
      t3Url: typeof obj.t3Url === 'string' ? obj.t3Url : null,
    } satisfies T3UserInputRequest;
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

/** Builds a `questionId -> answer` map suitable for T3's `t3_pending_request` respond call. */
export function buildUserInputAnswers(
  questions: T3UserInputQuestion[],
  selectedByQuestion: Record<string, string[]>,
  customByQuestion: Record<string, string>
): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const q of questions) {
    const picks = (selectedByQuestion[q.id] ?? []).map((v) => v.trim()).filter(Boolean);
    const custom = (customByQuestion[q.id] ?? '').trim();
    const parts = custom ? [...picks, custom] : picks;
    if (parts.length > 0) {
      answers[q.id] = parts.join(', ');
    }
  }
  return answers;
}

/** Formats selected answers for a `user_input_request` into a clean reply string for T3. */
export function formatUserInputReply(
  questions: T3UserInputQuestion[],
  selectedByQuestion: Record<string, string[]>,
  customByQuestion: Record<string, string>
): string {
  const lines: string[] = [];
  for (const q of questions) {
    const picks = (selectedByQuestion[q.id] ?? []).filter(Boolean);
    const custom = (customByQuestion[q.id] ?? '').trim();
    const parts = custom ? [...picks, custom] : picks;
    if (parts.length === 0) continue;
    if (questions.length === 1) {
      lines.push(parts.join(', '));
    } else {
      lines.push(`${q.question}: ${parts.join(', ')}`);
    }
  }
  return lines.join('\n').trim();
}

export interface SecretRequestBannerProps {
  request: T3RuntimeRequest;
  /** Optional workspace+card scope key so user-input picks persist across navigation. */
  scopeKey?: string;
  /** Fallback link to the thread in T3 (`card.threadLink`). */
  threadLink?: string | null;
  /** Directly submits structured answers to T3's `t3_pending_request` endpoint with stale-question protection. */
  onSubmitAnswers?: (
    answers: Record<string, string>,
    expectedQuestionsHash: string
  ) => Promise<{ resolved: boolean; stillPending: boolean } | void>;
  /** Inserts the formatted user-input answer into the single reply composer (fallback when direct submit is unavailable). */
  onInsertIntoComposer?: (message: string) => void;
  /** Legacy callback for standalone callers/tests. */
  onSendReply?: (message: string) => Promise<void> | void;
  /** Disables interactive actions while the card is closed or sending. */
  disabled?: boolean;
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

function readUserInputDraft(
  storageKey: string,
  sourceHash: string
): {
  selected: Record<string, string[]>;
  custom: Record<string, string>;
  stillPending: boolean;
} | null {
  const saved = readScopedDraft(storageKey, sourceHash);
  if (!saved || saved.sourceChanged) return null;
  try {
    const parsed = JSON.parse(saved.value) as {
      selected?: Record<string, string[]>;
      custom?: Record<string, string>;
      stillPending?: boolean;
    };
    return {
      stillPending: parsed?.stillPending === true,
      selected: parsed?.selected && typeof parsed.selected === 'object' ? parsed.selected : {},
      custom: parsed?.custom && typeof parsed.custom === 'object' ? parsed.custom : {},
    };
  } catch {
    return null;
  }
}

function UserInputRequestCard({
  request,
  storageKey,
  sourceHash,
  threadLink,
  onSubmitAnswers,
  onInsertIntoComposer,
  onSendReply,
  disabled = false,
}: {
  request: T3UserInputRequest;
  storageKey: string;
  sourceHash: string;
  threadLink?: string | null;
  onSubmitAnswers?: (
    answers: Record<string, string>,
    expectedQuestionsHash: string
  ) => Promise<{ resolved: boolean; stillPending: boolean } | void>;
  onInsertIntoComposer?: (message: string) => void;
  onSendReply?: (message: string) => Promise<void> | void;
  disabled?: boolean;
}) {
  const [initial] = useState(
    () =>
      readUserInputDraft(storageKey, sourceHash) ?? {
        selected: {},
        custom: {},
        stillPending: false,
      }
  );

  const [selected, setSelected] = useState<Record<string, string[]>>(initial.selected);
  const [custom, setCustom] = useState<Record<string, string>>(initial.custom);
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [stillPending, setStillPending] = useState(initial.stillPending);
  const userTouchedRef = useRef(false);
  const t3OpenUrl = safeT3Link(request.t3Url) ?? safeT3Link(threadLink);

  // Hydrate drafts migrated across a retired workspace boundary after parent layout effects run.
  useEffect(() => {
    const hydrate = () => {
      if (userTouchedRef.current) return;
      const migrated = readUserInputDraft(storageKey, sourceHash);
      if (!migrated) return;
      setSelected((prev) => (Object.keys(prev).length === 0 ? migrated.selected : prev));
      setCustom((prev) => (Object.keys(prev).length === 0 ? migrated.custom : prev));
      if (migrated.stillPending) setStillPending(true);
    };
    hydrate();
    return subscribeDraftMigrations((destKey) => {
      if (destKey === storageKey) hydrate();
    });
  }, [storageKey, sourceHash]);

  // A late callback from a previous question must leave the replacement draft alone.
  const clearCurrentDraft = () => {
    if (!readScopedDraft(storageKey, sourceHash)?.sourceChanged) clearScopedDraft(storageKey);
  };

  const persistState = useCallback(
    (nextSelected: Record<string, string[]>, nextCustom: Record<string, string>) => {
      const hasAny =
        Object.values(nextSelected).some((v) => v.length > 0) ||
        Object.values(nextCustom).some((v) => v.trim().length > 0);
      if (!hasAny) {
        clearScopedDraft(storageKey);
      } else {
        writeScopedDraft(storageKey, JSON.stringify({ selected: nextSelected, custom: nextCustom }), sourceHash, '');
      }
    },
    [storageKey, sourceHash]
  );

  const toggleOption = (q: T3UserInputQuestion, value: string) => {
    userTouchedRef.current = true;
    setSubmitError(null);
    setSelected((prev) => {
      const current = prev[q.id] ?? [];
      const next = q.multiSelect
        ? current.includes(value)
          ? current.filter((v) => v !== value)
          : [...current, value]
        : current[0] === value
          ? []
          : [value];
      const updated = { ...prev, [q.id]: next };
      persistState(updated, custom);
      return updated;
    });
  };

  const updateCustom = (qId: string, val: string) => {
    userTouchedRef.current = true;
    setSubmitError(null);
    setCustom((prev) => {
      const updated = { ...prev, [qId]: val };
      persistState(selected, updated);
      return updated;
    });
  };

  const answersMap = useMemo(
    () => buildUserInputAnswers(request.questions, selected, custom),
    [request.questions, selected, custom]
  );
  const answeredCount = Object.keys(answersMap).length;
  const totalQuestions = request.questions.length;
  const allQuestionsAnswered = totalQuestions > 0 && answeredCount === totalQuestions;
  const canDirectSubmit = Boolean(onSubmitAnswers && request.questionsHash);

  const formattedReply = useMemo(
    () => formatUserInputReply(request.questions, selected, custom),
    [request.questions, selected, custom]
  );

  const handleDirectSubmit = async () => {
    if (!onSubmitAnswers || !request.questionsHash || !allQuestionsAnswered || stillPending || sending || disabled) {
      return;
    }
    setSending(true);
    setSubmitError(null);
    try {
      const res = await onSubmitAnswers(answersMap, request.questionsHash);
      if (res && res.stillPending) {
        setStillPending(true);
        if (!readScopedDraft(storageKey, sourceHash)?.sourceChanged) {
          writeScopedDraft(storageKey, JSON.stringify({ selected, custom, stillPending: true }), sourceHash);
        }
      } else {
        setSelected({});
        setCustom({});
        clearCurrentDraft();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to submit answer to T3';
      setSubmitError(msg);
      if (err instanceof ApiError && err.status === 409) {
        clearCurrentDraft();
      }
    } finally {
      setSending(false);
    }
  };

  const handleFallbackAction = async () => {
    if (!formattedReply || sending || disabled) return;
    if (onInsertIntoComposer) {
      onInsertIntoComposer(formattedReply);
      setSelected({});
      setCustom({});
      clearCurrentDraft();
      return;
    }
    if (!onSendReply) return;
    setSending(true);
    try {
      await onSendReply(formattedReply);
      setSelected({});
      setCustom({});
      clearCurrentDraft();
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      data-runtime-request="user_input_request"
      data-questions-hash={request.questionsHash ?? undefined}
      aria-label={request.title || 'Agent question'}
      className="rounded-2xl border border-[var(--brand)]/30 bg-[var(--surface-raised)] p-3.5 shadow-[0_1px_2px_rgb(17_25_48/0.04)] dark:shadow-none"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand-ink)]">
          <HelpCircle className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3
                className="text-[13.5px] leading-[19px] text-[var(--ink)]"
                style={{ fontVariationSettings: '"wght" 600' }}
              >
                {request.title || 'Pending T3 question'}
              </h3>
              <ToneBadge tone="brand">
                {totalQuestions === 1 ? 'Question' : `${answeredCount}/${totalQuestions} answered`}
              </ToneBadge>
            </div>
            {request.reason && (
              <p className="mt-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                {request.reason}
              </p>
            )}
          </div>

          {request.questions.map((q) => {
            const picked = selected[q.id] ?? [];
            return (
              <div key={q.id} data-user-input-question={q.id} className="space-y-2">
                <div>
                  {q.header && (
                    <span className="mb-0.5 inline-block rounded-md bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-tertiary)]">
                      {q.header}
                    </span>
                  )}
                  <p className="text-[13px] leading-[19px] font-medium text-[var(--ink)]">
                    {q.question}
                  </p>
                </div>
                {q.options.length > 0 && (
                  <div
                    role={q.multiSelect ? 'group' : 'radiogroup'}
                    aria-label={q.question}
                    className="flex flex-wrap gap-1.5"
                  >
                    {q.options.map((opt) => {
                      const active = picked.includes(opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role={q.multiSelect ? 'checkbox' : 'radio'}
                          aria-checked={active}
                          disabled={disabled || sending || stillPending}
                          data-input-option={opt.value}
                          onClick={() => toggleOption(q, opt.value)}
                          className={cn(
                            'inline-flex cursor-pointer flex-col items-start gap-0.5 rounded-xl border px-3 py-1.5 text-left text-[12.5px] leading-[17px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand)] disabled:pointer-events-none disabled:opacity-50',
                            active
                              ? 'border-[var(--brand)] bg-[var(--brand-soft)] font-medium text-[var(--brand-ink)]'
                              : 'border-[var(--hairline-strong)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:border-[var(--brand)]/45 hover:text-[var(--ink)]'
                          )}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            {active && <Check className="size-3 shrink-0" strokeWidth={2.5} aria-hidden />}
                            <span>{opt.label}</span>
                          </span>
                          {opt.description && (
                            <span className="text-[11px] leading-[15px] font-normal text-[var(--ink-tertiary)]">
                              {opt.description}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                {q.allowCustom && (
                  <input
                    type="text"
                    value={custom[q.id] ?? ''}
                    disabled={disabled || sending || stillPending}
                    onChange={(e) => updateCustom(q.id, e.target.value)}
                    placeholder="Or type a custom answer..."
                    aria-label={`Custom answer for ${q.question}`}
                    className="h-8 w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)] px-2.5 text-[12.5px] text-[var(--ink)] outline-none placeholder:text-[var(--ink-muted)] focus:border-[var(--brand)] disabled:opacity-50"
                  />
                )}
              </div>
            );
          })}

          {submitError && (
            <div
              role="alert"
              data-user-input-error
              className="rounded-xl border border-[var(--u-urgent-edge)] bg-[var(--u-urgent-soft)] px-3 py-2 text-[12px] leading-[17px] text-[var(--u-urgent-ink)]"
            >
              {submitError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            {stillPending ? (
              <span role="status" data-user-input-still-pending className="text-[12px] text-[var(--ink-secondary)]">
                Answer submitted — waiting for T3
              </span>
            ) : (
              <span className="text-[11.5px] text-[var(--ink-tertiary)]">
                {canDirectSubmit
                  ? allQuestionsAnswered
                    ? `Submits directly to T3 without leaving ${BRAND.name}.`
                    : `Answer ${totalQuestions - answeredCount} more ${totalQuestions - answeredCount === 1 ? 'question' : 'questions'} to submit.`
                  : 'Answer directly in T3, or stage your selection into the reply box below.'}
              </span>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {canDirectSubmit || stillPending ? (
                <>
                  {!stillPending && (
                    <Button
                      type="button"
                      size="compact"
                      variant="primary"
                      leadingIcon={sending ? Sending : Send}
                      aria-busy={sending || undefined}
                      disabled={disabled || sending || !allQuestionsAnswered}
                      data-submit-user-input
                      onClick={() => void handleDirectSubmit()}
                    >
                      {sending ? 'Sending…' : totalQuestions === 1 ? 'Submit answer' : 'Submit answers'}
                    </Button>
                  )}
                  {t3OpenUrl && (
                    <Button asChild size="compact" variant="secondary" trailingIcon={ExternalLink}>
                      <a href={t3OpenUrl} target="_blank" rel="noopener noreferrer" data-open-t3-input>
                        Open in T3
                      </a>
                    </Button>
                  )}
                </>
              ) : (
                <>
                  {t3OpenUrl && (
                    <Button asChild size="compact" variant="primary" trailingIcon={ExternalLink}>
                      <a href={t3OpenUrl} target="_blank" rel="noopener noreferrer" data-open-t3-input>
                        Open in T3 to respond
                      </a>
                    </Button>
                  )}
                  {(onInsertIntoComposer || onSendReply) && (
                    <Button
                      type="button"
                      size="compact"
                      variant={t3OpenUrl ? 'secondary' : 'primary'}
                      leadingIcon={sending ? Sending : Send}
                      aria-busy={sending || undefined}
                      disabled={disabled || sending || !formattedReply}
                      data-send-user-input
                      onClick={() => void handleFallbackAction()}
                    >
                      {sending ? 'Sending…' : onInsertIntoComposer ? 'Use in reply' : 'Send thread note'}
                    </Button>
                  )}
                </>
              )}
            </div>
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
 * Renders T3's `secret_request`, `user_input_request`, or `approval_request`
 * (`card.metadata.t3RuntimeRequest`) cleanly inside `CardDetail`.
 */
export function SecretRequestBanner({
  request,
  scopeKey,
  threadLink,
  onSubmitAnswers,
  onInsertIntoComposer,
  onSendReply,
  disabled = false,
}: SecretRequestBannerProps) {
  if (request.kind === 'secret_request') {
    return <SecretRequestCard request={request} threadLink={threadLink} />;
  }
  if (request.kind === 'user_input_request') {
    const requestRecordId =
      request.requestId?.trim() || request.id?.trim() || request.title?.trim() || 'prompt';
    const storageKey = scopedDraftKey(scopeKey ?? 'global', 't3-user-input', requestRecordId);
    const sourceHash = request.questionsHash || simpleTextHash(
      request.questions.map((q) =>
        `${q.id}:${q.header ?? ''}:${q.question}:${q.multiSelect ? '1' : '0'}:${q.options
          .map((o) => `${o.label}:${o.description ?? ''}`).join(',')}`
      ).join('|')
    );
    // T3 can reuse a request ID. Remount before paint, even if an old submit is still in flight.
    return (
      <UserInputRequestCard
        key={`${storageKey}:${sourceHash}`}
        request={request}
        storageKey={storageKey}
        sourceHash={sourceHash}
        threadLink={threadLink}
        onSubmitAnswers={onSubmitAnswers}
        onInsertIntoComposer={onInsertIntoComposer}
        onSendReply={onSendReply}
        disabled={disabled}
      />
    );
  }
  return <ApprovalRequestCard request={request} threadLink={threadLink} />;
}
