import { describe, expect, it, vi } from 'vitest';
import { classifyStoredCommsItem } from '../../collectors/comms.js';
import { Store } from '../../db.js';
import type { AskAtOnce, AtOnceAsk } from '../../services/ask-at-once.js';
import type { CommsItem, WorkspaceDefinition } from '../../types.js';
import { aboutPerson } from '../about.js';
import type { FirstLookMessage } from '../first-look.js';
import { LinkedWork } from '../linked-work.js';
import { CommsPeople } from '../people.js';
import { CommsSummaries } from '../summaries.js';
import { CommsTurns } from '../turns.js';
import type { TurnAnswer } from '../turn-question.js';

const NOW = Date.parse('2026-12-25T10:00:00Z');

const studioWs: WorkspaceDefinition = {
  id: 'studio', label: 'Studio', description: '', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], teamMemberNames: ['Lee Park'],
};
const config = {
  operatorNames: ['Alex Morgan'],
  workspaces: [studioWs],
};

const msg = (id: string, sender: string, text: string, sentAt: string, patch: Partial<FirstLookMessage> = {}): FirstLookMessage => ({
  id,
  sender,
  isOperator: sender === 'Alex Morgan',
  sentAt,
  text,
  ...patch,
});

const chatRow = (id: string, contact: string, messages: FirstLookMessage[], patch: Partial<CommsItem> = {}): CommsItem => ({
  id,
  workspace: 'studio',
  channel: 'WhatsApp',
  direction: 'inbound',
  state: 'needs_reply',
  contact,
  subject: contact,
  preview: messages.at(-1)?.text ?? '',
  fullText: messages.map((m) => `${m.sender}: ${m.text}`).join('\n'),
  messages,
  conversationKey: `whatsapp-mac:${id}@s.whatsapp.net`,
  sourceFile: null,
  threadId: null,
  threadLink: null,
  createdAt: messages[0]?.sentAt ?? '2026-12-25T08:00:00Z',
  updatedAt: messages.at(-1)?.sentAt ?? '2026-12-25T09:00:00Z',
  lastInboundAt: messages.filter((m) => !m.isOperator).at(-1)?.sentAt ?? null,
  lastActivityAt: messages.at(-1)?.sentAt ?? '2026-12-25T09:00:00Z',
  ...patch,
});

/** Extracts opaque prompt IDs from a batch prompt so fake plans can answer each chat. */
function promptIdsFrom(promptText: string): Array<{ promptId: string }> {
  return [...promptText.matchAll(/"id":"(k_[0-9a-f]+)"/g)].map((m) => ({ promptId: m[1] }));
}

describe('CommsTurns live turn reader, persistence, consent, until wakeup, Undo, and panel wording', () => {
  it('clears a status report, logs Recent activity, survives re-upsert/reclassify, shows why in panel, and honors Undo forever on the same messages', async () => {
    const store = new Store(':memory:');
    try {
      const report = chatRow('dana-report', 'Dana Reyes', [
        msg('m1', 'Dana Reyes', 'The press release went live this morning.', '2026-12-25T09:00:00Z'),
      ]);
      store.upsertCommsItem(report);

      let askCount = 0;
      const askAtOnce: AskAtOnce = async <T,>(req: AtOnceAsk<T>) => {
        askCount += 1;
        const entries = promptIdsFrom(req.prompt).map(({ promptId }) => ({
          id: promptId, waits: 'no' as const, since: 0, until: '',
          wants: '', why: 'Dana only says the press release is live.', youAuthors: [],
        }));
        const data: TurnAnswer = { chats: entries };
        return { data: req.validator.parse(data), by: 'test-plan' };
      };

      const changed = vi.fn();
      const turns = new CommsTurns({
        store, config, askAtOnce,
        mayRead: () => true, isEnabled: () => true, canReadAllChats: () => false,
        onChanged: changed, now: () => NOW, cooldownMs: 0,
      });

      const res = await turns.runNow();
      expect(res).toEqual({ cleared: 1, restored: 0, read: 1 });
      expect(changed).toHaveBeenCalledOnce();
      expect(store.getCommsById('dana-report')).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });

      // Recent activity has a comms_turn_cleared entry with the plan's reason.
      const audit = store.listRecentAudit(5);
      expect(audit[0]).toMatchObject({
        action: 'comms_turn_cleared',
        targetType: 'comms',
        targetId: 'dana-report',
        summary: 'Dana Reyes: Dana only says the press release is live.',
        detail: 'WhatsApp',
      });

      // Panel shows the plan's `why` on the resting status line.
      const people = new CommsPeople(store, config);
      const person = people.list().find((p) => p.name === 'Dana Reyes')!;
      const about = aboutPerson(person.id, {
        store, people, summaries: new CommsSummaries(store), linkedWork: new LinkedWork(store), config, hiddenGroups: () => new Set(),
      })!;
      expect(about.status.line).toBe('Dana only says the press release is live.');

      // Re-syncing the exact same messages or running reclassifyStoredVaultComms keeps it cleared.
      store.upsertCommsItem(report);
      expect(store.getCommsById('dana-report')).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });
      store.reclassifyStoredVaultComms(new Set(), (item) => classifyStoredCommsItem(item, ['Alex Morgan'], ['Lee Park']));
      expect(store.getCommsById('dana-report')).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });

      // Running CommsTurns again skips the chat because the stored state hash already matches.
      await turns.runNow();
      expect(askCount).toBe(1);

      // Operator presses Undo: row returns to needs_reply and reading is marked undone.
      const current = store.getCommsById('dana-report')!;
      expect(store.restoreDismissedCommsEvent(current)).toBe(true);
      expect(store.getCommsById('dana-report')).toMatchObject({ state: 'needs_reply', waitReason: null });

      // Even a forced run or re-upsert will NOT re-clear these same messages once undone.
      store.upsertCommsItem(report);
      expect(store.getCommsById('dana-report')).toMatchObject({ state: 'needs_reply', waitReason: null });
      await turns.runNow({ force: true });
      expect(store.getCommsById('dana-report')).toMatchObject({ state: 'needs_reply', waitReason: null });
    } finally {
      store.close();
    }
  });

  it('respects consent gate (commsTurns=false sends only first-look waiting chats; commsTurns=true puts back unanswered questions with panel wants/since)', async () => {
    const store = new Store(':memory:');
    try {
      // Unanswered ask followed by operator talking about another topic -> first look says waiting (operator_replied).
      const putback = chatRow('nora-putback', 'Nora Weber', [
        msg('n1', 'Nora Weber', 'Can you approve the Friday quote?', '2026-12-25T06:00:00Z'),
        msg('n2', 'Alex Morgan', 'By the way, did you see the photos?', '2026-12-25T09:00:00Z'),
      ], { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' });
      store.upsertCommsItem(putback);

      let consented = false;
      const askedPrompts: string[] = [];
      const askAtOnce: AskAtOnce = async <T,>(req: AtOnceAsk<T>) => {
        askedPrompts.push(req.prompt);
        const entries = promptIdsFrom(req.prompt).map(({ promptId }) => ({
          id: promptId, waits: 'yes' as const, since: 1, until: '',
          wants: 'Nora wants approval on the Friday quote.', why: '', youAuthors: [],
        }));
        return { data: req.validator.parse({ chats: entries }), by: 'test-plan' };
      };

      const turns = new CommsTurns({
        store, config, askAtOnce,
        mayRead: () => true, isEnabled: () => true, canReadAllChats: () => consented,
        onChanged: () => {}, now: () => NOW, cooldownMs: 0,
      });

      // Without consent for non-waiting chats: nothing is sent.
      expect(await turns.runNow()).toEqual({ cleared: 0, restored: 0, read: 0 });
      expect(askedPrompts).toHaveLength(0);

      // After operator accepts the updated disclosure: chat is read and put back to needs_reply.
      consented = true;
      expect(await turns.runNow()).toEqual({ cleared: 0, restored: 1, read: 1 });
      expect(askedPrompts).toHaveLength(1);
      expect(store.getCommsById('nora-putback')).toMatchObject({
        direction: 'inbound', state: 'needs_reply', waitReason: null,
      });

      // Survives re-upsert of the exact same messages (still waiting on operator).
      store.upsertCommsItem(putback);
      expect(store.getCommsById('nora-putback')).toMatchObject({
        direction: 'inbound', state: 'needs_reply', waitReason: null,
      });

      // Panel displays the plan's `wants` and counts waiting time from message #1 (4 hours ago, not 1 hour ago).
      const people = new CommsPeople(store, config);
      const person = people.list().find((p) => p.name === 'Nora Weber')!;
      const about = aboutPerson(person.id, {
        store, people, summaries: new CommsSummaries(store), linkedWork: new LinkedWork(store), config, hiddenGroups: () => new Set(),
      })!;
      expect(about.status.line).toContain('Nora wants approval on the Friday quote.');
      expect(about.waitingOnYou[0]).toMatchObject({
        text: 'Nora wants approval on the Friday quote.',
        at: '2026-12-25T06:00:00Z',
      });
    } finally {
      store.close();
    }
  });

  it('defers a chat with a future until_day and wakes it up once that day arrives', async () => {
    const store = new Store(':memory:');
    try {
      const deferred = chatRow('omar-proposal', 'Omar Haddad', [
        msg('o1', 'Omar Haddad', 'Can you send the revised proposal?', '2026-12-25T08:00:00Z'),
        msg('o2', 'Alex Morgan', 'I will send you the proposal on Monday.', '2026-12-25T08:30:00Z'),
      ], { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' });
      store.upsertCommsItem(deferred);

      let nowMs = Date.parse('2026-12-25T10:00:00Z');
      let calls = 0;
      const askAtOnce: AskAtOnce = async <T,>(req: AtOnceAsk<T>) => {
        calls += 1;
        const ids = promptIdsFrom(req.prompt);
        const onMonday = nowMs >= Date.parse('2026-12-28T00:00:00Z');
        const entries = ids.map(({ promptId }) =>
          onMonday
            ? { id: promptId, waits: 'yes' as const, since: 1, until: '', wants: 'Omar is waiting for the revised proposal.', why: '', youAuthors: [] }
            : { id: promptId, waits: 'no' as const, since: 0, until: '2026-12-28', wants: '', why: 'You said you will send the proposal on Monday.', youAuthors: [] }
        );
        return { data: req.validator.parse({ chats: entries }), by: 'test-plan' };
      };

      const turns = new CommsTurns({
        store, config, askAtOnce,
        mayRead: () => true, isEnabled: () => true, canReadAllChats: () => true,
        onChanged: () => {}, now: () => nowMs, cooldownMs: 0,
      });

      // Friday Dec 25: deferred until Monday 2026-12-28.
      expect(await turns.runNow()).toEqual({ cleared: 0, restored: 0, read: 1 });
      expect(store.getCommsById('omar-proposal')).toMatchObject({ state: 'waiting' });
      expect(store.getCommsTurn('studio', 'omar-proposal')?.untilDay).toBe('2026-12-28');

      // Saturday Dec 26: still deferred, not re-read.
      nowMs = Date.parse('2026-12-26T10:00:00Z');
      expect(await turns.runNow()).toEqual({ cleared: 0, restored: 0, read: 0 });
      expect(calls).toBe(1);

      // Monday Dec 28: until_day arrived -> re-read and restored to needs_reply!
      nowMs = Date.parse('2026-12-28T09:00:00Z');
      expect(await turns.runNow()).toEqual({ cleared: 0, restored: 1, read: 1 });
      expect(calls).toBe(2);
      expect(store.getCommsById('omar-proposal')).toMatchObject({ direction: 'inbound', state: 'needs_reply', waitReason: null });
    } finally {
      store.close();
    }
  });

  it('never touches dismissed, archived, or own-reaction-settled chats, and drops stale readings when a new message arrives mid-flight', async () => {
    const store = new Store(':memory:');
    try {
      const dismissed = chatRow('c-dismissed', 'Dana Reyes', [
        msg('d1', 'Dana Reyes', 'Any update?', '2026-12-25T08:00:00Z'),
      ]);
      store.upsertCommsItem(dismissed);
      store.resolveCommsEvent(dismissed, 'dismissed');

      const archived = chatRow('c-archived', 'Lee Park', [
        msg('a1', 'Lee Park', 'Any update?', '2026-12-25T08:00:00Z'),
      ]);
      store.upsertCommsItem(archived);
      store.updateCommsState('c-archived', 'archived');

      const reacted = chatRow('c-reacted', 'Nora Weber', [
        msg('r1', 'Nora Weber', 'Can you send it?', '2026-12-25T08:00:00Z', {
          reactions: [{ emoji: '👍', by: 'you', at: '2026-12-25T08:05:00Z' }],
        }),
      ], { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' });
      store.upsertCommsItem(reacted);

      const live = chatRow('c-live', 'Sam Patel', [
        msg('l1', 'Sam Patel', 'Status update only.', '2026-12-25T08:00:00Z'),
      ]);
      store.upsertCommsItem(live);

      const askAtOnce: AskAtOnce = async <T,>(req: AtOnceAsk<T>) => {
        const ids = promptIdsFrom(req.prompt);
        // Only c-live should be in the batch!
        expect(ids).toHaveLength(1);
        // Simulate a new message arriving while the plan was thinking.
        store.upsertCommsItem(chatRow('c-live', 'Sam Patel', [
          msg('l1', 'Sam Patel', 'Status update only.', '2026-12-25T08:00:00Z'),
          msg('l2', 'Sam Patel', 'Actually, can you approve the budget today?', '2026-12-25T09:59:00Z'),
        ]));
        return {
          data: req.validator.parse({
            chats: [{ id: ids[0].promptId, waits: 'no', since: 0, until: '', wants: '', why: 'Just an update.', youAuthors: [] }],
          }),
          by: 'test-plan',
        };
      };

      const turns = new CommsTurns({
        store, config, askAtOnce,
        mayRead: () => true, isEnabled: () => true, canReadAllChats: () => true,
        onChanged: () => {}, now: () => NOW, cooldownMs: 0,
      });

      const res = await turns.runNow();
      // Stale reading was rejected atomically; c-live stays needs_reply.
      expect(res).toEqual({ cleared: 0, restored: 0, read: 0 });
      expect(store.getCommsById('c-live')).toMatchObject({ state: 'needs_reply' });
      expect(store.getCommsById('c-dismissed')).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });
      expect(store.getCommsById('c-archived')).toMatchObject({ state: 'archived' });
      expect(store.getCommsById('c-reacted')).toMatchObject({ state: 'waiting' });
    } finally {
      store.close();
    }
  });
});
