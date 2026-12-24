import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { resolveWorkstreamEffort } from '@/components/composer/ModelEffortPicker';
import { buildCardChat } from '@/components/inbox/CardDetail';
import { hasUnavailableReplyDestination } from '@/components/composer/useCardReply';
import { ApiError, replyFailure } from '@/lib/api';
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

describe('PR #11 QA hardening helpers', () => {
  beforeEach(() => {
    clearAllScopedDrafts();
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

  it('keeps files and a lane with their card', () => {
    const fakeFile = { name: 'report.csv', size: 120, lastModified: 100 } as File;
    setStagedCardAttachments('card-1', {
      ask: 'ask-A/words',
      files: [fakeFile],
      uploads: { 'report.csv-120-100': { status: 'ready', path: '/tmp/report.csv' } },
      lane: 'max',
    });

    expect(getStagedCardAttachments('card-1')).toMatchObject({ files: [fakeFile], lane: 'max' });
    expect(getStagedCardAttachments('card-2')).toBeNull();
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

  it('reads an answer that is not the one of its own server as none, so the reply goes out again under its ID', () => {
    const own = (error: ApiError, outcome: ApiError['outcome']) => Object.assign(error, { outcome });
    for (const none of [
      new TypeError('Failed to fetch'), new ApiError('HTTP 502', 502, false), new ApiError('HTTP 503', 503, false),
      new ApiError('Incomplete response', 200, false),
    ]) {
      expect(replyFailure(none)).toEqual({ error: 'The connection broke before an answer came.', repeat: true, mayHaveArrived: true });
    }
    for (const outcome of [{ repeat: true, mayHaveArrived: true }, { repeat: false, mayHaveArrived: true }, { repeat: false, mayHaveArrived: false }]) {
      expect(replyFailure(own(new ApiError('T3 says no.', 502), outcome))).toEqual({ error: 'T3 says no.', ...outcome });
    }
  });

  it('adds spoken words to the stored draft, marked when they were for an older ask, and leaves its choices', () => {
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
      appendVoiceTranscriptToStoredCardDraft('card-v', 'ask-A', 'and this');
      expect(JSON.parse(store.get('ci.draft.card-v')!)).toEqual({
        askMessageId: 'ask-B', rows: { '0': { choice: 'approve' } }, note: 'Keep me and this', reopened: [], askChanged: 'text',
      });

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
