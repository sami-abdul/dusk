import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { resolveWorkstreamEffort } from '@/components/composer/ModelEffortPicker';
import { buildCardChat } from '@/components/inbox/CardDetail';
import {
  hasUnavailableReplyDestination,
  shouldKeepCardOpenOnReply,
} from '@/components/composer/useCardReply';
import { ApiError } from '@/lib/api';
import {
  clearAllCardOutboxes,
  clearStaleOutboxForAsk,
  createQueuedMessageItem,
  formatQueueErrorMessage,
  getCardOutboxBadgeMap,
  getCardOutboxItems,
  isCardOutboxPaused,
  markQueueItemFailed,
  markQueueItemSending,
  resolveUnconfirmedOutboxItems,
  setCardOutboxItems,
  type QueueDispatchPayload,
} from '@/components/composer/useMessageQueue';
import { cardHeadline } from '@/lib/card-kinds';
import {
  appendVoiceTranscriptToStoredCardDraft,
  clearAllScopedDrafts,
  clearScopedDraft,
  getStagedCardAttachments,
  readScopedDraft,
  scopedDraftKey,
  setStagedCardAttachments,
  sha256Hex,
  simpleTextHash,
  writeScopedDraft,
} from '@/lib/draft-store';
import { getNearestDueMs, getRemainingDecisionItems } from '@/lib/urgency';

function makePayload(text: string): QueueDispatchPayload {
  return {
    kind: 'reply',
    text,
    outgoingText: text,
    expectedAskMessageId: 'ask-1',
    markDone: false,
    lane: null,
    attachments: [],
  };
}

describe('PR #11 QA hardening helpers', () => {
  beforeEach(() => {
    clearAllScopedDrafts();
    clearAllCardOutboxes();
  });

  it('persists scoped draft edits by workspace, record, and source version hash', () => {
    const keyAlpha = scopedDraftKey('alpha', 'card-draft', 'c1');
    const keyBeta = scopedDraftKey('beta', 'card-draft', 'c1');
    const orig = 'Original outbound draft';
    const origHash = simpleTextHash(orig);

    writeScopedDraft(keyAlpha, 'Edited alpha draft', origHash, orig);
    expect(readScopedDraft(keyAlpha, origHash)).toEqual({
      value: 'Edited alpha draft',
      sourceChanged: false,
    });
    expect(readScopedDraft(keyBeta, origHash)).toBeNull();

    // Upstream source body changes -> user edits are preserved and flagged as sourceChanged
    const nextHash = simpleTextHash('Updated upstream draft body');
    expect(readScopedDraft(keyAlpha, nextHash)).toEqual({
      value: 'Edited alpha draft',
      sourceChanged: true,
    });

    // Reverting to original clears stored override
    writeScopedDraft(keyAlpha, orig, origHash, orig);
    expect(readScopedDraft(keyAlpha, origHash)).toBeNull();

    writeScopedDraft(keyBeta, 'Beta note', origHash, '');
    clearScopedDraft(keyBeta);
    expect(readScopedDraft(keyBeta, origHash)).toBeNull();
  });

  it('preserves staged files and lanes per card and drops them when askMessageId changes', () => {
    const fakeFile = { name: 'report.csv', size: 120, lastModified: 100 } as File;
    setStagedCardAttachments('card-1', {
      askMessageId: 'ask-A',
      files: [fakeFile],
      uploads: { 'report.csv-120-100': { status: 'ready', path: '/tmp/report.csv' } },
      lane: 'max',
    });

    expect(getStagedCardAttachments('card-1', 'ask-A')?.files).toHaveLength(1);
    expect(getStagedCardAttachments('card-1', 'ask-A')?.lane).toBe('max');
    expect(getStagedCardAttachments('card-1', 'ask-B')).toBeNull();
  });

  it('keeps unresolved auth_grant, outbound_draft, multi-decision, and clarification questions open', () => {
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'Please send a fresh link')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'I am not signed in yet')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'Not done. I will do this later')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'The email was approved but I still cannot log in')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'I signed in to the wrong account.')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'I will tell you when it is done.')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, "The button says 'approved' but the page is blank.")).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'You said I signed in. The page still wants a password.')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, '')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 0, 'It is done. I signed in.')).toBe(false);
    expect(shouldKeepCardOpenOnReply({ kind: 'auth_grant', items: [] }, 1, 'Signed in again, carry on.')).toBe(false);
    expect(shouldKeepCardOpenOnReply({ kind: 'outbound_draft', items: [] }, 0, 'shorter please')).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'decision', items: [] }, 2, 'looks fine')).toBe(true);
    expect(
      shouldKeepCardOpenOnReply({ kind: 'decision', items: [] }, 0, 'Please clarify step 2 without approval.')
    ).toBe(true);
    expect(shouldKeepCardOpenOnReply({ kind: 'decision', items: [] }, 0, 'Can you double check?')).toBe(true);
    // Plain confirmation on a standard single-ask card with no open decisions still closes cleanly
    expect(shouldKeepCardOpenOnReply({ kind: 'decision', items: [] }, 0, 'Looks good, proceed.')).toBe(false);
  });

  it('flags missing destination whenever a card has no linked threadId', () => {
    expect(hasUnavailableReplyDestination({ kind: 'auth_grant', threadId: null })).toBe(true);
    expect(hasUnavailableReplyDestination({ kind: 'auth_grant', threadId: null }, 'Can you send a fresh link?')).toBe(true);
    expect(hasUnavailableReplyDestination({ kind: 'connector_alert', threadId: null })).toBe(true);
    expect(hasUnavailableReplyDestination({ kind: 'decision', threadId: null })).toBe(true);
    expect(hasUnavailableReplyDestination({ kind: 'auth_grant', threadId: 't-123' })).toBe(false);
  });

  it('ignores answered decision items in getNearestDueMs, remaining count, and cardHeadline', () => {
    const card = {
      kind: 'decision' as const,
      title: 'Release Thread',
      summary: 'Approve overdue item 1',
      askMessageId: 'ask-9',
      dueAt: '2026-12-21T12:00:00.000Z',
      items: [
        {
          ask: 'Approve overdue item 1',
          defaultAction: '',
          hasDefault: false,
          reversible: false,
          deadlinePkt: '11:00 PKT',
          deadlineAt: '2026-12-19T06:00:00.000Z',
        },
        {
          ask: 'Confirm banner wording',
          defaultAction: 'Use default',
          hasDefault: true,
          reversible: true,
          deadlinePkt: 'Mon 17:00 PKT',
          deadlineAt: '2026-12-21T12:00:00.000Z',
        },
      ],
      metadata: {
        answeredDecisions: {
          askMessageId: 'ask-9',
          items: { '0': { choice: 'approve', answeredAt: '2026-12-19T12:00:00.000Z' } },
        },
      },
    };
    expect(getRemainingDecisionItems(card)).toHaveLength(1);
    expect(getNearestDueMs(card)).toBe(Date.parse('2026-12-21T12:00:00.000Z'));
    expect(cardHeadline(card)).toBe('Confirm banner wording');
  });

  it('tracks live per-card outbox badges across card switches and clears timed-out items on Verify', () => {
    const first = createQueuedMessageItem('card-x', makePayload('First'), '2026-12-19T12:00:00Z', 'opt-1');
    const second = createQueuedMessageItem('card-x', makePayload('Second'), '2026-12-19T12:00:01Z', 'opt-2');
    setCardOutboxItems('card-x', () => markQueueItemSending([first, second], 'opt-1'));
    expect(getCardOutboxBadgeMap().get('card-x')).toEqual({ status: 'sending', count: 2 });

    setCardOutboxItems('card-x', (prev) =>
      markQueueItemFailed(prev, 'opt-1', {
        message: 'Timed out (504)',
        status: 504,
        timedOut: true,
      })
    );
    expect(getCardOutboxBadgeMap().get('card-x')).toEqual({ status: 'failed', count: 1 });

    // Resolving the timed-out head item leaves item 2 cleanly queued
    resolveUnconfirmedOutboxItems('card-x');
    expect(isCardOutboxPaused('card-x')).toBe(true);
    expect(getCardOutboxBadgeMap().get('card-x')).toEqual({ status: 'queued', count: 1 });
  });

  it('computes SHA-256 hex identical to Node crypto for ASCII, multiline, and Unicode drafts', () => {
    const samples = [
      '',
      'Hi Partner One, confirming Thursday at 15:00.',
      'Line 1\nLine 2\nEmoji check: ✅🚀 — UTF-8 café',
      'a'.repeat(500),
    ];
    for (const s of samples) {
      expect(sha256Hex(s)).toBe(crypto.createHash('sha256').update(s).digest('hex'));
    }
  });

  it('reads provider-specific activeOptions effort values and option IDs accurately', () => {
    expect(
      resolveWorkstreamEffort({
        activeProvider: 'codex_slot_a',
        activeModel: 'gpt-test-model',
        activeEffort: null,
        activeOptions: { reasoningEffort: 'low' },
      })
    ).toEqual({ effort: 'low', effortOptionId: 'reasoningEffort' });

    expect(
      resolveWorkstreamEffort({
        activeProvider: 'antigravity_slot_b',
        activeModel: 'gemini-test-model',
        activeEffort: null,
        activeOptions: { thought_level: 'xhigh' },
      })
    ).toEqual({ effort: 'xhigh', effortOptionId: 'thought_level' });

    expect(
      resolveWorkstreamEffort({
        activeProvider: 'claudeAgent',
        activeModel: 'claude-opus-5-5',
        activeEffort: 'max',
        activeOptions: null,
      })
    ).toEqual({ effort: 'max', effortOptionId: 'effort' });

    // The size of the context is no effort, once the plan says what its effort is called.
    const plan = { providerId: 'claude_work', provider: 'claudeAgent', label: 'Work', status: 'ok' as const,
      models: [{ id: 'big', options: [{ id: 'effort', label: 'Effort', choices: [{ value: 'high', label: 'High' }] }] }] };
    const runsOn = { activeProvider: 'claude_work', activeModel: 'big', activeOptions: { contextWindow: '1m' } };
    expect(resolveWorkstreamEffort(runsOn, [plan])).toEqual({ effort: null, effortOptionId: 'effort' });
    // Nor is it when T3 no longer lists the model. An effort that another agent has its own name for is one.
    expect(resolveWorkstreamEffort({ ...runsOn, activeModel: 'last-year' }, [plan])).toMatchObject({ effort: null });
    expect(resolveWorkstreamEffort({ ...runsOn, activeModel: 'last-year', activeOptions: { contextWindow: '1m', variant: 'high' } }, [plan])).toEqual({ effort: 'high', effortOptionId: 'variant' });
  });

  it('preserves stored ask when known askMessageId is off-page and keeps closing-block-only asks non-empty', () => {
    const baseMs = Date.parse('2026-12-19T10:00:00.000Z');
    const progressNotes = Array.from({ length: 16 }, (_, idx) => ({
      id: `prog-${idx}`,
      role: 'assistant' as const,
      text: `Progress update ${idx}`,
      createdAt: new Date(baseMs + (idx + 1) * 1000).toISOString(),
      createdBy: null,
    }));
    const chat = buildCardChat(
      {
        id: 'card-buried',
        askMessageId: 'msg-original-ask',
        askCreatedAt: new Date(baseMs).toISOString(),
        body: 'Require two approvals before sending.\n\nNEEDS YOU\nNeeds operator: Confirm policy\nDefault: Keep current rule',
        summary: 'Confirm policy',
        kind: 'decision',
      },
      progressNotes
    );
    const askBubble = chat.find((m) => m.variant === 'ask');
    expect(askBubble).toBeDefined();
    expect(askBubble?.text).toContain('Require two approvals before sending.');
    expect(chat.filter((m) => m.id.startsWith('prog-') && m.variant === 'ask')).toHaveLength(0);

    const closingOnly = buildCardChat(
      {
        id: 'card-closing-only',
        askMessageId: 'msg-only',
        askCreatedAt: new Date(baseMs).toISOString(),
        body: 'NEEDS YOU\nNeeds operator: Pick environment\nDefault: Keep staging',
        summary: 'Pick environment',
        kind: 'decision',
      },
      [
        {
          id: 'msg-only',
          role: 'assistant',
          text: 'NEEDS YOU\nNeeds operator: Pick environment\nDefault: Keep staging',
          createdAt: new Date(baseMs).toISOString(),
          createdBy: null,
        },
      ]
    );
    expect(closingOnly[0].variant).toBe('ask');
    expect(closingOnly[0].text.trim().length).toBeGreaterThan(0);
  });

  it('treats post-dispatch offline and non-JSON proxy failures as unconfirmed delivery and clears stale timed-out asks', () => {
    // Post-dispatch offline and proxy HTML 502/503 MUST require Verify (timedOut: true).
    expect(formatQueueErrorMessage(new TypeError('Failed to fetch'), false, true).timedOut).toBe(true);
    expect(formatQueueErrorMessage(new ApiError('HTTP 502', 502, false), true, true).timedOut).toBe(true);
    expect(formatQueueErrorMessage(new ApiError('HTTP 503', 503, false), true, true).timedOut).toBe(true);
    expect(formatQueueErrorMessage(new ApiError('Incomplete response', 200, false), true, true).timedOut).toBe(true);
    // Generic JSON 500/502 without explicit pre-delivery flag MUST enter Verify/timedOut so retries never double-send.
    expect(formatQueueErrorMessage(new ApiError('Upstream connection reset', 502, true, false), true, true).timedOut).toBe(true);
    expect(formatQueueErrorMessage(new ApiError('Internal server error', 500, true, false), true, true).timedOut).toBe(true);
    // Explicit pre-delivery 502 from our backend remains definite failure.
    expect(formatQueueErrorMessage(new ApiError('CLI exited 1', 502, true, true), true, true).timedOut).toBe(false);

    // Clearing stale timed-out ask-A bubble prevents ask-B queue from staying blocked forever.
    const oldFailed = markQueueItemFailed(
      [createQueuedMessageItem('card-stale', { ...makePayload('Old'), expectedAskMessageId: 'ask-A' }, '2026-12-19T12:00:00Z', 'opt-old')],
      'opt-old',
      { message: 'Timed out', status: 504, timedOut: true }
    );
    const newerQueued = createQueuedMessageItem('card-stale', { ...makePayload('New'), expectedAskMessageId: 'ask-B' }, '2026-12-19T12:01:00Z', 'opt-new');
    setCardOutboxItems('card-stale', () => [...oldFailed, newerQueued]);
    clearStaleOutboxForAsk('card-stale', 'ask-B');
    expect(getCardOutboxItems('card-stale').map((i) => i.id)).toEqual(['opt-new']);

    // Late voice transcript from ask-A must never overwrite ask-B's stored draft/choices.
    const store = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        sessionStorage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, v),
          removeItem: (k: string) => store.delete(k),
          key: (i: number) => Array.from(store.keys())[i] ?? null,
          get length() { return store.size; },
        },
      },
    });
    try {
      store.set('ci.draft.card-v', JSON.stringify({ askMessageId: 'ask-B', rows: { '0': { choice: 'approve' } }, note: 'Keep me', reopened: [] }));
      appendVoiceTranscriptToStoredCardDraft('card-v', 'ask-A', 'Stale voice note');
      const saved = JSON.parse(store.get('ci.draft.card-v')!);
      expect(saved.askMessageId).toBe('ask-B');
      expect(saved.note).toBe('Keep me');
      expect(saved.rows['0'].choice).toBe('approve');

      // One for the ask of the draft adds to its note, and everything else of the draft stays.
      const draft = { askMessageId: 'ask-B', rows: { '1': { choice: 'override', text: 'Large' } }, note: 'Keep me', reopened: [], askChanged: 'text', numbers: [1, 2] };
      store.set('ci.draft.card-w', JSON.stringify(draft));
      appendVoiceTranscriptToStoredCardDraft('card-w', 'ask-B', 'and this');
      expect(JSON.parse(store.get('ci.draft.card-w')!)).toEqual({ ...draft, note: 'Keep me and this' });
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    }
  });
});
