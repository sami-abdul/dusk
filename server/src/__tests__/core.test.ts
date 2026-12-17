import { describe, expect, it } from 'vitest';
import { extractLastMessages } from '../collectors/comms.js';
import {
  extractDraftBlocks,
  inferCardKindAndPriority,
  parseClosingBlock,
} from '../collectors/t3.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import { evaluateCardWithRules } from '../services/preferences.js';
import { isTier1PushWorthy, isValidPushEndpoint } from '../services/push.js';
import type { InboxCard, PreferenceRule } from '../types.js';

describe('T3 closing block, draft extraction, and comms parsing', () => {
  it('parses multi-item NEEDS YOU block with PKT deadlines and reversibility', () => {
    const sample = `
Summary of progress.

NEEDS YOU
Needs operator: approve the roadmap PDF for Client A before sending
Default: wait, because a sent message cannot be taken back
Needs operator: confirm staging deploy window
Default: deploy at 18:00 PKT if no objection
    `;
    const parsed = parseClosingBlock(sample);
    expect(parsed).not.toBeNull();
    expect(parsed!.state).toBe('NEEDS YOU');
    expect(parsed!.items).toHaveLength(2);
    expect(parsed!.items[0].reversible).toBe(false);
    expect(parsed!.items[1].reversible).toBe(true);
    expect(parsed!.items[1].deadlinePkt).toBe('18:00 PKT');
  });

  it('ignores closing keywords inside fenced code blocks', () => {
    const sample = `
Here is an example template:
\`\`\`text
NEEDS YOU
Needs operator: fake example ask
Default: wait
\`\`\`

All checks passed.

DONE
Needs operator: none
Default: none
    `;
    const parsed = parseClosingBlock(sample);
    expect(parsed).not.toBeNull();
    expect(parsed!.state).toBe('DONE');
    expect(parsed!.items).toHaveLength(0);
  });

  it('extracts Draft for contact blocks without swallowing closing blocks', () => {
    const sample = `
**Draft for Alex Morgan, WhatsApp**

The fix is live on staging now. Ready for your quick check whenever you have 5 minutes.

Used: clients/acme/overview.md (2026-12-17)

NEEDS YOU
Needs operator: review and send draft to Alex Morgan
Default: wait
    `;
    const drafts = extractDraftBlocks(sample);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].contact).toBe('Alex Morgan');
    expect(drafts[0].channel).toBe('WhatsApp');
    expect(drafts[0].body).toContain('fix is live on staging');
    expect(drafts[0].body).not.toContain('NEEDS YOU');
  });

  it('classifies auth grants and outbound drafts with proper priority', () => {
    expect(inferCardKindAndPriority('NEEDS YOU', 'File ProductionMaintenance AWS grant', false)).toEqual({
      kind: 'auth_grant',
      priority: 'urgent',
    });
    expect(inferCardKindAndPriority('NEEDS YOU', 'Review reply to client', true)).toEqual({
      kind: 'outbound_draft',
      priority: 'high',
    });
    expect(inferCardKindAndPriority('FAILED', 'Build crashed', false)).toEqual({
      kind: 'failed_run',
      priority: 'high',
    });
  });

  it('parses WhatsApp bridge code-fenced transcripts and Missive JSON payloads cleanly', () => {
    const waDoc = `---
title: "Alex Morgan on WhatsApp, 17 December 2026"
---
# Alex Morgan on WhatsApp, 17 December 2026

Filed by the WhatsApp bridge in .claude/scripts/whatsapp/.

\`\`\`text
[2026-12-17 22:47:55 +03:00] [id 3B0EA44C879D77BC5B35] Alex Morgan: Can we review the rollout plan?
[2026-12-17 22:50:44 +03:00] [id AC2FA368D85EF8B4B50C] Operator: Sure, let us check in the morning.
\`\`\`
`;
    const parsedWa = extractLastMessages(waDoc, 'WhatsApp', ['operator', 'me']);
    expect(parsedWa).not.toBeNull();
    expect(parsedWa!.lastSender).toBe('Operator');
    expect(parsedWa!.isOperatorLast).toBe(true);
    expect(parsedWa!.lastLine).toContain('check in the morning');
    expect(parsedWa!.tailBlock).not.toContain('```');
    expect(parsedWa!.tailBlock).not.toContain('3B0EA44C879D77BC5B35');

    const missiveDoc = `---
title: "Team Missive comments"
---
# Team Missive

Summary paragraph for the thread.

~~~json
{
  "internal_comments": [
    {
      "created_at": 1797480715,
      "body": "Back on deck now, let me know what you need!",
      "author": { "name": "Jordan Lee" }
    }
  ],
  "external_messages": []
}
~~~
`;
    const parsedMissive = extractLastMessages(missiveDoc, 'Missive', ['operator']);
    expect(parsedMissive).not.toBeNull();
    expect(parsedMissive!.lastSender).toBe('Jordan Lee');
    expect(parsedMissive!.isOperatorLast).toBe(false);
    expect(parsedMissive!.lastLine).toContain('Back on deck');
    expect(parsedMissive!.tailBlock).not.toContain('~~~');
  });
});

describe('Anti-burial SQLite store, auto-resolution, and preference learning', () => {
  const baseCardInput = (): Omit<InboxCard, 'id' | 'updatedAt'> => ({
    fingerprint: 'fp_test_1',
    kind: 'decision',
    workspace: 'workspace-a',
    priority: 'normal',
    basePriority: 'normal',
    score: 60,
    status: 'open',
    title: 'HQ Thread: confirm deploy target',
    summary: 'Confirm staging or prod target',
    body: 'Full details here.',
    recommendedDefault: 'Deploy to staging at 18:00 PKT',
    defaultDeadlinePkt: '18:00 PKT',
    reversibleDefault: true,
    items: [
      {
        ask: 'Confirm staging or prod target',
        defaultAction: 'Deploy to staging at 18:00 PKT',
        reversible: true,
        deadlinePkt: '18:00 PKT',
      },
    ],
    threadId: 'thread-123',
    threadTitle: 'HQ Thread',
    threadLink: 't3-thread://v2/env/thread-123',
    sourceRef: 't3:thread-123',
    sender: 'HQ Thread',
    channel: 'T3 Thread',
    buriedTurns: 0,
    askCreatedAt: '2026-12-17T10:00:00Z',
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
    metadata: {},
  });

  it('preserves open card, increments buried turns, and auto-resolves when answered in T3', () => {
    const store = new Store(':memory:');
    const first = store.upsertCard(baseCardInput());
    expect(first.isNew).toBe(true);
    expect(first.card.buriedTurns).toBe(0);

    const second = store.upsertCard({ ...baseCardInput(), buriedTurns: 3 });
    expect(second.isNew).toBe(false);
    expect(second.card.status).toBe('open');
    expect(second.card.buriedTurns).toBe(3);

    // Operator replies directly in T3 after askCreatedAt -> auto-resolved
    store.resolveAnsweredT3Cards(new Map([['thread-123', '2026-12-17T10:05:00Z']]));
    const resolved = store.getCardById(second.card.id)!;
    expect(resolved.status).toBe('done');
    expect(resolved.resolutionNote).toBe('answered_in_t3');
    store.close();
  });

  it('reopens recurring connector alerts after automatic recovery and returns isNew=true', () => {
    const store = new Store(':memory:');
    const alertInput: Omit<InboxCard, 'id' | 'updatedAt'> = {
      ...baseCardInput(),
      fingerprint: 'fp_conn_1',
      kind: 'connector_alert',
      priority: 'urgent',
      basePriority: 'urgent',
      threadId: null,
      threadTitle: null,
      threadLink: null,
    };

    const first = store.upsertCard(alertInput);
    expect(first.isNew).toBe(true);

    // Connector recovers
    store.resolveStaleConnectorAlerts(new Set());
    const recovered = store.getCardById(first.card.id)!;
    expect(recovered.status).toBe('done');
    expect(recovered.resolutionNote).toBe('recovered_automatically');

    // Same connector breaks again later -> must reopen & flag isNew=true for Tier-1 push
    const secondOutage = store.upsertCard(alertInput);
    expect(secondOutage.isNew).toBe(true);
    expect(secondOutage.card.status).toBe('open');
    store.close();
  });

  it('auto-resolves tracker_triage cards when all due items clear', () => {
    const store = new Store(':memory:');
    const trackerCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_tracker_ws1',
      kind: 'tracker_triage',
      threadId: null,
    });
    expect(trackerCard.card.status).toBe('open');

    store.resolveStaleTrackerCards(new Set());
    expect(store.getCardById(trackerCard.card.id)!.status).toBe('done');
    store.close();
  });

  it('preserves suppressed_by_rule across syncs so deleting a rule reopens hidden cards', () => {
    const store = new Store(':memory:');
    const { card } = store.upsertCard({
      ...baseCardInput(),
      status: 'hidden',
      resolutionNote: 'suppressed_by_rule',
    });

    // Subsequent sync upserts same card -> resolution_note must remain intact
    const afterSync = store.upsertCard({ ...baseCardInput(), status: 'open', resolutionNote: null });
    expect(afterSync.card.status).toBe('hidden');
    expect(afterSync.card.resolutionNote).toBe('suppressed_by_rule');
    expect(store.getCardById(card.id)!.resolutionNote).toBe('suppressed_by_rule');
    store.close();
  });

  it('applies boost and suppress preference rules accurately', () => {
    const card = baseCardInput();
    const boostRule: PreferenceRule = {
      id: 'rule_1',
      ruleType: 'boost',
      matchField: 'thread_id',
      matchValue: 'thread-123',
      priorityOverride: 'urgent',
      reason: 'Always urgent',
      active: true,
      createdAt: '2026-12-17T10:00:00Z',
    };
    const boosted = evaluateCardWithRules({ ...card, buriedTurns: 2 }, [boostRule]);
    expect(boosted.priority).toBe('urgent');
    expect(boosted.score).toBeGreaterThan(130);
    expect(boosted.status).toBe('open');

    const suppressRule: PreferenceRule = {
      id: 'rule_2',
      ruleType: 'suppress',
      matchField: 'keyword',
      matchValue: 'deploy target',
      priorityOverride: null,
      reason: 'Ignore staging deploy noise',
      active: true,
      createdAt: '2026-12-17T10:00:00Z',
    };
    const hidden = evaluateCardWithRules(card, [suppressRule]);
    expect(hidden.status).toBe('hidden');
    expect(hidden.appliedRuleIds).toContain('rule_2');
  });

  it('filters Tier-1 push notifications strictly, validates push endpoints, and respects PKT quiet hours', () => {
    const store = new Store(':memory:');
    const { card } = store.upsertCard(baseCardInput());

    const daytime = new Date('2026-12-17T10:00:00Z');
    expect(isTier1PushWorthy(card, daytime, { start: 22, end: 7 }).shouldSend).toBe(true);

    const night = new Date('2026-12-17T19:00:00Z');
    expect(isTier1PushWorthy(card, night, { start: 22, end: 7 }).shouldSend).toBe(false);
    expect(
      isTier1PushWorthy({ ...card, priority: 'urgent' }, night, { start: 22, end: 7 }).shouldSend
    ).toBe(true);

    expect(
      isTier1PushWorthy({ ...card, kind: 'tracker_triage' }, daytime, { start: 22, end: 7 })
        .shouldSend
    ).toBe(false);

    // SSRF guard on push endpoints
    expect(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(isValidPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz')).toBe(true);
    expect(isValidPushEndpoint('http://127.0.0.1:8470/api/health')).toBe(false);
    expect(isValidPushEndpoint('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isValidPushEndpoint('https://evil.example.com/hook')).toBe(false);
    store.close();
  });

  it('enforces origin/CSRF security, input validation, outbound safety, and rule deletion reopen via API', async () => {
    const { app, store } = await createApp({ dbPath: ':memory:', disableTimer: true });
    const { card } = store.upsertCard(baseCardInput());

    // 1. Cross-site and untrusted Origin requests are blocked
    const crossSiteRes = await app.inject({
      method: 'GET',
      url: '/api/snapshot',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(crossSiteRes.statusCode).toBe(403);

    const evilOriginRes = await app.inject({
      method: 'POST',
      url: `/api/cards/${card.id}/status`,
      headers: { origin: 'https://evil.example' },
      payload: { status: 'done' },
    });
    expect(evilOriginRes.statusCode).toBe(403);

    // 2. Zod validation returns 400 instead of 500
    const badStatusRes = await app.inject({
      method: 'POST',
      url: `/api/cards/${card.id}/status`,
      payload: { status: 'not_a_status' },
    });
    expect(badStatusRes.statusCode).toBe(400);

    // 3. CLI flag injection rejected on thread configure
    const badFlagRes = await app.inject({
      method: 'POST',
      url: '/api/threads/--help/configure',
      payload: { provider: 'claude', model: 'opus' },
    });
    expect(badFlagRes.statusCode).toBe(400);

    // 4. Outbound draft card rejected by take-default
    const draftCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_draft_card',
      kind: 'outbound_draft',
      reversibleDefault: true,
    }).card;
    const takeDefaultDraft = await app.inject({
      method: 'POST',
      url: `/api/cards/${draftCard.id}/take-default`,
      payload: {},
    });
    expect(takeDefaultDraft.statusCode).toBe(400);

    // 5. Push SSRF rejected with 400
    const ssrfPush = await app.inject({
      method: 'POST',
      url: '/api/push/subscribe',
      payload: {
        endpoint: 'http://127.0.0.1:9999/steal',
        keys: { p256dh: 'abc', auth: 'def' },
      },
    });
    expect(ssrfPush.statusCode).toBe(400);

    // 6. Hide-with-rule persists, and deleting the rule cleanly reopens the card
    const hideRes = await app.inject({
      method: 'POST',
      url: `/api/cards/${card.id}/status`,
      payload: {
        status: 'hidden',
        rememberRule: {
          matchField: 'keyword',
          matchValue: 'deploy target',
          reason: 'Handled automatically by CI',
        },
      },
    });
    expect(hideRes.statusCode).toBe(200);
    const hiddenSnap = hideRes.json().snapshot;
    expect(hiddenSnap.rules).toHaveLength(1);
    const ruleId = hiddenSnap.rules[0].id as string;
    expect(hiddenSnap.cards.find((c: InboxCard) => c.id === card.id).status).toBe('hidden');

    const delRuleRes = await app.inject({ method: 'DELETE', url: `/api/rules/${ruleId}` });
    expect(delRuleRes.statusCode).toBe(200);
    expect(delRuleRes.json().snapshot.cards.find((c: InboxCard) => c.id === card.id).status).toBe(
      'open'
    );

    // 7. Comms request_revision without note returns 400 (never archives!)
    store.upsertCommsItem({
      id: 'comm_test_1',
      workspace: 'workspace-a',
      channel: 'WhatsApp',
      direction: 'outbound_draft',
      state: 'pending_review',
      contact: 'Alex Morgan',
      subject: 'Draft',
      preview: 'Hello',
      fullText: 'Hello there',
      sourceFile: null,
      threadId: 'thread-123',
      threadLink: null,
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z',
    });
    const revBad = await app.inject({
      method: 'POST',
      url: '/api/comms/comm_test_1/confirm',
      payload: { action: 'request_revision', revisionNote: '   ' },
    });
    expect(revBad.statusCode).toBe(400);
    expect(store.getCommsById('comm_test_1')!.state).toBe('pending_review');

    await app.close();
  });
});
