import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { isGitName } from '@dusk/shared';
import { extractStartedThreadId, isValidProjectId } from '../actions/t3-dispatch.js';
import {
  classifyCommsAttention,
  classifyStoredCommsItem,
  collectVaultComms,
  conversationKeyForVaultFile,
  dedupeKeyForVaultFilename,
  extractLastMessages,
  isAutomatedContent,
  isAutomatedSender,
  isClosingAcknowledgment,
  stripHtmlToText,
} from '../collectors/comms.js';
import {
  collectHealthAndUsage,
  isActionableHealthIssue,
  isTrackerAuthError,
} from '../collectors/health.js';
import {
  classifyDefaultAction,
  extractDraftBlocks,
  findDispatchedMessageIndices,
  hashReplyText,
  inferCardKindAndPriority,
  isNoOpAsk,
  normalizeOpenPullRequests,
  parseClosingBlock,
  parseDeadlineToIso,
} from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { normalizeCommsChannel, Store } from '../db.js';
import { createApp } from '../index.js';
import { setPersonTimeZone } from '../person-time.js';
import { validateAndComposeDecisions } from '../services/decisions.js';
import { evaluateCardWithRules } from '../services/preferences.js';
import { isTier1PushWorthy, isValidPushEndpoint } from '../services/push.js';
import { VoiceService } from '../services/voice.js';
import type { CommsItem, InboxCard, PreferenceRule, RuntimeConfig } from '../types.js';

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
**Draft for Quinn Morgan, WhatsApp**

The fix is live on staging now. Ready for your quick check whenever you have 5 minutes.

Used: clients/acme/overview.md (2026-12-17)

NEEDS YOU
Needs operator: review and send draft to Quinn Morgan
Default: wait
    `;
    const drafts = extractDraftBlocks(sample);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].contact).toBe('Quinn Morgan');
    expect(drafts[0].channel).toBe('WhatsApp');
    expect(drafts[0].body).toContain('fix is live on staging');
    expect(drafts[0].body).not.toContain('NEEDS YOU');
  });

  describe('where a draft ends', () => {
    const WORDS = 'Hi Dana, the venue is booked for Friday.';
    const HEAD = '**Draft for Dana Reyes, WhatsApp**\n\n';
    const ASKS = 'Needs operator: none\nDefault: none';
    const bodies = (text: string) => extractDraftBlocks(text).map((d) => d.body);

    it.each(['NEEDS YOU', 'DONE', 'RUNNING', 'FAILED'])('is before the lines of %s, however they are written', (word) => {
      for (const closing of [
        word, `${word}\n${ASKS}`, `**${word}**\n**Needs operator:** none\n**Default:** none`, ` ${word} \r\n${ASKS}`,
        `${word}\n\nI look again at 15:00.\n${ASKS}`, `${word}\nI look again at 15:00.`, `DONE\n${ASKS}\n\n${word}\n${ASKS}`, ASKS,
      ]) expect(bodies(`Here it is.\n\n${HEAD}${WORDS}\n\n${closing}`), closing).toEqual([WORDS]);
    });

    it('holds for each draft before and after them, and nothing else is no draft', () => {
      const mail = '**Draft for Dana Reyes, Email**\n\nHello Dana.';
      expect(bodies(`${HEAD}${WORDS}\n\n${mail}\n\nRUNNING\n${ASKS}`)).toEqual([WORDS, 'Hello Dana.']);
      expect(bodies(`${HEAD}${WORDS}\n\nRUNNING\n${ASKS}\n\n${mail}`)).toEqual([WORDS, 'Hello Dana.']);
      expect(bodies(`${HEAD}RUNNING\n${ASKS}`)).toEqual([]);
    });

    it.each([
      ['a line that starts with the word', 'FAILED payments are back.\nRUNNING costs stay the same.'],
      ['a list with the word as its heading', 'The tests of today:\n\nPASSED\n- sign in\n\nFAILED\n- export\n\nMore tomorrow.'],
      ['the word in a code block', 'The log says:\n\n```\nFAILED\n```'],
    ])('is not at %s', (_name, words) => {
      for (const closing of [`RUNNING\n${ASKS}`, 'RUNNING\nI look again at 15:00.', `DONE\n${ASKS}`, `Used: notes.md\n\nFAILED\n${ASKS}`]) {
        expect(bodies(`${HEAD}${words}\n\n${closing}`), closing).toEqual([words]);
      }
    });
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
title: "Quinn Morgan on WhatsApp, 17 December 2026"
---
# Quinn Morgan on WhatsApp, 17 December 2026

Filed by the WhatsApp bridge in .claude/scripts/whatsapp/.

\`\`\`text
[2026-12-17 22:47:55 +03:00] [id TEST0000000000000001] Quinn Morgan: Can we review the rollout plan?
[2026-12-17 22:50:44 +03:00] [id TEST0000000000000002] Operator: Sure, let us check in the morning.
\`\`\`
`;
    const parsedWa = extractLastMessages(waDoc, 'WhatsApp', ['operator', 'me']);
    expect(parsedWa).not.toBeNull();
    expect(parsedWa!.lastSender).toBe('Operator');
    expect(parsedWa!.isOperatorLast).toBe(true);
    expect(parsedWa!.lastLine).toContain('check in the morning');
    expect(parsedWa!.tailBlock).not.toContain('```');
    expect(parsedWa!.tailBlock).not.toContain('TEST0000000000000001');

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

describe('Comms replies in group conversations', () => {
  const budget = '**Client A**: Operator, will you approve the budget today?';
  const demo = '**Client B**: When is the demo?';
  const answered = '**Teammate**: The demo starts at 3pm.';
  const classify = (...lines: string[]) => classifyCommsAttention({
    channel: 'WhatsApp', operatorNames: ['Operator'], teamMemberNames: ['Teammate', 'Teammate B'],
    parsed: extractLastMessages(lines.join('\n'), 'WhatsApp', ['Operator'])!,
  });

  it.each([
    [demo, answered],
    [demo, '**Operator**: The demo starts at 3pm.'],
    ['**Client B**: Where are the files?', '**Client B**: Never mind, found them.'],
    ['**Client B**: Is the invoice paid?', '**Teammate**: The invoice was already paid. No reply needed on that.'],
    ['**Client B**: Thanks!', '**Teammate**: The invoice was already paid. No reply needed on that.'],
    [demo, '**Client A**: Never mind the budget.'],
  ])('preserves a pending topic across %s and %s', (question, reply) => {
    expect(classify(budget, question, reply)).toEqual({ state: 'needs_reply', direction: 'inbound', waitReason: null });
    expect(classify(budget, question, reply, '**Client B**: Thanks!').state).toBe('needs_reply');
  });

  it.each(['**Client B**: Thank you!', '**Client B**: Thanks!', '**Teammate B**: Got it, thanks'])(
    'preserves confirmed team answers before %s without treating thanks as an answer', (thanks) => {
      expect(classify(demo, answered, thanks).waitReason).toBe('handled_by_team');
      expect(classify(demo, thanks).state).toBe('needs_reply');
      expect(classify(demo, '**Teammate**: I am not sure.', thanks).state).toBe('needs_reply');
      expect(classify(demo, answered, thanks, budget).state).toBe('needs_reply');
    }
  );

  it('lets separate answers and withdrawals resolve their own asks in either order', () => {
    const approval = '**Teammate**: The budget is approved.';
    expect(classify(budget, demo, answered, approval).waitReason).toBe('handled_by_team');
    expect(classify(budget, demo, approval, answered, '**Client B**: Thanks!').waitReason).toBe('handled_by_team');
    expect(classify(budget, demo, answered, '**Operator**: Budget approved.').waitReason).toBe('operator_replied');
    expect(classify(budget, demo, '**Operator**: The demo starts at 3pm.', '**Client B**: [image omitted]').state).toBe('needs_reply');
    expect(classify('**Client A**: I will send the notes.', demo, answered).waitReason).toBe('handled_by_team');
    expect(classify(budget, demo, '**Client A**: Never mind the budget.', answered).waitReason).toBe('handled_by_team');
    expect(classify(demo, answered, '**Client B**: Thanks, can you share the link?').state).toBe('needs_reply');
    expect(classify(budget, '**Client B**: Never mind, found them.').state).toBe('needs_reply');
    expect(classify(demo, '**Client B**: Never mind, found it.').waitReason).toBe('acknowledged');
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

  it.each([
    'none', 'wait', 'wait for your choice', 'I will wait', 'I will wait for your answer.',
    'no default proposed', 'No default', 'wait for operator', 'hold until you reply', 'do not proceed',
    'nothing', 'n/a', 'Do nothing', 'I’ll wait for approval', 'No action needed.',
    'I will not proceed', 'I will take no action.', 'No-op', 'Not applicable',
  ])('takes the non-action %s for no step, and lets the person agree with it', (defaultAction) => {
    const ask = 'Which branch should I use, blue or amber?';
    const absent = { hasDefault: false, defaultAction: '', reversible: false };
    expect(parseClosingBlock(`NEEDS YOU\nNeeds operator: ${ask}\nDefault: ${defaultAction}`)?.items[0]).toMatchObject(absent);
    const items = [{ ask, defaultAction, hasDefault: true, reversible: true, deadlinePkt: null }];
    const store = new Store(':memory:');
    try {
      const card = store.upsertCard({ ...baseCardInput(), items, recommendedDefault: defaultAction }).card;
      expect(card.items[0]).toMatchObject(absent);
      expect(card.recommendedDefault).toBeNull();
      expect(card.reversibleDefault).toBe(false);
      const compose = (choice: 'default' | 'approve') => validateAndComposeDecisions({ ...card, items }, {
        expectedAskMessageId: null,
        decisions: [{ index: 0, choice, expectedDefaultAction: defaultAction }],
      }, '');
      expect(compose('approve')).toMatchObject({ ok: false, status: 400 });
      expect(compose('default')).toMatchObject(/^n\/a|^no default|^not applicable/i.test(defaultAction)
        ? { ok: false, status: 400 }
        : { ok: true, allResolved: true, message: expect.stringMatching(/^Your default is fine: .+[^.]\. Leave it so and ask again only when something changes\.$/) });
    } finally {
      store.close();
    }
  });

  it.each([
    'Who is on call during the cutover?', 'Which branch should I use, blue or amber?',
    'What is the test project ID?', 'What is the target repository?', 'Who will review the article?',
    'Where should we store the logs?', 'When should we schedule the demo?', 'How should we name the column?',
    'X or Y?', 'Should I choose blue or amber?', 'Please pick a region',
  ])('requires an answer or deferral for %s', (ask) => {
    const card = { ...baseCardInput(), id: 'card', updatedAt: '', askMessageId: 'ask',
      items: [{ ask, hasDefault: false, defaultAction: '', reversible: false, deadlinePkt: null }] };
    const compose = (choice: 'approve' | 'override' | 'hold') => validateAndComposeDecisions(card, {
      expectedAskMessageId: 'ask',
      decisions: [{ index: 0, choice, expectedDefaultAction: '', overrideText: 'Blue' }],
    }, '');
    expect(compose('approve')).toMatchObject({ ok: false, status: 400, error: expect.stringMatching(/explicit answer.*override.*defer/i) });
    expect(compose('override')).toMatchObject({ ok: true, allResolved: true, message: 'Blue' });
    expect(compose('hold')).toMatchObject({ ok: true, allResolved: false });
  });

  it.each([
    'Choose blue', 'Choose A', 'Choose the blue branch', 'Can I push, yes or no?',
    'Approve prod-db-cutover', 'Merge org/repo#42', 'Deploy to staging',
    'May I run the rehearsal now?', 'Can I push the hotfix?', 'Should I enable the flag?', 'Shall I delete the old branch?',
  ])('allows explicit approval of %s without accepting a wait default', (ask) => {
    const card = { ...baseCardInput(), id: 'card', updatedAt: '', askMessageId: 'ask',
      items: [{ ask, hasDefault: true, defaultAction: 'I will wait', reversible: true, deadlinePkt: null }] };
    expect(validateAndComposeDecisions(card, {
      expectedAskMessageId: 'ask',
      decisions: [{ index: 0, choice: 'approve', expectedDefaultAction: '' }],
    }, '')).toMatchObject({ ok: true, message: 'Approved. Please proceed.' });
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

  it('filters Tier-1 push notifications strictly, validates push endpoints, and respects quiet hours', () => {
    const store = new Store(':memory:');
    const { card } = store.upsertCard(baseCardInput());
    const quiet = { enabled: true, start: '22:00', end: '07:00', timezone: 'Asia/Karachi' };

    const daytime = new Date('2026-12-17T10:00:00Z');
    expect(isTier1PushWorthy(card, daytime, quiet).shouldSend).toBe(true);

    const night = new Date('2026-12-17T19:00:00Z');
    expect(isTier1PushWorthy(card, night, quiet)).toEqual({ shouldSend: false, reason: 'quiet_hours' });
    expect(isTier1PushWorthy({ ...card, priority: 'urgent' }, night, quiet).shouldSend).toBe(true);
    expect(isTier1PushWorthy({ ...card, kind: 'tracker_triage' }, daytime, quiet).shouldSend).toBe(false);

    // SSRF guard on push endpoints
    expect(isValidPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123')).toBe(true);
    expect(isValidPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz')).toBe(true);
    expect(isValidPushEndpoint('http://127.0.0.1:8470/api/health')).toBe(false);
    expect(isValidPushEndpoint('https://169.254.169.254/latest/meta-data')).toBe(false);
    expect(isValidPushEndpoint('https://evil.example.com/hook')).toBe(false);
    // One whole name of Google's, and nothing that only looks like it or that somebody's own network may answer to
    expect(isValidPushEndpoint('https://jmt17.google.com/fcm/send/abc123')).toBe(true);
    for (const other of [
      'http://jmt17.google.com/fcm/send/abc123', 'https://evil.jmt17.google.com/', 'https://jmt18.google.com/', 'https://www.google.com/',
      'https://google.com/', 'https://jmt17.google.com.example.org/', 'https://xjmt17.google.com/', 'https://jmt17.google.com@example.org/',
      'https://192.168.1.10/', 'https://[fd00::1]/', 'https://localhost/', 'https://router.local/', 'https://permanently-removed.invalid/',
    ]) expect(isValidPushEndpoint(other), other).toBe(false);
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
      contact: 'Quinn Morgan',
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

    // 8. Percent-encoded /%61pi/snapshot cannot bypass cross-site / origin guards
    const encodedBypass = await app.inject({
      method: 'GET',
      url: '/%61pi/snapshot',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(encodedBypass.statusCode).toBe(403);

    // 9. Archived vault comms reopens when a newer inbound message arrives in the same file
    store.upsertCommsItem({
      id: 'comm_vault_1',
      workspace: 'workspace-b',
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Quinn Morgan',
      subject: 'Quinn · 2026-12-17',
      preview: 'Quinn: Morning update',
      fullText: 'Quinn: Morning update',
      sourceFile: '2026-12-17-quinn-whatsapp.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z',
    });
    store.updateCommsState('comm_vault_1', 'archived');
    store.upsertCommsItem({
      id: 'comm_vault_1',
      workspace: 'workspace-b',
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Quinn Morgan',
      subject: 'Quinn · 2026-12-17',
      preview: 'Quinn: Follow-up question at 14:00',
      fullText: 'Quinn: Follow-up question at 14:00',
      sourceFile: '2026-12-17-quinn-whatsapp.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T14:00:00Z',
    });
    expect(store.getCommsById('comm_vault_1')!.state).toBe('needs_reply');

    // 10. Manually dismissed connector alert recovers cleanly and reopens on next outage
    const manualAlert = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_conn_manual',
      kind: 'connector_alert',
      priority: 'urgent',
      basePriority: 'urgent',
      threadId: null,
      threadTitle: null,
      threadLink: null,
    }).card;
    store.updateCardStatus(manualAlert.id, 'done', { resolutionNote: 'marked_done_in_inbox' });
    // Connector recovers
    store.resolveStaleConnectorAlerts(new Set());
    // Connector breaks again next week -> must reopen
    const nextOutage = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_conn_manual',
      kind: 'connector_alert',
      priority: 'urgent',
      basePriority: 'urgent',
      threadId: null,
      threadTitle: null,
      threadLink: null,
    });
    expect(nextOutage.isNew).toBe(true);
    expect(nextOutage.card.status).toBe('open');

    // 11. One-off manual priority override survives reapplyRules
    const prioRes = await app.inject({
      method: 'POST',
      url: `/api/cards/${card.id}/priority`,
      payload: { priority: 'urgent', remember: false },
    });
    expect(prioRes.statusCode).toBe(200);
    expect(prioRes.json().snapshot.cards.find((c: InboxCard) => c.id === card.id).priority).toBe(
      'urgent'
    );
    const afterReapply = await app.inject({ method: 'GET', url: '/api/snapshot' });
    expect(afterReapply.json().cards.find((c: InboxCard) => c.id === card.id).priority).toBe(
      'urgent'
    );

    // 12. Duplicate health check IDs do not crash replaceHealthChecks
    expect(() =>
      store.replaceHealthChecks([
        {
          id: 'dup:check',
          category: 'connector',
          name: 'Check A',
          state: 'ok',
          summary: 'ok',
          detail: null,
          repairHint: null,
          lastCheckedAt: '2026-12-17T10:00:00Z',
          lastSuccessAt: '2026-12-17T10:00:00Z',
        },
        {
          id: 'dup:check',
          category: 'connector',
          name: 'Check A',
          state: 'broken',
          summary: 'broken',
          detail: null,
          repairHint: null,
          lastCheckedAt: '2026-12-17T10:01:00Z',
          lastSuccessAt: null,
        },
      ])
    ).not.toThrow();

    await app.close();
  });

  it('enforces apiToken via Bearer header or HttpOnly session cookie (including percent-encoded URLs)', async () => {
    const prev = process.env.COMMAND_INBOX_API_TOKEN;
    process.env.COMMAND_INBOX_API_TOKEN = 'test-secret-token-123';
    try {
      const { app } = await createApp({ dbPath: ':memory:', disableTimer: true });

      const unauth = await app.inject({ method: 'GET', url: '/api/snapshot' });
      expect(unauth.statusCode).toBe(401);

      const encodedUnauth = await app.inject({ method: 'GET', url: '/%61pi/snapshot' });
      expect(encodedUnauth.statusCode).toBe(401);

      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/session',
        payload: { typed: 'test-secret-token-123' },
      });
      expect(login.statusCode).toBe(200);
      const setCookie = String(login.headers['set-cookie'] ?? '');
      expect(setCookie).toContain('command_inbox_sign_in_');
      expect(setCookie).toContain('HttpOnly');

      const cookiePair = setCookie.split(';')[0];
      const authed = await app.inject({
        method: 'GET',
        url: '/api/snapshot',
        headers: { cookie: cookiePair },
      });
      expect(authed.statusCode).toBe(200);

      await app.close();
    } finally {
      if (prev === undefined) delete process.env.COMMAND_INBOX_API_TOKEN;
      else process.env.COMMAND_INBOX_API_TOKEN = prev;
    }
  });

  it('guards against DNS rebinding, enforces latest priority rule, keeps non-matching hides hidden, and reopens quick repeat asks', async () => {
    const { app, store } = await createApp({ dbPath: ':memory:', disableTimer: true });

    // 1. DNS rebinding Host header rejected with 403
    const rebindRes = await app.inject({
      method: 'GET',
      url: '/api/snapshot',
      headers: { host: 'evil.example:8470' },
    });
    expect(rebindRes.statusCode).toBe(403);

    // 2. Changing priority twice with remember=true: latest choice wins
    const { card } = store.upsertCard(baseCardInput());
    const p1 = await app.inject({
      method: 'POST',
      url: `/api/cards/${card.id}/priority`,
      payload: { priority: 'urgent', remember: true },
    });
    expect(p1.statusCode).toBe(200);
    expect(p1.json().snapshot.cards.find((c: InboxCard) => c.id === card.id).priority).toBe('urgent');

    const p2 = await app.inject({
      method: 'POST',
      url: `/api/cards/${card.id}/priority`,
      payload: { priority: 'low', remember: true },
    });
    expect(p2.statusCode).toBe(200);
    const updatedCard = p2.json().snapshot.cards.find((c: InboxCard) => c.id === card.id) as InboxCard;
    expect(updatedCard.priority).toBe('low');
    expect(p2.json().snapshot.rules.filter((r: PreferenceRule) => r.matchField === 'thread_id')).toHaveLength(1);

    // 3. Raising a low card to normal does not apply a demote penalty
    const lowCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_low_to_normal',
      priority: 'low',
      basePriority: 'low',
      threadId: 'thread-low-1',
    }).card;
    const raiseRes = await app.inject({
      method: 'POST',
      url: `/api/cards/${lowCard.id}/priority`,
      payload: { priority: 'normal', remember: true },
    });
    expect(raiseRes.statusCode).toBe(200);
    const raisedCard = raiseRes
      .json()
      .snapshot.cards.find((c: InboxCard) => c.id === lowCard.id) as InboxCard;
    expect(raisedCard.priority).toBe('normal');
    expect(raisedCard.score).toBeGreaterThanOrEqual(60);

    // 4. Hiding with remember + edited non-matching keyword keeps the card hidden
    const hideCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_nonmatch_hide',
      threadId: 'thread-hide-1',
    }).card;
    const hideRes = await app.inject({
      method: 'POST',
      url: `/api/cards/${hideCard.id}/status`,
      payload: {
        status: 'hidden',
        rememberRule: {
          matchField: 'keyword',
          matchValue: 'totally_unrelated_phrase_xyz',
          reason: 'Skip unrelated alerts',
        },
      },
    });
    expect(hideRes.statusCode).toBe(200);
    expect(hideRes.json().snapshot.cards.find((c: InboxCard) => c.id === hideCard.id).status).toBe(
      'hidden'
    );

    // 5. One-off manual priority preserves BOTH priority AND score across upsertCard
    const manualCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_manual_score',
      priority: 'low',
      basePriority: 'low',
      score: 35,
      threadId: 'thread-manual-1',
    }).card;
    await app.inject({
      method: 'POST',
      url: `/api/cards/${manualCard.id}/priority`,
      payload: { priority: 'urgent', remember: false },
    });
    const afterSyncUpsert = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_manual_score',
      priority: 'low',
      basePriority: 'low',
      score: 35,
      threadId: 'thread-manual-1',
    }).card;
    expect(afterSyncUpsert.priority).toBe('urgent');
    expect(afterSyncUpsert.score).toBe(110);

    // 6. Agent repeating the same question 10 seconds after resolution reopens cleanly
    const repeatCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_quick_repeat',
      threadId: 'thread-repeat-1',
      askCreatedAt: '2026-12-17T10:00:00Z',
    }).card;
    store.updateCardStatus(repeatCard.id, 'done', { resolutionNote: 'answered' });
    const resolvedAtMs = Date.parse(store.getCardById(repeatCard.id)!.resolvedAt!);
    const tenSecLaterIso = new Date(resolvedAtMs + 10_000).toISOString();
    const reopened = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_quick_repeat',
      threadId: 'thread-repeat-1',
      askCreatedAt: tenSecLaterIso,
    });
    expect(reopened.isNew).toBe(true);
    expect(reopened.card.status).toBe('open');

    // 7. Failed health source prefix protects open connector alerts from false recovery
    const connAlert = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_wattson_fail',
      kind: 'connector_alert',
      sourceRef: 'health:wattson:units',
      threadId: null,
    }).card;
    store.resolveStaleConnectorAlerts(new Set(), ['health:wattson:']);
    expect(store.getCardById(connAlert.id)!.status).toBe('open');

    // 8. Retiring superseded T3 drafts archives old revisions for same contact, preserves unrelated drafts
    store.upsertCommsItem({
      id: 'draft_old_1',
      workspace: 'workspace-a',
      channel: 'WhatsApp',
      direction: 'outbound_draft',
      state: 'pending_review',
      contact: 'Quinn Morgan',
      subject: 'Draft v1',
      preview: 'v1',
      fullText: 'v1',
      sourceFile: null,
      threadId: 'thread-123',
      threadLink: null,
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z',
    });
    store.upsertCommsItem({
      id: 'draft_other_contact',
      workspace: 'workspace-a',
      channel: 'WhatsApp',
      direction: 'outbound_draft',
      state: 'pending_review',
      contact: 'Jordan Lee',
      subject: 'Draft for Jordan',
      preview: 'hello',
      fullText: 'hello',
      sourceFile: null,
      threadId: 'thread-123',
      threadLink: null,
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z',
    });
    store.retireSupersededThreadDrafts(
      [{ id: 'draft_new_2', threadId: 'thread-123', contact: 'Quinn Morgan' }],
      new Map()
    );
    expect(store.getCommsById('draft_old_1')!.state).toBe('archived');
    expect(store.getCommsById('draft_other_contact')!.state).toBe('pending_review');

    // 9. Multi-card thread does not wipe sibling asks on a single human reply until DONE
    const multi1 = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_multi_1',
      threadId: 'thread-multi',
      askCreatedAt: '2026-12-17T10:00:00Z',
    }).card;
    const multi2 = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_multi_2',
      threadId: 'thread-multi',
      askCreatedAt: '2026-12-17T10:01:00Z',
    }).card;
    store.resolveAnsweredT3Cards(new Map([['thread-multi', '2026-12-17T10:05:00Z']]));
    expect(store.getCardById(multi1.id)!.status).toBe('open');
    expect(store.getCardById(multi2.id)!.status).toBe('open');
    // Once agent emits DONE after both asks, both resolve cleanly
    store.resolveAnsweredT3Cards(
      new Map(),
      new Map([['thread-multi', '2026-12-17T10:06:00Z']])
    );
    expect(store.getCardById(multi1.id)!.status).toBe('done');
    expect(store.getCardById(multi2.id)!.status).toBe('done');

    // 10. Single-card thread stamps resolved_at with replyAt (not wall-clock sync time) so quick re-ask reopens
    const quickCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_reply_at_ts',
      threadId: 'thread-single-ts',
      askCreatedAt: '2026-12-17T10:00:00Z',
    }).card;
    store.resolveAnsweredT3Cards(new Map([['thread-single-ts', '2026-12-17T10:00:10Z']]));
    expect(store.getCardById(quickCard.id)!.resolvedAt).toBe('2026-12-17T10:00:10Z');
    const reAsked = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_reply_at_ts',
      threadId: 'thread-single-ts',
      askCreatedAt: '2026-12-17T10:00:20Z',
    });
    expect(reAsked.isNew).toBe(true);
    expect(reAsked.card.status).toBe('open');

    // 11. listSnapshotCards bounds resolved cards and truncates oversized archive bodies
    const longDone = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_long_done',
      body: 'x'.repeat(8000),
      status: 'done',
      threadId: null,
    }).card;
    const snapCard = store.listSnapshotCards(60).find((c) => c.id === longDone.id)!;
    expect(snapCard.body.length).toBeLessThan(4100);

    await app.close();
  });

  it('filters no-op asks safely, enforces outbound_draft gates, matches dispatched replies by time window, and preserves sibling asks', () => {
    // The replies below are from 16 December, and the store looks 14 days back from today.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-18T12:00:00.000Z') });
    onTestFinished(() => { vi.useRealTimers(); });

    // 1. No-op Needs operator lines require a clause boundary; real asks starting with None/Nothing/No action stay intact
    expect(isNoOpAsk('None; the growth thread stays fully autonomous.')).toBe(true);
    expect(isNoOpAsk('None right now; wait roughly 10 minutes for transcript.')).toBe(true);
    expect(isNoOpAsk('No action needed right now.')).toBe(true);
    expect(isNoOpAsk('nothing unless you want #234 at 09:00; press Retry before 08:15.')).toBe(false);
    expect(isNoOpAsk('None, but run `aws sso login` before 10:00 so the deploy can continue')).toBe(false);
    expect(isNoOpAsk('None of the three PRs pass CI, choose which to revert.')).toBe(false);
    expect(isNoOpAsk('None of the migrations applied; pick rollback or retry.')).toBe(false);
    expect(isNoOpAsk('Nothing could build because the lockfile is corrupt.')).toBe(false);
    expect(isNoOpAsk('No action was taken because deployment timed out.')).toBe(false);

    const noOpBlock = parseClosingBlock(
      'Status update.\n\nNEEDS YOU\nNeeds operator: None; rollout is on track.\nDefault: continue monitoring.'
    );
    expect(noOpBlock).not.toBeNull();
    expect(noOpBlock!.hadExplicitAskLine).toBe(true);
    expect(noOpBlock!.items).toHaveLength(0);

    // 2. Outbound asks without **Draft for** still classify as outbound_draft and never become reversible defaults,
    // while passive channel mentions and internal engineering asks stay decision / pr_review
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Pull the EIN from your 3 November WhatsApp chat', false)
    ).toEqual({ kind: 'decision', priority: 'normal' });
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Reply to the review comments on PR #12?', false)
    ).toEqual({ kind: 'pr_review', priority: 'high' });
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Message the team about the freeze', false)
    ).toEqual({ kind: 'decision', priority: 'normal' });
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Post the status update on Plane', false)
    ).toEqual({ kind: 'decision', priority: 'normal' });
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Send the message to Quinn on WhatsApp', false)
    ).toEqual({ kind: 'outbound_draft', priority: 'high' });
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Ask Sara on WhatsApp whether Thursday works', false)
    ).toEqual({ kind: 'outbound_draft', priority: 'high' });
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Reply to Avery on the invoice thread', false)
    ).toEqual({ kind: 'outbound_draft', priority: 'high' });
    expect(
      inferCardKindAndPriority(
        'NEEDS YOU',
        'Send a WhatsApp to the client confirming the Thursday call',
        false
      )
    ).toEqual({ kind: 'outbound_draft', priority: 'high' });
    expect(
      inferCardKindAndPriority('NEEDS YOU', 'Reply to the client with the updated schedule', false)
    ).toEqual({ kind: 'outbound_draft', priority: 'high' });
    const outboundDefaultBlock = parseClosingBlock(
      'NEEDS YOU\nNeeds operator: Ask Sara on WhatsApp whether Thursday works\nDefault: Ask her at 10:00 PKT'
    );
    expect(outboundDefaultBlock!.items[0].reversible).toBe(false);

    const store = new Store(':memory:');

    // 3. Dispatched reply matching handles exact messageId, delayed turns (e.g. 5 min),
    // chronological 1-to-1 binding, scrolled-off 30-msg window, and later direct T3 replies
    const h = hashReplyText('  Proceed.  ');
    store.recordDispatchedReply('thread-hq', 'card_1', h, '2026-12-16T10:00:00.000Z');
    store.recordDispatchedReply('thread-hq', 'card_2', hashReplyText('Queued'), '2026-12-16T11:00:00.000Z', 'msg_exact_99');
    const threadDispatched = store.getRecentDispatchedReplies(14).get('thread-hq');
    expect(threadDispatched).toBeDefined();

    const matched = findDispatchedMessageIndices(
      [
        // Index 0: delayed 5-minute inbox echo of "Proceed." -> matched & consumed
        { message_id: 'm1', role: 'user', created_by: 'agent', created_at: '2026-12-16T10:05:00.000Z', text: 'Proceed.' },
        // Index 1: operator types "Proceed." directly in T3 2 minutes later -> NOT matched (already consumed!)
        { message_id: 'm2', role: 'user', created_by: 'user', created_at: '2026-12-16T10:07:00.000Z', text: 'Proceed.' },
        // Index 2: exact message_id match even hours later -> matched unconditionally
        { message_id: 'msg_exact_99', role: 'user', created_by: 'user', created_at: '2026-12-16T15:00:00.000Z', text: 'Queued' },
        // Index 3: direct T3 "Proceed." 40 minutes later -> NOT matched (outside +10m window)
        { message_id: 'm4', role: 'user', created_by: 'user', created_at: '2026-12-16T10:40:00.000Z', text: 'Proceed.' },
      ],
      threadDispatched
    );
    expect(matched.has(0)).toBe(true);
    expect(matched.has(1)).toBe(false);
    expect(matched.has(2)).toBe(true);
    expect(matched.has(3)).toBe(false);

    // Full 30-message window whose earliest message is after the 10:00 dispatch does not swallow a 10:06 direct T3 reply
    const busyWindow = Array.from({ length: 30 }, (_, idx) => ({
      message_id: `busy_${idx}`,
      role: idx === 29 ? 'user' : 'assistant',
      created_by: idx === 29 ? 'user' : 'assistant',
      created_at: new Date(Date.parse('2026-12-16T10:03:00.000Z') + idx * 6000).toISOString(),
      text: idx === 29 ? 'Proceed.' : `Turn ${idx}`,
    }));
    const busyMatched = findDispatchedMessageIndices(busyWindow, [
      { messageHash: h, messageId: null, createdAtMs: Date.parse('2026-12-16T10:00:00.000Z') },
    ]);
    expect(busyMatched.size).toBe(0);

    // 4. Multi-card sibling asks survive direct human check-ins without DONE, and resolve cleanly once DONE arrives
    const oldAsk1 = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_hq_old_1',
      threadId: 'thread-hq-cycle',
      askCreatedAt: '2026-12-18T01:00:00Z',
    }).card;
    const oldAsk2 = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_hq_old_2',
      threadId: 'thread-hq-cycle',
      askCreatedAt: '2026-12-18T01:05:00Z',
    }).card;
    const currentAsk = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_hq_cur_1',
      threadId: 'thread-hq-cycle',
      askCreatedAt: '2026-12-18T02:05:00Z',
    }).card;
    // Human types "update?" at 01:30 without agent emitting DONE -> all open asks remain open
    store.resolveAnsweredT3Cards(
      new Map([['thread-hq-cycle', '2026-12-18T01:30:00Z']]),
      new Map()
    );
    expect(store.getCardById(oldAsk1.id)!.status).toBe('open');
    expect(store.getCardById(oldAsk2.id)!.status).toBe('open');
    expect(store.getCardById(currentAsk.id)!.status).toBe('open');
    // Explicit DONE at 02:00 resolves earlier cycle asks (01:00, 01:05) while preserving 02:05 ask
    store.resolveAnsweredT3Cards(
      new Map([['thread-hq-cycle', '2026-12-18T02:02:00Z']]),
      new Map([['thread-hq-cycle', '2026-12-18T02:00:00Z']])
    );
    expect(store.getCardById(oldAsk1.id)!.status).toBe('done');
    expect(store.getCardById(oldAsk2.id)!.status).toBe('done');
    expect(store.getCardById(currentAsk.id)!.status).toBe('open');

    // 5. Legacy no-op open T3 cards auto-clean without touching real asks or failed_run cards
    const legacyNoOp = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_legacy_noop',
      threadId: 'thread-noop',
      summary: 'None; waiting for CI to finish.',
    }).card;
    const failedRunCard = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_failed_nothing',
      kind: 'failed_run',
      threadId: 'thread-failed',
      summary: 'Nothing: lockfile parse error.',
    }).card;
    expect(store.resolveNoOpOpenT3Cards(isNoOpAsk)).toBe(1);
    expect(store.getCardById(legacyNoOp.id)!.status).toBe('done');
    expect(store.getCardById(failedRunCard.id)!.status).toBe('open');
    expect(store.getCardById(currentAsk.id)!.status).toBe('open');

    // 6. Seamless classifier migration updates fingerprint/kind in place without duplicating cards
    const migratedBefore = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_old_kind_draft',
      kind: 'outbound_draft',
      threadId: 'thread-migrate',
      askCreatedAt: '2026-12-18T03:00:00Z',
      summary: 'Pull EIN from old WhatsApp chat',
    }).card;
    const migratedAfter = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_new_kind_decision',
      kind: 'decision',
      threadId: 'thread-migrate',
      askCreatedAt: '2026-12-18T03:00:00Z',
      summary: 'Pull EIN from old WhatsApp chat',
    });
    expect(migratedAfter.card.id).toBe(migratedBefore.id);
    expect(migratedAfter.card.kind).toBe('decision');
    expect(store.listCards('open').filter((c) => c.threadId === 'thread-migrate')).toHaveLength(1);

    store.close();
  });

  it('deduplicates hourly vault snapshots, strips email HTML/quotes, summarizes calls, and validates thread launch inputs', async () => {
    // 1. Scheduled snapshot dedupe keys collapse -HH00 / -HHMMSS on snapshot feeds without colliding unrelated numbered files
    expect(dedupeKeyForVaultFilename('2026-12-18-client-missive-tech-0500.md')).toBe(
      '2026-12-18-client-missive-tech'
    );
    expect(dedupeKeyForVaultFilename('2026-12-18-client-missive-tech-1200.md')).toBe(
      '2026-12-18-client-missive-tech'
    );
    expect(dedupeKeyForVaultFilename('2026-12-18-acme-zoho-inbox-080026.md')).toBe(
      '2026-12-18-acme-zoho-inbox'
    );
    // Unrelated numbered notes and WhatsApp logs keep their exact filename
    expect(dedupeKeyForVaultFilename('2026-12-18-acme-invoice-2031.md')).not.toBe(
      dedupeKeyForVaultFilename('2026-12-18-acme-invoice-2045.md')
    );
    expect(dedupeKeyForVaultFilename('2026-12-18-client-whatsapp.md')).toBe(
      '2026-12-18-client-whatsapp.md'
    );

    // 2. Email HTML stripping drops style/script/quoted blockquotes, ignores Outlook quoted From:, and keeps forwarded fallback
    const cleanedEmail = stripHtmlToText(
      '<style>.x{color:red}</style><p>Hi team &amp; partners,</p><p>Please review the Q4 budget.</p><blockquote><p>On Mon wrote: old quoted thread</p></blockquote>'
    );
    expect(cleanedEmail).toContain('Hi team & partners,');
    expect(cleanedEmail).toContain('Please review the Q4 budget.');
    expect(cleanedEmail).not.toContain('old quoted thread');
    expect(cleanedEmail).not.toContain('color:red');

    const forwardedOnly = stripHtmlToText('<blockquote><p>Forwarded contract attached.</p></blockquote>');
    expect(forwardedOnly).toContain('Forwarded contract attached.');

    const quotedReplyEmail = `---
source: gmail
title: Client Reply
---
- Sender: Casey <casey@acme.example>
- Subject: Launch timeline

From the call notes we agreed on Thursday.

On Tue, 17 Dec 2026 Quinn wrote:
From: Quinn <quinn@team.example>
Subject: Old thread
Sounds good!
`;
    const parsedQuotedEmail = extractLastMessages(
      quotedReplyEmail,
      'Email',
      ['Quinn'],
      'quinn@team.example'
    );
    expect(parsedQuotedEmail).not.toBeNull();
    expect(parsedQuotedEmail!.lastSender).toContain('Casey');
    expect(parsedQuotedEmail!.isOperatorLast).toBe(false);
    // Plain-text quoted reply chain must be stripped from tailBlock too
    expect(parsedQuotedEmail!.tailBlock).toContain('From the call notes we agreed on Thursday.');
    expect(parsedQuotedEmail!.tailBlock).not.toContain('On Tue, 17 Dec 2026 Quinn wrote:');
    expect(parsedQuotedEmail!.tailBlock).not.toContain('Sounds good!');

    // External contact sharing operator first name (quinn@client.example) must stay inbound (isOperatorLast = false)
    const externalSameFirstName = `---
source: gmail
title: External Inquiry
---
- Sender: Quinn <quinn@client.example>
- Subject: Project scope

Can we review the milestone schedule?
`;
    const parsedExt = extractLastMessages(
      externalSameFirstName,
      'Email',
      ['Quinn'],
      'quinn@team.example'
    );
    expect(parsedExt).not.toBeNull();
    expect(parsedExt!.isOperatorLast).toBe(false);

    // Operator display name with email still matches when operatorEmail is unset (never drops to needs_reply)
    const operatorNoEmailConfig = extractLastMessages(
      `---\nsource: zoho-mail\ntitle: Update\n---\n- Sender: Test Operator <inbox@example.invalid>\n\nSent the deck.`,
      'Email',
      ['Test Operator'],
      ''
    );
    expect(operatorNoEmailConfig).not.toBeNull();
    expect(operatorNoEmailConfig!.isOperatorLast).toBe(true);

    // Missive plain text with literal '<' and '>' is NEVER mangled as HTML
    const missiveMath = `---\ntitle: Budget Missive\n---\n~~~json\n{"external_messages":[{"delivered_at":1766041200,"from_field":{"name":"Taylor"},"preview":"Budget < 5k, delivery > Friday"}]}\n~~~`;
    const parsedMath = extractLastMessages(missiveMath, 'Missive', ['Quinn']);
    expect(parsedMath).not.toBeNull();
    expect(parsedMath!.lastLine).toBe('Budget < 5k, delivery > Friday');

    const zohoNote = `---
source: zoho-mail
title: Acme Partner Update
---
- Sender: Casey <casey@acme.example>
- Subject: Launch timeline

~~~json
{"htmlContent":"<div><p>Can we move the launch to Thursday?</p><blockquote><p>Previous quote</p></blockquote></div>"}
~~~`;
    const parsedEmail = extractLastMessages(zohoNote, 'Email', ['Quinn'], 'quinn@team.example');
    expect(parsedEmail).not.toBeNull();
    expect(parsedEmail!.lastSender).toContain('Casey');
    expect(parsedEmail!.tailBlock).toContain('Can we move the launch to Thursday?');
    expect(parsedEmail!.tailBlock).not.toContain('Previous quote');
    expect(parsedEmail!.isOperatorLast).toBe(false);

    // 3. Call recording parser extracts summary bullets and omits raw transcript wall
    const callNote = `---
channel: call-recording
title: Weekly Sync
---
# Weekly Sync, 18 December 2026

Summary intro paragraph for the weekly call.

## What was said

1. **Shipping plan locked.** Move staging release to Friday morning.
2. **Billing audit.** Reconcile invoices next week.

## Full transcript

00:00 Speaker A: This raw transcript wall should not appear in the preview card.
`;
    const parsedCall = extractLastMessages(callNote, 'Calls', ['Quinn']);
    expect(parsedCall).not.toBeNull();
    expect(parsedCall!.lastLine).toContain('Shipping plan locked.');
    expect(parsedCall!.tailBlock).toContain('Billing audit.');
    expect(parsedCall!.tailBlock).not.toContain('raw transcript wall');

    // 4. Temp vault scan deduplicates hourly snapshots, parses Email + Calls, and skips rollups/metadata/drafts
    const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-vault-'));
    try {
      const meetingsDir = path.join(tmpVault, 'meetings');
      fs.mkdirSync(meetingsDir, { recursive: true });
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-client-missive-team-1200.md'),
        '---\ntitle: Client Missive\n---\nNewer 12:00 snapshot.'
      );
      // Rewrite older -0500 snapshot with a newer mtime than -1200; -1200 must still win!
      const olderSnapPath = path.join(meetingsDir, '2026-12-18-client-missive-team-0500.md');
      fs.writeFileSync(
        olderSnapPath,
        '---\ntitle: Client Missive\n---\nOlder 05:00 snapshot.'
      );
      const futureTime = new Date(Date.now() + 5000);
      fs.utimesSync(olderSnapPath, futureTime, futureTime);

      // Empty newest snapshot (-1300) falls back cleanly to valid -1200 snapshot
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-client-missive-team-1300.md'),
        '---\ntitle: Client Missive\n---\n'
      );

      // Long frontmatter (>2 KiB) must NOT skip call recordings
      const longFrontmatterCall = `---\ntype: meeting\nnotes: "${'x'.repeat(2200)}"\nchannel: call-recording\ntitle: Long Frontmatter Call\n---\n# Long Frontmatter Call\n\n## What was said\n\n1. **Action locked.** Ship release Friday.\n`;
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-acme-sync.md'),
        longFrontmatterCall
      );
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-client-zoho-0600.md'),
        zohoNote
      );
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-client-call-1-transcript.md'),
        callNote
      );
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-business-github-current-1200.md'),
        '---\ntitle: GitHub Rollup\n---\nRollup body.'
      );
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-drive-audio-metadata-1200.md'),
        '---\ntitle: Audio Metadata\n---\nMetadata.'
      );
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-internal-drafts-whatsapp.md'),
        '---\ninternal: true\n---\nInternal note.'
      );

      // Non-comms generic notes (>65 of them) must NEVER crowd out real conversations
      for (let i = 0; i < 65; i++) {
        fs.writeFileSync(
          path.join(meetingsDir, `2026-12-18-generic-note-${String(i).padStart(2, '0')}.md`),
          `---\ntitle: Generic Note ${i}\n---\nInternal meeting note without comms channel.`
        );
      }

      const res = collectVaultComms({
        port: 8470,
        host: '127.0.0.1',
        tailscaleUrl: '',
        apiToken: null,
        t3EnvironmentId: 'env-test',
        t3HistoryBin: '/bin/false',
        t3CliBin: '/bin/false',
        t3WatchEntry: '',
        wattsonDir: '',
        vaultDir: tmpVault,
        linearEnvFile: '',
        linearEnvVar: '',
        planeEnvFile: '',
        planeBaseUrl: '',
        planeWorkspaceSlug: '',
        operatorNames: ['Quinn'],
        operatorEmail: 'quinn@team.example',
        excludeThreadTitlePatterns: [],
        metaThreadTitlePatterns: [],
        prReviewerRules: [],
        quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null },
        workspaces: [
          {
            id: 'general',
            label: 'General',
            threadTitlePatterns: [],
            commsFilePatterns: [],
            trackerSources: [],
          },
        ],
      });

      expect(res.scannedOk).toBe(true);
      expect(res.items).toHaveLength(4);
      const channels = res.items.map((i) => i.channel).sort();
      expect(channels).toEqual(['Calls', 'Calls', 'Email', 'Missive']);
      const missive = res.items.find((i) => i.channel === 'Missive')!;
      expect(missive.fullText).toContain('Newer 12:00 snapshot.');
    } finally {
      fs.rmSync(tmpVault, { recursive: true, force: true });
    }

    // 5. Store preserves archived state across identical hourly refreshes, call mtime touches, and snapshot ID migrations
    const store = new Store(':memory:');
    store.upsertCommsItem({
      id: 'comm_old_hourly',
      workspace: 'general',
      channel: 'Missive',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Client',
      subject: 'Old snapshot',
      preview: 'Client: Same message',
      fullText: 'Client: Same message',
      sourceFile: '2026-12-18-client-missive-0500.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T05:00:00Z',
      updatedAt: '2026-12-18T05:00:00Z',
    });
    store.updateCommsState('comm_old_hourly', 'archived');
    // Migrating to new deduplicated ID with identical content preserves 'archived'
    store.upsertCommsItem({
      id: 'comm_new_dedup',
      workspace: 'general',
      channel: 'Missive',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Client',
      subject: 'Newer snapshot',
      preview: 'Client: Same message',
      fullText: 'Client: Same message',
      sourceFile: '2026-12-18-client-missive-1200.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T12:00:00Z',
      updatedAt: '2026-12-18T12:00:00Z',
    });
    expect(store.getCommsById('comm_new_dedup')!.state).toBe('archived');

    // Archived Call summary stays archived even if git pull updates mtime/updatedAt
    store.upsertCommsItem({
      id: 'comm_call_1',
      workspace: 'general',
      channel: 'Calls',
      direction: 'inbound',
      state: 'waiting',
      contact: 'Client Call',
      subject: 'Client Call · 2026-12-18',
      preview: 'Summary bullet',
      fullText: 'Summary bullet',
      sourceFile: '2026-12-18-client-call-1-transcript.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T10:00:00Z',
      updatedAt: '2026-12-18T10:00:00Z',
    });
    store.updateCommsState('comm_call_1', 'archived');
    store.upsertCommsItem({
      id: 'comm_call_1',
      workspace: 'general',
      channel: 'Calls',
      direction: 'inbound',
      state: 'waiting',
      contact: 'Client Call',
      subject: 'Client Call · 2026-12-18',
      preview: 'Summary bullet updated',
      fullText: 'Summary bullet updated',
      sourceFile: '2026-12-18-client-call-1-transcript.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T12:00:00Z',
      updatedAt: '2026-12-18T12:00:00Z',
    });
    expect(store.getCommsById('comm_call_1')!.state).toBe('archived');

    store.upsertCommsItem({
      id: 'draft_keep_me',
      workspace: 'general',
      channel: 'WhatsApp',
      direction: 'outbound_draft',
      state: 'pending_review',
      contact: 'Client',
      subject: 'Draft',
      preview: 'hello',
      fullText: 'hello',
      sourceFile: null,
      threadId: 'thread-1',
      threadLink: null,
      createdAt: '2026-12-18T06:00:00Z',
      updatedAt: '2026-12-18T06:00:00Z',
    });
    // Longer-prefix sibling topic (-missive-ops-0900) must NOT leak archived state into -missive-1200
    store.upsertCommsItem({
      id: 'comm_sibling_topic',
      workspace: 'general',
      channel: 'Missive',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Client Ops',
      subject: 'Ops snapshot',
      preview: 'Client: Ops update',
      fullText: 'Client: Ops update',
      sourceFile: '2026-12-18-acme-missive-tech-ops-0900.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T09:00:00Z',
      updatedAt: '2026-12-18T09:00:00Z',
    });
    store.updateCommsState('comm_sibling_topic', 'archived');
    store.upsertCommsItem({
      id: 'comm_shorter_topic',
      workspace: 'general',
      channel: 'Missive',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Client Tech',
      subject: 'Tech snapshot',
      preview: 'Client: Tech update',
      fullText: 'Client: Tech update',
      sourceFile: '2026-12-18-acme-missive-tech-1200.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T12:00:00Z',
      updatedAt: '2026-12-18T12:00:00Z',
    });
    expect(store.getCommsById('comm_shorter_topic')!.state).toBe('needs_reply');

    // Older unanswered / archived conversations outside the current scan must NEVER be deleted by snapshot pruning
    store.upsertCommsItem({
      id: 'comm_older_needs_reply',
      workspace: 'general',
      channel: 'WhatsApp',
      direction: 'inbound',
      state: 'needs_reply',
      contact: 'Older Client',
      subject: 'Older Client · 2026-12-01',
      preview: 'Still waiting',
      fullText: 'Still waiting',
      sourceFile: '2026-12-01-older-whatsapp.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    });

    // Only the superseded -0500 snapshot for the exact active dedupeKey is pruned
    expect(
      store.pruneSupersededVaultSnapshots([
        { id: 'comm_new_dedup', sourceFile: '2026-12-18-client-missive-1200.md' },
        { id: 'comm_call_1', sourceFile: '2026-12-18-client-call-1-transcript.md' },
      ])
    ).toBe(1);
    expect(store.getCommsById('comm_old_hourly')).toBeNull();
    expect(store.getCommsById('comm_older_needs_reply')).not.toBeNull();
    expect(store.getCommsById('comm_sibling_topic')).not.toBeNull();
    expect(store.getCommsById('draft_keep_me')).not.toBeNull();

    // extractStartedThreadId handles progress text, prefers thread.id over command id, and rejects "OK"
    expect(extractStartedThreadId('Creating thread...\n{"threadId":"thread:abc123"}\n')).toBe(
      'thread:abc123'
    );
    expect(
      extractStartedThreadId('{"id":"cmd_8f2a","thread":{"id":"thread:real-99"}}')
    ).toBe('thread:real-99');
    expect(extractStartedThreadId('Started\nOK\n')).toBeNull();

    store.replaceProjects([
      {
        id: 'proj_1',
        title: 'Alpha App',
        workspace: 'workspace-a',
        defaultProvider: 'claude-primary',
        defaultModel: 'claude-opus-5-5',
      },
    ]);
    expect(store.listProjects()).toHaveLength(1);
    expect(store.listProjects()[0].title).toBe('Alpha App');
    store.close();

    // 6. Git ref & project id validation + POST /api/threads/start security guards
    expect(isValidProjectId('mcp:a080c0da-7b39-451c-964e-482be650f461')).toBe(true);
    expect(isValidProjectId('.')).toBe(false);
    expect(isValidProjectId('../etc')).toBe(false);
    expect(isValidProjectId('--help')).toBe(false);
    expect(isGitName('origin/main')).toBe(true);
    expect(isGitName('feat/my-branch')).toBe(true);
    expect(isGitName('-flag')).toBe(false);
    expect(isGitName('main..evil')).toBe(false);
    expect(isGitName('refs/heads/foo.lock')).toBe(false);

    const { app } = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      configOverride: {
        apiToken: null,
        t3HistoryBin: '/nonexistent/t3-history',
        t3CliBin: '/bin/false',
      },
    });
    // Reject path-like projectId (400)
    const badProj = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: '.', message: 'hello' },
    });
    expect(badProj.statusCode).toBe(400);

    // Reject provider without model (400)
    const unpairedProvider = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj_123', message: 'hello', provider: 'claude-primary' },
    });
    expect(unpairedProvider.statusCode).toBe(400);

    // Reject branch without worktree (400)
    const branchWithoutWorktree = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj_123', message: 'hello', branch: 'feat/test' },
    });
    expect(branchWithoutWorktree.statusCode).toBe(400);

    // Start nothing when T3's history cannot say whether the project is excluded
    const failClosedProj = await app.inject({
      method: 'POST',
      url: '/api/threads/start',
      payload: { projectId: 'proj_123', message: 'hello' },
    });
    expect(failClosedProj.statusCode).toBe(503);
    expect(failClosedProj.json()).toMatchObject({ dispatchFailedBeforeDelivery: true });

    await app.close();
  });

  it('extracts rich open pull request snapshot metadata (CI checks, draft, review decision, diff stats)', () => {
    const prs = normalizeOpenPullRequests(
      [
        {
          repository: 'org/service-api',
          number: 42,
          url: 'https://github.com/org/service-api/pull/42',
          snapshot: {
            state: 'OPEN',
            title: 'feat: add retry jitter',
            headBranch: 'feat/retry-jitter',
            isDraft: false,
            checksState: 'failing',
            reviewDecision: 'changes-requested',
            mergeability: 'CONFLICTING',
            additions: 120,
            deletions: 35,
            changedFiles: 4,
            updatedAt: '2026-12-18T10:00:00Z',
          },
        },
        {
          repository: 'org/web-app',
          number: 99,
          url: 'https://github.com/org/web-app/pull/99',
          snapshot: {
            state: 'OPEN',
            title: 'wip: dashboard filters',
            isDraft: true,
            checksState: 'success',
            reviewDecision: 'APPROVED',
            additions: 18,
            deletions: 2,
          },
        },
        {
          repository: 'org/timeout-repo',
          number: 55,
          url: 'https://github.com/org/timeout-repo/pull/55',
          snapshot: {
            state: 'OPEN',
            title: 'chore: flaky integration test',
            checksState: 'TIMED_OUT',
          },
        },
        {
          repository: 'org/closed-repo',
          number: 7,
          url: 'https://github.com/org/closed-repo/pull/7',
          snapshot: {
            state: 'MERGED',
            title: 'already merged',
          },
        },
      ],
      {
        port: 8470,
        host: '127.0.0.1',
        tailscaleUrl: '',
        apiToken: null,
        t3EnvironmentId: 'env-test',
        t3HistoryBin: '/bin/false',
        t3CliBin: '/bin/false',
        t3WatchEntry: '',
        wattsonDir: '',
        vaultDir: '',
        linearEnvFile: '',
        linearEnvVar: '',
        planeEnvFile: '',
        planeBaseUrl: '',
        planeWorkspaceSlug: '',
        operatorNames: [],
        operatorEmail: '',
        excludeThreadTitlePatterns: [],
        metaThreadTitlePatterns: [],
        prReviewerRules: [{ repoPattern: 'service-api', label: 'Lead reviewer' }],
        quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null },
        workspaces: [],
      }
    );

    expect(prs).toHaveLength(3);
    expect(prs[0]).toMatchObject({
      repository: 'org/service-api',
      number: 42,
      title: 'feat: add retry jitter',
      headBranch: 'feat/retry-jitter',
      isDraft: false,
      checksState: 'failing',
      reviewDecision: 'changes-requested',
      waitingOn: 'Changes requested',
      additions: 120,
      deletions: 35,
      changedFiles: 4,
    });
    expect(prs[1]).toMatchObject({
      repository: 'org/web-app',
      number: 99,
      isDraft: true,
      checksState: 'passing',
      waitingOn: 'Approved',
      additions: 18,
      deletions: 2,
    });
    expect(prs[2]).toMatchObject({
      repository: 'org/timeout-repo',
      number: 55,
      checksState: 'failing',
    });
  });

  it('reuses a warm VoiceService worker across dictations, recovers after crash, and shuts down on idle', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-voice-test-'));
    const mockWorker = path.join(tmpRoot, 'mock-worker.mjs');
    const venv = path.join(tmpRoot, 'voice', '.venv');
    try {
      for (const name of ['av', 'ctranslate2', 'faster_whisper', 'numpy', 'onnxruntime']) {
        fs.mkdirSync(path.join(venv, 'lib', 'python3', 'site-packages', name), { recursive: true });
      }
      fs.mkdirSync(path.join(venv, 'bin'));
      fs.symlinkSync(process.execPath, path.join(venv, 'bin', 'python'));
      // Mock worker implementing the exact --worker JSON-lines protocol using Node (fast, zero Whisper download)
      fs.writeFileSync(
        mockWorker,
        `import readline from 'node:readline';
console.log(JSON.stringify({ ready: true, model: 'mock-base' }));
const rl = readline.createInterface({ input: process.stdin });
let count = 0;
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.cmd === 'shutdown') {
    console.log(JSON.stringify({ shutdown: true }));
    process.exit(0);
  }
  if (req.audio_path.endsWith('.ogg')) {
    // A recording it cannot read, and it takes a while to say so.
    setTimeout(() => console.log(JSON.stringify({ id: req.id, error: 'Invalid data found' })), 300);
    return;
  }
  count++;
  console.log(JSON.stringify({ id: req.id, text: 'hello #' + count + ' pid=' + process.pid, duration_seconds: 1.2, model: 'mock-base' }));
});
`
      );

      const voice = new VoiceService(tmpRoot, {
        scriptPath: mockWorker,
        idleShutdownMs: 250,
        readyTimeoutMs: 5000,
        jobTimeoutMs: 5000,
      });

      expect(voice.getStatus().available).toBe(true);
      expect(voice.getStatus().warm).toBe(false);

      const first = await voice.transcribeBuffer(Buffer.alloc(256, 1), 'wav');
      expect(first.text).toMatch(/^hello #1 pid=\d+$/);
      expect(voice.getStatus().warm).toBe(true);

      // Second dictation reuses the SAME warm worker process (count increments to #2, same PID!)
      const second = await voice.transcribeBuffer(Buffer.alloc(256, 1), 'wav');
      expect(second.text).toBe(first.text.replace('#1', '#2'));

      // A failing job spanning beyond idleShutdownMs must re-arm idle shutdown instead of leaking the warm worker
      await expect(voice.transcribeBuffer(Buffer.alloc(256, 2), 'ogg')).rejects.toThrow('Invalid data found');
      expect(voice.getStatus().warm).toBe(true);

      // After idleShutdownMs elapses following the failed job, worker still shuts down cleanly
      await new Promise((r) => setTimeout(r, 400));
      expect(voice.getStatus().warm).toBe(false);

      // Next dictation transparently respawns a fresh worker (#1 again)
      const third = await voice.transcribeBuffer(Buffer.alloc(256, 1), 'wav');
      expect(third.text).toMatch(/^hello #1 pid=\d+$/);
      expect(voice.getStatus().warm).toBe(true);

      voice.close();
      expect(voice.getStatus().warm).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('persists last_synced_at via kv_meta, normalizes comms channels, and supports atomic batch card triage + undo', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-batch-test-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    try {
      // 1. Channel normalization + kv_meta persistence across DB reopen
      expect(normalizeCommsChannel('email')).toBe('Email');
      expect(normalizeCommsChannel('whatsapp')).toBe('WhatsApp');
      expect(normalizeCommsChannel('missive')).toBe('Missive');
      expect(normalizeCommsChannel('call')).toBe('Calls');
      expect(normalizeCommsChannel('Zoho Mail')).toBe('Email');

      const s1 = new Store(dbPath);
      s1.setMeta('last_synced_at', '2026-12-18T12:00:00.000Z');
      s1.upsertCommsItem({
        id: 'draft_lower_email',
        workspace: 'ws-a',
        channel: 'email',
        direction: 'outbound_draft',
        state: 'pending_review',
        contact: 'Vendor Support',
        subject: 'Follow-up',
        preview: 'Hi team',
        fullText: 'Hi team',
        sourceFile: null,
        threadId: 'thread-1',
        threadLink: null,
        createdAt: '2026-12-18T11:00:00.000Z',
        updatedAt: '2026-12-18T11:00:00.000Z',
      });
      // Inject a raw legacy lowercase row to verify migration normalizes it on reopen
      s1.db
        .prepare(`UPDATE comms_items SET channel = 'email' WHERE id = 'draft_lower_email'`)
        .run();
      s1.close();

      const s2 = new Store(dbPath);
      expect(s2.getMeta('last_synced_at')).toBe('2026-12-18T12:00:00.000Z');
      expect(s2.getCommsById('draft_lower_email')?.channel).toBe('Email');
      s2.close();

      // 2. Batch card triage + exact prior-state Undo via HTTP API + immediate workstream reconciliation
      const { app, store } = await createApp({
        dbPath,
        disableTimer: true,
        configOverride: { apiToken: null },
      });
      try {
        const c1 = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_batch_1',
          threadId: 'thread-batch-ws',
          summary: 'Batch ask one',
        }).card;
        const c2 = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_batch_2',
          threadId: 'thread-batch-ws',
          summary: 'Batch ask two',
        }).card;
        store.replaceWorkstreams([
          {
            id: 'ws_thread-batch-ws',
            workspace: 'ws-a',
            title: 'Batch Thread',
            threadId: 'thread-batch-ws',
            threadLink: 't3-thread://v2/env/thread-batch-ws',
            status: 'needs_you',
            activeProvider: 'claude',
            activeModel: 'claude-opus',
            lane: 'max',
            blockedOnMeCount: 2,
            waitingOnOthersCount: 0,
            runningWorkersCount: 0,
            itemCount: 10,
            compactionRisk: false,
            openPrs: [],
            blockedOnMeSummary: ['Batch ask one', 'Batch ask two'],
            waitingOnOthersSummary: [],
            runningSummary: [],
            lastActivityAt: '2026-12-18T12:00:00.000Z',
          },
        ]);

        // Snoozing without snoozedUntil must fail with 400
        const badSnooze = await app.inject({
          method: 'POST',
          url: '/api/cards/batch-status',
          headers: { origin: 'http://127.0.0.1:8470', host: '127.0.0.1:8470' },
          payload: { ids: [c1.id], status: 'snoozed' },
        });
        expect(badSnooze.statusCode).toBe(400);

        // Batch mark done updates both cards and flips workstream to idle immediately
        const batchDone = await app.inject({
          method: 'POST',
          url: '/api/cards/batch-status',
          headers: { origin: 'http://127.0.0.1:8470', host: '127.0.0.1:8470' },
          payload: { ids: [c1.id, c2.id, c1.id], status: 'done' },
        });
        expect(batchDone.statusCode).toBe(200);
        const doneBody = batchDone.json();
        expect(doneBody.updatedCount).toBe(2);
        expect(doneBody.previousStates).toHaveLength(2);
        expect(store.getCardById(c1.id)?.status).toBe('done');
        expect(store.getCardById(c2.id)?.status).toBe('done');
        expect(doneBody.snapshot.workstreams[0].status).toBe('idle');
        expect(doneBody.snapshot.workstreams[0].blockedOnMeCount).toBe(0);

        // Batch undo restores both cards to open and reconciles workstream back to needs_you
        const undoRes = await app.inject({
          method: 'POST',
          url: '/api/cards/batch-restore',
          headers: { origin: 'http://127.0.0.1:8470', host: '127.0.0.1:8470' },
          payload: { entries: doneBody.previousStates },
        });
        expect(undoRes.statusCode).toBe(200);
        const undoBody = undoRes.json();
        expect(undoBody.restoredCount).toBe(2);
        expect(undoBody.skippedCount).toBe(0);
        expect(store.getCardById(c1.id)?.status).toBe('open');
        expect(store.getCardById(c2.id)?.status).toBe('open');
        expect(undoBody.snapshot.workstreams[0].status).toBe('needs_you');
        expect(undoBody.snapshot.workstreams[0].blockedOnMeCount).toBe(2);

        // Optimistic lock guard: batch-snooze both, simulate a 30s background sync re-upsert on c2 (bumps updated_at),
        // and manually resolve c1; Undo must STILL restore c2 while NOT overwriting c1!
        const batchSnooze = await app.inject({
          method: 'POST',
          url: '/api/cards/batch-status',
          headers: { origin: 'http://127.0.0.1:8470', host: '127.0.0.1:8470' },
          payload: {
            ids: [c1.id, c2.id],
            status: 'snoozed',
            snoozedUntil: new Date(Date.now() + 4 * 3600 * 1000).toISOString(),
          },
        });
        expect(batchSnooze.statusCode).toBe(200);
        const snoozeBody = batchSnooze.json();
        // Simulate a 30s periodic sync re-upserting c2 (bumps updated_at without changing snoozed state)
        store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_batch_2',
          threadId: 'thread-batch-ws',
          summary: 'Batch ask two',
        });
        // Later decision on c1 before Undo is clicked
        store.updateCardStatus(c1.id, 'done', { resolutionNote: 'answered_in_t3' });

        const guardedUndo = await app.inject({
          method: 'POST',
          url: '/api/cards/batch-restore',
          headers: { origin: 'http://127.0.0.1:8470', host: '127.0.0.1:8470' },
          payload: { entries: snoozeBody.previousStates },
        });
        expect(guardedUndo.statusCode).toBe(200);
        const guardedBody = guardedUndo.json();
        expect(guardedBody.restoredCount).toBe(1);
        expect(guardedBody.skippedCount).toBe(1);
        expect(store.getCardById(c1.id)?.status).toBe('done');
        expect(store.getCardById(c1.id)?.resolutionNote).toBe('answered_in_t3');
        expect(store.getCardById(c2.id)?.status).toBe('open');

        // Undo of a Reopen leaves a card in Open that has got a newer ask since
        const post = (url: string, payload: object) =>
          app.inject({ method: 'POST', url, headers: { origin: 'http://127.0.0.1:8470', host: '127.0.0.1:8470' }, payload });
        store.updateCardStatus(c2.id, 'hidden', { resolutionNote: 'hidden_by_operator' });
        const reopened = (await post('/api/cards/batch-status', { ids: [c1.id, c2.id], status: 'open' })).json();
        store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_batch_2',
          threadId: 'thread-batch-ws',
          summary: 'Batch ask two, asked again',
          askMessageId: 'message-newer-ask',
        });
        const closedAgain = (await post('/api/cards/batch-restore', { entries: reopened.previousStates })).json();
        expect([closedAgain.restoredCount, closedAgain.skippedCount]).toEqual([1, 1]);
        const lastDone = () => store.listRecentAudit(1).map(({ summary, detail }) => [summary, detail])[0];
        expect(lastDone()).toEqual(['Put 1 card back where it was', '1 had changed since and stayed as it was']);
        const [first] = (await post('/api/cards/batch-status', { ids: [c1.id], status: 'open' })).json().previousStates;
        await post('/api/cards/batch-restore', { entries: [first] });
        expect(lastDone()).toEqual([`Back in Closed: ${c1.title}`, null]);
        expect(store.getCardById(c1.id)).toMatchObject({ status: 'done', resolutionNote: 'answered_in_t3' });
        expect(store.getCardById(c2.id)).toMatchObject({ status: 'open', askMessageId: 'message-newer-ask' });
      } finally {
        await app.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('extracts multi-decision body blocks and inline lists without fabricating defaults, and parses PKT deadlines', () => {
    const anchor = '2026-12-18T11:00:00.000Z'; // 16:00 PKT on Friday 18 Dec 2026
    setPersonTimeZone('Asia/Karachi');
    const bodyDoc = `
Here are the three items waiting on your decision:

1. **Reopen and approve staging rollout:** Three tickets are ready for QA.
   - **Default:** Reopen all three to In Progress and trigger staging deploy at 18:00 PKT.
2. **Manual DNS cutover:** Update the apex A record on Cloudflare.
3. **Send follow-up note to client:** Draft is queued.
   - **Default:** Send WhatsApp nudge to client on Saturday 11:00 PKT.

NEEDS YOU
Needs operator: Reply on items 1, 2, and 3 above.
Default: Apply item 1 default at 18:00 PKT.
    `;
    const parsed = parseClosingBlock(bodyDoc, anchor);
    expect(parsed).not.toBeNull();
    expect(parsed!.state).toBe('NEEDS YOU');
    expect(parsed!.items).toHaveLength(3);

    // Item 1: real reversible default + 18:00 PKT -> 13:00 UTC same day
    expect(parsed!.items[0].ask).toContain('Reopen and approve staging rollout');
    expect(parsed!.items[0].hasDefault).toBe(true);
    expect(parsed!.items[0].reversible).toBe(true);
    expect(parsed!.items[0].defaultAction).toContain('Reopen all three');
    expect(parsed!.items[0].deadlineAt).toBe('2026-12-18T13:00:00.000Z');

    // Item 2: no Default line -> hasDefault false, never fabricated 'wait'
    expect(parsed!.items[1].ask).toContain('Manual DNS cutover');
    expect(parsed!.items[1].hasDefault).toBe(false);
    expect(parsed!.items[1].defaultAction).toBe('');
    expect(parsed!.items[1].reversible).toBe(false);

    // Item 3: real default, but irreversible outbound client message + Saturday 11:00 PKT -> 2026-12-19T06:00:00Z
    expect(parsed!.items[2].hasDefault).toBe(true);
    expect(parsed!.items[2].reversible).toBe(false);
    expect(parsed!.items[2].deadlineAt).toBe('2026-12-19T06:00:00.000Z');

    // Inline numbered asks in closing block
    const inlineDoc = `
NEEDS YOU
Needs operator: (1) Merge PR #42; (2) Pick dark or light default
Default: (1) Merge PR #42 at 20:00 PKT; (2) Keep dark default
    `;
    const inlineParsed = parseClosingBlock(inlineDoc, anchor);
    expect(inlineParsed!.items).toHaveLength(2);
    expect(inlineParsed!.items[0].hasDefault).toBe(true);
    expect(inlineParsed!.items[0].defaultAction).toContain('Merge PR #42');
    expect(inlineParsed!.items[1].defaultAction).toContain('Keep dark default');

    // Standalone ask with no Default line never fabricates 'wait'
    const noDef = parseClosingBlock('NEEDS YOU\nNeeds operator: Choose region A or B', anchor);
    expect(noDef!.items).toHaveLength(1);
    expect(noDef!.items[0].hasDefault).toBe(false);
    expect(noDef!.items[0].defaultAction).toBe('');

    // PKT time rollover: 09:00 PKT asked at 16:00 PKT rolls to next morning (2026-12-19T04:00:00Z)
    expect(parseDeadlineToIso('09:00 PKT', anchor)).toBe('2026-12-19T04:00:00.000Z');
    expect(parseDeadlineToIso('2026-12-22', anchor)).toBe('2026-12-22T18:59:00.000Z');
    // Month-end & year-end rollovers (Dec 28 -> Jan 1, Dec 31 tomorrow -> Jan 1, Jan 31 rollover -> Feb 1)
    expect(parseDeadlineToIso('Friday 18:00 PKT', '2026-12-28T10:00:00.000Z')).toBe(
      '2027-01-01T13:00:00.000Z'
    );
    expect(parseDeadlineToIso('by tomorrow 09:00 PKT', '2026-12-31T10:00:00.000Z')).toBe(
      '2027-01-01T04:00:00.000Z'
    );
    expect(parseDeadlineToIso('09:00 PKT', '2026-01-31T11:00:00.000Z')).toBe(
      '2026-02-01T04:00:00.000Z'
    );
    expect(parseDeadlineToIso('by 2026-12-20 18:00 PKT', anchor)).toBe('2026-12-20T13:00:00.000Z');

    // Ordinary prose must NEVER fabricate deadlines or defaults
    expect(parseDeadlineToIso('The PR sat on staging', anchor)).toBeNull();
    expect(parseDeadlineToIso('3 may be 4', anchor)).toBeNull();
    expect(parseDeadlineToIso('Reviewed by Contact A, merged 12 Dec', anchor)).toBeNull();
    const proseDefault = parseClosingBlock(
      `1. **Item one**\n   Default branch protection stays on.\n2. **Item two**\n   Default settings are unchanged.\n\nNEEDS YOU\nNeeds operator: Review the PR above.\nDefault: Merge staging at 18:00 PKT`,
      anchor
    );
    expect(proseDefault!.items).toHaveLength(1);
    expect(proseDefault!.items[0].ask).toBe('Review the PR above.');

    // Single-question choice list is NOT split into two decisions
    const choiceAsk = parseClosingBlock(
      'NEEDS YOU\nNeeds operator: Pick (1) rollback or (2) forward fix\nDefault: none',
      anchor
    );
    expect(choiceAsk!.items).toHaveLength(1);
    expect(choiceAsk!.items[0].ask).toContain('rollback or (2) forward fix');

    // Indented sub-steps stay inside parent item, and skipped no-op item preserves original itemNumber
    const nestedDoc = `
1. **First decision:** Keep sub-steps inside parent:
   1. Sub-step A
   2. Sub-step B
   - **Default:** Apply step A
2. **None right now.**
3. **Third decision:** Confirm banner tint
   - **Default:** Keep cobalt

NEEDS YOU
Needs operator: Confirm items 1 and 3.
Default: Apply defaults.
    `;
    const nestedParsed = parseClosingBlock(nestedDoc, anchor);
    expect(nestedParsed!.items).toHaveLength(2);
    expect(nestedParsed!.items[0].itemNumber).toBe(1);
    expect(nestedParsed!.items[1].itemNumber).toBe(3);
  });

  it('preserves first-seen askCreatedAt, sorts open cards by Urgent -> Due -> Elapsed, and prunes non-user thread cards', () => {
    const store = new Store(':memory:');

    const olderUndated = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_sort_older',
      priority: 'normal',
      basePriority: 'normal',
      dueAt: null,
      askCreatedAt: '2026-12-17T08:00:00.000Z',
      threadId: 'user-thread-1',
    }).card;

    const newerUndated = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_sort_newer',
      priority: 'high',
      basePriority: 'high',
      dueAt: null,
      askCreatedAt: '2026-12-18T10:00:00.000Z',
      threadId: 'user-thread-2',
    }).card;

    const dueSoon = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_sort_due',
      priority: 'normal',
      basePriority: 'normal',
      dueAt: '2026-12-18T14:00:00.000Z',
      askCreatedAt: '2026-12-18T11:00:00.000Z',
      threadId: 'user-thread-3',
    }).card;

    const urgentLater = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_sort_urgent',
      priority: 'urgent',
      basePriority: 'urgent',
      dueAt: null,
      askCreatedAt: '2026-12-18T12:00:00.000Z',
      threadId: 'agent-thread-99',
    }).card;

    // Re-upserting an open card must preserve its original askCreatedAt
    const reSynced = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_sort_older',
      priority: 'normal',
      basePriority: 'normal',
      dueAt: null,
      askCreatedAt: '2026-12-18T22:00:00.000Z',
      threadId: 'user-thread-1',
    }).card;
    expect(reSynced.askCreatedAt).toBe('2026-12-17T08:00:00.000Z');

    // Order must be: Urgent -> Due soonest -> Oldest elapsed -> Newest elapsed
    const ordered = store.listCards('open').map((c) => c.id);
    expect(ordered).toEqual([urgentLater.id, dueSoon.id, olderUndated.id, newerUndated.id]);

    // Positive-evidence pruning closes only explicitly non-user threads
    const pruned = store.pruneCardsForThreadIds(new Set(['agent-thread-99']));
    expect(pruned).toBe(1);
    expect(store.getCardById(urgentLater.id)?.status).toBe('done');
    expect(store.getCardById(urgentLater.id)?.resolutionNote).toBe('non_user_thread_filtered');
    expect(store.getCardById(dueSoon.id)?.status).toBe('open');

    // Clearing dueAt on re-sync removes stale deadline
    const clearedDue = store.upsertCard({
      ...baseCardInput(),
      fingerprint: 'fp_sort_due',
      dueAt: null,
      threadId: 'user-thread-3',
    }).card;
    expect(clearedDue.dueAt).toBeNull();

    // Legacy row with "no default" and reversible=1 normalizes safely to hasDefault: false
    store.db
      .prepare(
        `UPDATE cards SET items_json = ? WHERE id = ?`
      )
      .run(
        JSON.stringify([{ ask: 'Legacy ask', defaultAction: 'no default', reversible: true, deadlinePkt: null }]),
        dueSoon.id
      );
    const reloadedLegacy = store.getCardById(dueSoon.id)!;
    expect(reloadedLegacy.items[0].hasDefault).toBe(false);
    expect(reloadedLegacy.items[0].reversible).toBe(false);
    store.close();
  });

  it('alerts Health strictly on faulty connectors and signed-out subscriptions, never on quota exhaustion or fleet notes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-health-filter-'));
    try {
      const wattsonDir = path.join(tmpDir, 'wattson');
      const vaultDir = path.join(tmpDir, 'vault');
      fs.mkdirSync(path.join(wattsonDir, 'health'), { recursive: true });
      fs.mkdirSync(path.join(wattsonDir, 'usage'), { recursive: true });
      fs.mkdirSync(path.join(vaultDir, '_index'), { recursive: true });

      fs.writeFileSync(
        path.join(wattsonDir, 'health', 'latest.json'),
        JSON.stringify({
          at: new Date().toISOString(),
          checks: [
            { name: 'units', state: 'broken', line: '2 systemd user units failed' },
            { name: 't3.accounts', state: 'broken', line: '14 tasks on quota-limited account' },
            { name: 'routing', state: 'broken', line: '1 open condition: would_strand' },
            { name: 't3.failed', state: 'broken', line: '2 scheduled tasks failed' },
            { name: 'logins', state: 'ok', line: '5 login files valid' },
            { name: 'updater', state: 'ok', line: 'vault updater healthy' },
          ],
        })
      );

      // Case 1: quota exhausted ('limited') -> zero actionable Health issues and zero alertCards
      fs.writeFileSync(
        path.join(wattsonDir, 'usage', 'readings.jsonl'),
        `${JSON.stringify({
          at: new Date().toISOString(),
          accounts: [
            {
              name: 'acct-a',
              provider: 'claude',
              provider_id: 'claude_a',
              state: 'rate_limited',
              can_serve: false,
              five_hour: 100,
              seven_day: 100,
              five_hour_resets: null,
              seven_day_resets: null,
            },
          ],
        })}\n`
      );
      fs.writeFileSync(
        path.join(vaultDir, '_index', 'source-sync-state.json'),
        JSON.stringify({
          sources: {
            'gmail:primary': { status: 'ok', last_successful_ingestion: new Date().toISOString() },
          },
        })
      );

      const cfg = {
        ...loadConfig(),
        wattsonDir,
        vaultDir,
        t3WatchEntry: '/nonexistent/t3-watch.js',
      };

      const resQuota = await collectHealthAndUsage(cfg, new Map());
      expect(resQuota.alertCards).toHaveLength(0);
      expect(resQuota.health.filter(isActionableHealthIssue)).toHaveLength(0);
      expect(resQuota.subscriptions[0].state).toBe('limited');

      // Case 2: subscription signed_out + broken Gmail connector -> exactly 2 actionable alerts
      fs.writeFileSync(
        path.join(wattsonDir, 'usage', 'readings.jsonl'),
        `${JSON.stringify({
          at: new Date().toISOString(),
          accounts: [
            {
              name: 'acct-b',
              provider: 'codex',
              provider_id: 'codex_b',
              state: 'signed_out',
              can_serve: false,
              five_hour: null,
              seven_day: null,
              five_hour_resets: null,
              seven_day_resets: null,
            },
          ],
        })}\n`
      );
      fs.writeFileSync(
        path.join(vaultDir, '_index', 'source-sync-state.json'),
        JSON.stringify({
          sources: {
            'gmail:primary': { status: 'token_expired', last_attempt_at: new Date().toISOString() },
          },
        })
      );

      const resAuth = await collectHealthAndUsage(cfg, new Map());
      expect(resAuth.subscriptions[0].state).toBe('signed_out');
      expect(resAuth.health.filter(isActionableHealthIssue)).toHaveLength(2);
      expect(resAuth.alertCards).toHaveLength(2);
      expect(resAuth.alertCards.map((c) => c.metadata.checkId).sort()).toEqual([
        'sub-auth:acct-b',
        'vault-connector:email-primary',
      ]);

      // Missing readings.jsonl marks health:sub-auth: as failed so existing re-auth alerts stay open
      fs.unlinkSync(path.join(wattsonDir, 'usage', 'readings.jsonl'));
      const resMissingReadings = await collectHealthAndUsage(cfg, new Map());
      expect(resMissingReadings.failedSourcePrefixes).toContain('health:sub-auth:');

      // Helper checks for tracker auth errors vs unconfigured
      expect(isTrackerAuthError('Linear HTTP 401 Unauthorized')).toBe(true);
      expect(isTrackerAuthError('Plane API returned 403 Forbidden')).toBe(true);
      expect(isTrackerAuthError('Linear API key file not configured')).toBe(false);

      // Push defense-in-depth blocks legacy quota connector_alert cards
      const legacyQuotaAlert: InboxCard = {
        ...baseCardInput(),
        id: 'card_legacy_quota',
        updatedAt: new Date().toISOString(),
        kind: 'connector_alert',
        priority: 'urgent',
        metadata: { checkId: 'wattson:t3.accounts' },
      };
      expect(
        isTier1PushWorthy(legacyQuotaAlert, new Date('2026-12-18T10:00:00Z'), { enabled: false, start: '22:00', end: '08:00', timezone: null })
          .shouldSend
      ).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('persists structured comms messages and counts actionable comms across workspaces accurately', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-comms-msg-'));
    try {
      const meetingsDir = path.join(tmpDir, 'meetings');
      fs.mkdirSync(meetingsDir, { recursive: true });
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-contact-a-whatsapp.md'),
        `---
title: "Contact A on WhatsApp, 18 December 2026"
---
# Contact A on WhatsApp

\`\`\`text
[2026-12-18 14:10:00 +05:00] [id M1] Operator: Checking in on the proposal.
[2026-12-18 14:12:30 +05:00] [id M2] Contact A: Looks good, can we launch Monday?
\`\`\`
`
      );
      const cfg = {
        ...loadConfig(),
        vaultDir: tmpDir,
        operatorNames: ['operator'],
      };
      const collected = collectVaultComms(cfg);
      expect(collected.scannedOk).toBe(true);
      expect(collected.items).toHaveLength(1);
      expect(collected.items[0].messages).toHaveLength(2);
      expect(collected.items[0].messages![0].isOperator).toBe(true);
      expect(collected.items[0].messages![1].isOperator).toBe(false);
      expect(collected.items[0].messages![1].sentAt).toBe('2026-12-18T09:12:30.000Z');

      const store = new Store(':memory:');
      store.upsertCommsItem(collected.items[0]);
      // Pending draft linked to a thread with an open outbound_draft card must NOT be double-counted
      store.upsertCommsItem({
        id: 'draft_linked_1',
        workspace: collected.items[0].workspace,
        channel: 'WhatsApp',
        direction: 'outbound_draft',
        state: 'pending_review',
        contact: 'Contact A',
        subject: 'Draft',
        preview: 'Sure, Monday works.',
        fullText: 'Sure, Monday works.',
        messages: [],
        sourceFile: null,
        threadId: 'thread-draft-dup',
        threadLink: null,
        createdAt: '2026-12-18T10:00:00Z',
        updatedAt: '2026-12-18T10:00:00Z',
      });
      store.upsertCard({
        ...baseCardInput(),
        fingerprint: 'fp_draft_dup',
        kind: 'outbound_draft',
        workspace: collected.items[0].workspace,
        threadId: 'thread-draft-dup',
      });
      // Standalone pending draft without an open card is the operator's own work, not a person
      // waiting, so the strict rule never counts it either
      store.upsertCommsItem({
        id: 'draft_standalone_2',
        workspace: 'workspace-a',
        channel: 'Missive',
        direction: 'outbound_draft',
        state: 'pending_review',
        contact: 'Contact B',
        subject: 'Draft',
        preview: 'Updated timeline attached.',
        fullText: 'Updated timeline attached.',
        messages: [],
        sourceFile: null,
        threadId: 'thread-no-card',
        threadLink: null,
        createdAt: '2026-12-18T10:00:00Z',
        updatedAt: '2026-12-18T10:00:00Z',
      });

      const reloaded = store.getCommsById(collected.items[0].id)!;
      expect(reloaded.messages).toHaveLength(2);

      const actionable = store.countActionableCommsByWorkspace();
      // Contact A asked a question and is waiting: counted once, never doubled by the draft
      expect(collected.items[0].direction).toBe('inbound');
      expect(collected.items[0].state).toBe('needs_reply');
      expect(actionable[collected.items[0].workspace]).toBe(1);
      expect(Object.values(actionable).reduce((sum, n) => sum + n, 0)).toBe(1);
      store.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports per-decision dispatch with partial progress, upload attachments, and strict media security guards', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-decide-media-'));
    try {
      const allowedRoot = path.join(tmpDir, 'allowed');
      const uploadsDir = path.join(tmpDir, 'uploads');
      const outsideRoot = path.join(tmpDir, 'outside');
      const excludedDir = path.join(allowedRoot, 'SecretProject');
      const gitDir = path.join(allowedRoot, '.git');
      const dotDir = path.join(allowedRoot, '.claude');
      fs.mkdirSync(allowedRoot, { recursive: true });
      fs.mkdirSync(uploadsDir, { recursive: true });
      fs.mkdirSync(outsideRoot, { recursive: true });
      fs.mkdirSync(excludedDir, { recursive: true });
      fs.mkdirSync(gitDir, { recursive: true });
      fs.mkdirSync(dotDir, { recursive: true });

      const samplePng = path.join(allowedRoot, 'mockup.png');
      const sampleSvg = path.join(allowedRoot, 'diagram.svg');
      const sampleCsv = path.join(allowedRoot, 'metrics.csv');
      const secretEnv = path.join(allowedRoot, '.env.local');
      const credsJson = path.join(allowedRoot, 'credentials.json');
      const dotConfig = path.join(dotDir, 'notes.md');
      const keyTxt = path.join(allowedRoot, 'id_rsa.txt');
      const gitConfig = path.join(gitDir, 'config.png');
      const excludedPng = path.join(excludedDir, 'screen.png');
      const outsidePng = path.join(outsideRoot, 'leak.png');
      const symlinkEscape = path.join(allowedRoot, 'escape.png');

      fs.writeFileSync(samplePng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      fs.writeFileSync(sampleSvg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
      fs.writeFileSync(sampleCsv, 'name,score\nalpha,98\nbeta,92\n');
      fs.writeFileSync(secretEnv, 'SECRET=123');
      fs.writeFileSync(credsJson, '{"apiKey":"x"}');
      fs.writeFileSync(dotConfig, 'private');
      fs.writeFileSync(keyTxt, 'private key');
      fs.writeFileSync(gitConfig, 'fake');
      fs.writeFileSync(excludedPng, 'excluded');
      fs.writeFileSync(outsidePng, 'outside');
      fs.symlinkSync(outsidePng, symlinkEscape);

      const { app, store } = await createApp({
        dbPath: ':memory:',
        uploadsDir,
        disableTimer: true,
        configOverride: {
          mediaRoots: [allowedRoot],
          // The decision below carries a lane, which an agent gets only where this folder is.
          wattsonDir: tmpDir,
          // Anchored pattern must STILL block directory segment SecretProject
          excludeThreadTitlePatterns: ['^SecretProject$'],
        },
      });

      try {
        // 1. Safe media endpoint serves valid PNG, SVG (with sandbox CSP), and CSV text
        const pngRes = await app.inject({
          method: 'GET',
          url: `/api/media?path=${encodeURIComponent(samplePng)}`,
        });
        expect(pngRes.statusCode).toBe(200);
        expect(pngRes.headers['content-type']).toBe('image/png');
        expect(pngRes.headers['x-content-type-options']).toBe('nosniff');

        const svgRes = await app.inject({
          method: 'GET',
          url: `/api/media?path=${encodeURIComponent(sampleSvg)}`,
        });
        expect(svgRes.statusCode).toBe(200);
        expect(svgRes.headers['content-type']).toBe('image/svg+xml');
        expect(String(svgRes.headers['content-security-policy'])).toContain('sandbox');

        const csvRes = await app.inject({
          method: 'GET',
          url: `/api/media/text?path=${encodeURIComponent(sampleCsv)}`,
        });
        expect(csvRes.statusCode).toBe(200);
        expect(csvRes.json().content).toContain('alpha,98');

        // 2. Security blocks: outside root, symlink escape, .env, .git, dot-dir, credentials.json, id_rsa.txt, anchored exclusion
        for (const blockedPath of [outsidePng, symlinkEscape, secretEnv, gitConfig, excludedPng]) {
          const blocked = await app.inject({
            method: 'GET',
            url: `/api/media?path=${encodeURIComponent(blockedPath)}`,
          });
          expect(blocked.statusCode).toBe(403);
        }
        for (const blockedText of [credsJson, dotConfig, keyTxt, secretEnv]) {
          const blocked = await app.inject({
            method: 'GET',
            url: `/api/media/text?path=${encodeURIComponent(blockedText)}`,
          });
          expect(blocked.statusCode).toBe(403);
        }

        // 3. Per-decision API: rejects default on missing-default item and forged attachment path
        const multiCard = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_multi_decide',
          threadId: null,
          reversibleDefault: false,
          items: [
            {
              ask: 'Rebase branch onto main?',
              defaultAction: 'Rebase onto main before CI',
              hasDefault: true,
              reversible: true,
              deadlinePkt: '18:00 PKT',
              deadlineAt: '2026-12-18T13:00:00.000Z',
            },
            {
              ask: 'Pick production cluster region',
              defaultAction: '',
              hasDefault: false,
              reversible: false,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        }).card;

        const badDefault = await app.inject({
          method: 'POST',
          url: `/api/cards/${multiCard.id}/decide`,
          payload: {
            decisions: [{ index: 1, choice: 'default' }],
          },
        });
        expect(badDefault.statusCode).toBe(400);

        const badAttach = await app.inject({
          method: 'POST',
          url: `/api/cards/${multiCard.id}/decide`,
          payload: {
            decisions: [{ index: 0, choice: 'default' }],
            attachments: [{ path: outsidePng }],
          },
        });
        expect(badAttach.statusCode).toBe(400);

        // 4. Partial decision (item 0 default, item 1 hold) keeps card open and persists answered progress
        const partial = await app.inject({
          method: 'POST',
          url: `/api/cards/${multiCard.id}/decide`,
          payload: {
            decisions: [
              { index: 0, choice: 'default' },
              { index: 1, choice: 'hold' },
            ],
            lane: 'max',
          },
        });
        expect(partial.statusCode).toBe(200);
        const partialJson = partial.json();
        expect(partialJson.allResolved).toBe(false);
        expect(partialJson.dispatchedMessage).toContain('max lane');
        expect(partialJson.dispatchedMessage).toContain('1. Default: Rebase onto main before CI');
        expect(partialJson.dispatchedMessage).toContain('2. Defer for now. Do not act on this yet.');
        expect(store.getCardById(multiCard.id)?.status).toBe('open');

        // Upload a PNG via POST /api/uploads and finish item 1 via override -> resolves card to done
        const boundary = '----CommandInboxTestBoundary';
        const uploadPayload = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="shot.png"\r\nContent-Type: image/png\r\n\r\n`
          ),
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]);
        const upRes = await app.inject({
          method: 'POST',
          url: '/api/uploads',
          headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
          payload: uploadPayload,
        });
        expect(upRes.statusCode).toBe(200);
        const uploadedPath = upRes.json().path as string;
        try {
          const finish = await app.inject({
            method: 'POST',
            url: `/api/cards/${multiCard.id}/decide`,
            payload: {
              decisions: [{ index: 1, choice: 'override', overrideText: 'Use eu-central-1' }],
              note: 'Deploy right after.',
              attachments: [{ path: uploadedPath }],
            },
          });
          expect(finish.statusCode).toBe(200);
          expect(finish.json().allResolved).toBe(true);
          expect(finish.json().dispatchedMessage).toContain('2. Override: Use eu-central-1');
          expect(finish.json().dispatchedMessage).toContain(`- ${uploadedPath}`);
          expect(store.getCardById(multiCard.id)?.status).toBe('done');
        } finally {
          if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
        }

        // 5. Multi-item take-default dispatches ALL items verbatim (never drops item 2)
        const allRevCard = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_all_rev_take_default',
          threadId: null,
          reversibleDefault: true,
          items: [
            {
              ask: 'Task A',
              defaultAction: 'Run migration A',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
            {
              ask: 'Task B',
              defaultAction: 'Backfill index B',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        }).card;
        const tdRes = await app.inject({
          method: 'POST',
          url: `/api/cards/${allRevCard.id}/take-default`,
          payload: {},
        });
        expect(tdRes.statusCode).toBe(200);
        expect(tdRes.json().dispatchedMessage).toContain('1. Default: Run migration A');
        expect(tdRes.json().dispatchedMessage).toContain('2. Default: Backfill index B');
        expect(store.getCardById(allRevCard.id)?.status).toBe('done');

        // 6. Sensitive secondary item (auth_grant) AND sensitive context (outbound email) blocked from default AND approve
        const sensitiveSecond = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_sensitive_secondary',
          threadId: null,
          kind: 'decision',
          items: [
            {
              ask: 'Follow-up',
              context: 'Send the email to the client with updated terms',
              defaultAction: 'Proceed as proposed',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
            {
              ask: 'Grant admin AWS SSO access',
              defaultAction: 'Grant admin access',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        }).card;
        const blockedContextDefault = await app.inject({
          method: 'POST',
          url: `/api/cards/${sensitiveSecond.id}/decide`,
          payload: { decisions: [{ index: 0, choice: 'default' }] },
        });
        expect(blockedContextDefault.statusCode).toBe(400);
        const blockedContextApprove = await app.inject({
          method: 'POST',
          url: `/api/cards/${sensitiveSecond.id}/decide`,
          payload: { decisions: [{ index: 0, choice: 'approve' }] },
        });
        expect(blockedContextApprove.statusCode).toBe(400);
        const blockedSecondary = await app.inject({
          method: 'POST',
          url: `/api/cards/${sensitiveSecond.id}/decide`,
          payload: { decisions: [{ index: 1, choice: 'default' }] },
        });
        expect(blockedSecondary.statusCode).toBe(400);

        // 6b. Expired upload (>14 days old) is rejected with 404 on access even without another upload
        const expiredUpload = path.join(uploadsDir, '20260101-deadbeef-old.png');
        fs.writeFileSync(expiredUpload, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        const twentyDaysAgo = new Date(Date.now() - 20 * 24 * 3600 * 1000);
        fs.utimesSync(expiredUpload, twentyDaysAgo, twentyDaysAgo);
        const expiredRes = await app.inject({
          method: 'GET',
          url: `/api/media?path=${encodeURIComponent(expiredUpload)}`,
        });
        expect(expiredRes.statusCode).toBe(404);
        expect(fs.existsSync(expiredUpload)).toBe(false);

        // 7. Approve default after a partial override submits ONLY pending items and preserves the override
        const partialThenDefault = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_partial_then_default',
          threadId: null,
          askMessageId: 'msg_100',
          items: [
            {
              ask: 'Pick branch name',
              defaultAction: 'feat/a',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
            {
              ask: 'Run linter',
              defaultAction: 'Run eslint',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        }).card;
        const step1 = await app.inject({
          method: 'POST',
          url: `/api/cards/${partialThenDefault.id}/decide`,
          payload: { decisions: [{ index: 0, choice: 'override', overrideText: 'feat/custom' }] },
        });
        expect(step1.statusCode).toBe(200);
        expect(step1.json().allResolved).toBe(false);
        const step2 = await app.inject({
          method: 'POST',
          url: `/api/cards/${partialThenDefault.id}/take-default`,
          payload: {},
        });
        expect(step2.statusCode).toBe(200);
        expect(step2.json().dispatchedMessage).not.toContain('feat/a');
        expect(step2.json().dispatchedMessage).toContain('2. Default: Run eslint');
        expect(store.getCardById(partialThenDefault.id)?.status).toBe('done');

        // 8. Changed decision item invalidates stale answeredDecisions on re-sync
        const changingCard = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_changing_item',
          threadId: null,
          askMessageId: 'msg_200',
          items: [
            {
              ask: 'Item 1 unchanged',
              defaultAction: 'Keep A',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
            {
              ask: 'Item 2 original question',
              defaultAction: 'Keep B',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        }).card;
        await app.inject({
          method: 'POST',
          url: `/api/cards/${changingCard.id}/decide`,
          payload: { decisions: [{ index: 1, choice: 'default' }] },
        });
        // Re-sync changes item 2 text -> item 2's stored answer MUST be invalidated!
        store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_changing_item',
          threadId: null,
          askMessageId: 'msg_200',
          items: [
            {
              ask: 'Item 1 unchanged',
              defaultAction: 'Keep A',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
            {
              ask: 'Item 2 brand new question',
              defaultAction: 'Keep C',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        });
        const answerOnlyFirst = await app.inject({
          method: 'POST',
          url: `/api/cards/${changingCard.id}/decide`,
          payload: { decisions: [{ index: 0, choice: 'default' }] },
        });
        expect(answerOnlyFirst.statusCode).toBe(200);
        expect(answerOnlyFirst.json().allResolved).toBe(false);
        expect(store.getCardById(changingCard.id)?.status).toBe('open');

        // 9. Stale irreversible approval and stale askMessageId are rejected with 409 before dispatch
        const irrevCard = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_stale_approve',
          threadId: null,
          askMessageId: 'msg_prod_2',
          items: [
            {
              ask: 'Clean up archive',
              defaultAction: 'Delete the production archive',
              hasDefault: true,
              reversible: false,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        }).card;
        const staleApprove = await app.inject({
          method: 'POST',
          url: `/api/cards/${irrevCard.id}/decide`,
          payload: {
            expectedAskMessageId: 'msg_prod_2',
            decisions: [
              {
                index: 0,
                choice: 'approve',
                expectedDefaultAction: 'Delete the test archive',
              },
            ],
          },
        });
        expect(staleApprove.statusCode).toBe(409);
        const staleReply = await app.inject({
          method: 'POST',
          url: `/api/cards/${irrevCard.id}/reply`,
          payload: { message: 'Approved', expectedAskMessageId: 'msg_old_1' },
        });
        expect(staleReply.statusCode).toBe(409);
        expect(store.getCardById(irrevCard.id)?.status).toBe('open');

        // 10. The snapshot marks sensitive items with the same rule the decide endpoint enforces,
        // so the client only offers choices the server accepts
        const mixedCard = store.upsertCard({
          ...baseCardInput(),
          fingerprint: 'fp_sensitive_flag',
          threadId: null,
          askMessageId: 'msg_sensitive_1',
          items: [
            {
              ask: 'Pick the retry count',
              defaultAction: 'Use three retries',
              hasDefault: true,
              reversible: true,
              deadlinePkt: null,
              deadlineAt: null,
            },
            {
              ask: 'Send the draft to the client on WhatsApp',
              defaultAction: 'Send it as written',
              hasDefault: true,
              reversible: false,
              deadlinePkt: null,
              deadlineAt: null,
            },
          ],
        }).card;
        const flagged = (await app.inject({ method: 'GET', url: '/api/snapshot' })).json() as {
          cards: { id: string; items: { sensitive?: boolean }[] }[];
        };
        const flaggedItems = flagged.cards.find((c) => c.id === mixedCard.id)!.items;
        expect(flaggedItems.map((it) => it.sensitive)).toEqual([false, true]);
        expect(store.getCardById(mixedCard.id)?.items[1]).not.toHaveProperty('sensitive');
        const approveSensitive = await app.inject({
          method: 'POST',
          url: `/api/cards/${mixedCard.id}/decide`,
          payload: {
            expectedAskMessageId: 'msg_sensitive_1',
            decisions: [
              { index: 1, choice: 'approve', expectedDefaultAction: 'Send it as written' },
            ],
          },
        });
        expect(approveSensitive.statusCode).toBe(400);
        const overrideSensitive = await app.inject({
          method: 'POST',
          url: `/api/cards/${mixedCard.id}/decide`,
          payload: {
            expectedAskMessageId: 'msg_sensitive_1',
            decisions: [
              { index: 0, choice: 'default', expectedDefaultAction: 'Use three retries' },
              { index: 1, choice: 'override', overrideText: 'I sent it myself.' },
            ],
          },
        });
        expect(overrideSensitive.statusCode).toBe(200);
        expect(overrideSensitive.json().allResolved).toBe(true);
      } finally {
        await app.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Human-waiting Comms attention filter', () => {
  const commsConfig = (vaultDir: string): RuntimeConfig => ({
    port: 8470,
    host: '127.0.0.1',
    tailscaleUrl: '',
    apiToken: null,
    t3EnvironmentId: 'env-test',
    t3HistoryBin: '/bin/false',
    t3CliBin: '/bin/false',
    t3WatchEntry: '',
    wattsonDir: '',
    vaultDir,
    linearEnvFile: '',
    linearEnvVar: '',
    planeEnvFile: '',
    planeBaseUrl: '',
    planeWorkspaceSlug: '',
    operatorNames: ['Operator'],
    operatorEmail: 'operator@team.example',
    excludeThreadTitlePatterns: [],
    metaThreadTitlePatterns: [],
    prReviewerRules: [],
    quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null },
    workspaces: [
      {
        id: 'ws-alpha',
        label: 'Alpha',
        threadTitlePatterns: [],
        commsFilePatterns: ['contact-a', 'partner[-. ]one'],
        trackerSources: [],
      },
      {
        id: 'ws-beta',
        label: 'Beta',
        threadTitlePatterns: [],
        commsFilePatterns: [],
        trackerSources: [],
      },
    ],
  });

  const whatsappLog = (title: string, lines: string[]): string =>
    `---\ntitle: "${title} on WhatsApp, 18 December 2026"\n---\n# ${title} on WhatsApp\n\n\`\`\`text\n${lines.join('\n')}\n\`\`\`\n`;

  const emailNote = (headers: string[], body: string): string =>
    `---\nsource: zoho-mail\ntitle: Team Inbox\n---\n${headers.map((h) => `- ${h}`).join('\n')}\n\n${body}\n`;

  const storedRow = (overrides: Partial<CommsItem>): CommsItem => ({
    id: 'comm_row',
    workspace: 'ws-alpha',
    channel: 'WhatsApp',
    direction: 'inbound',
    state: 'needs_reply',
    contact: 'Contact A',
    subject: 'Contact A · 2026-12-01',
    preview: 'Contact A: Can we talk today?',
    fullText: 'Contact A: Can we talk today?',
    messages: [],
    sourceFile: '2026-12-01-contact-a-whatsapp.md',
    threadId: null,
    threadLink: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  });

  it('separates machine senders, machine subjects, and bulk-mail bodies from people', () => {
    for (const sender of [
      'noreply@service.example',
      'Service <no-reply@service.example>',
      'donotreply@service.example',
      'Do-Not-Reply <mail@service.example>',
      'MAILER-DAEMON@mail.example',
      'postmaster@mail.example',
      'Tracker <notifications@tracker.example>',
      'alerts@cloud.example',
      'billing@vendor.example',
      'receipts+team@vendor.example',
      'updates@vendor.example',
      'newsletter@vendor.example',
      'Automated Alerts <ops@vendor.example>',
      'GitHub <ci@vendor.example>',
      'Stripe Billing',
      'Google Calendar <calendar-notification@google.example>',
      'Zoho Accounts',
      'Linear',
    ]) {
      expect(isAutomatedSender(sender), sender).toBe(true);
    }
    for (const sender of [
      'Contact A <contact.a@client.example>',
      'Partner One',
      'Teammate One at Linear <teammate.one@vendor.example>',
      'support@vendor.example',
      'billing.manager@client.example',
      'Teammate',
      '',
    ]) {
      expect(isAutomatedSender(sender), sender).toBe(false);
    }

    for (const subject of [
      'Your verification code',
      '482913 is your sign-in code',
      'OTP: 482913',
      'Security alert',
      'New sign-in to your account',
      'Weekly digest',
      'Reset your password',
      'Invitation: Planning Sync @ Mon 21 Dec 2026 10am (Contact A)',
      'Declined: Planning Sync @ Mon 21 Dec 2026 10am (Contact A)',
    ]) {
      expect(isAutomatedContent({ subject }), subject).toBe(true);
    }
    // A person writing about the same topics is never hidden
    for (const subject of [
      'OTP emails are delayed for our users',
      'Password reset is broken, can you look?',
      'Newsletter draft for review',
      'Invitation to bid on the redesign',
      'Launch timeline',
    ]) {
      expect(isAutomatedContent({ subject }), subject).toBe(false);
    }

    for (const text of [
      'Big sale this week.\n\nUnsubscribe from this list',
      'You can manage your preferences at any time.',
      'Please do not reply to this email.',
      'View this email in your browser',
      'This is an automated message.',
    ]) {
      expect(isAutomatedContent({ text }), text).toBe(true);
    }
    expect(isAutomatedContent({ text: 'Please do not reply to all, just to me.' })).toBe(false);
    expect(isAutomatedContent({ text: 'Can we move the launch to Thursday?' })).toBe(false);
  });

  it('recognises short closing acknowledgments and nothing that asks for something', () => {
    for (const text of [
      'ok',
      'okay',
      'k',
      'thanks',
      'thank you',
      'thx',
      'got it',
      'sounds good',
      'noted',
      'great',
      'cool',
      'perfect',
      'will do',
      'sure',
      'np',
      '👍',
      '🙏',
      '👌',
      '✅',
      'Ok thanks 👍',
      'Perfect, thank you so much!',
      'Thanks for the quick update.',
      'Sounds good, will do',
      'Noted with thanks',
    ]) {
      expect(isClosingAcknowledgment(text), text).toBe(true);
    }
    // A trailing name is still an acknowledgment when the caller names the people involved
    expect(isClosingAcknowledgment('Thanks, Operator')).toBe(false);
    expect(isClosingAcknowledgment('Thanks, Operator', ['Operator'])).toBe(true);

    for (const text of [
      '',
      'ok?',
      'Thanks, can you also add the export',
      'ok will check and call you',
      'Great, when can we start',
      'yes',
      '😕',
      'Thanks. I read the whole plan and I have a few changes for the second milestone before we sign.',
    ]) {
      expect(isClosingAcknowledgment(text), text).toBe(false);
    }
  });

  it('reads thanks and goodbyes in other languages as closing, only when the other side wrote them', () => {
    for (const text of ['Danke dir!', 'Vielen Dank, schönes Wochenende', '¡Perfecto, muchas gracias!', 'Merci beaucoup 🙏', 'Obrigada!',
      'شكراً جزيلاً', 'धन्यवाद!', 'ありがとうございます！', 'Спасибо большое', 'Danke scho\u0308n', 'İyi günler', 'Danke, bis morgen!', 'Bis bald!']) {
      expect(isClosingAcknowledgment(text, [], true), text).toBe(true);
      expect(isClosingAcknowledgment(text), text).toBe(false);
    }
    // Each of these can answer a question, or holds more than thanks.
    for (const text of ['Vale', 'Passt', 'Perfecto', 'Alles klar', 'Ja, danke', 'Gracias. El logo no funciona', 'Danke, und wann kommt das Logo',
      'Bis morgen', 'Hasta mañana', 'Bis morgen, danke']) {
      expect(isClosingAcknowledgment(text, [], true), text).toBe(false);
    }
  });

  it('takes a short answer in another language for the answer it is', () => {
    const last = (...lines: string[]) => {
      const parsed = extractLastMessages(whatsappLog('Contact A', lines.map((line, index) => `[2026-12-18 14:1${index}:00 +05:00] [id A${index}] ${line}`)), 'WhatsApp', ['Operator'])!;
      return classifyCommsAttention({ channel: 'WhatsApp', parsed, operatorNames: ['Operator'] }).waitReason;
    };
    expect(last('Contact A: ¿Te mando el logo el lunes?', 'Operator: Vale, gracias')).toBe('operator_replied');
    expect(last('Contact A: Soll ich das Logo am Montag schicken?', 'Operator: Ja, danke')).toBe('operator_replied');
    expect(last('Contact A: ¿Te mando el logo?', 'Operator: Vale, gracias', 'Contact A: ¡Gracias a ti!')).toBeNull();
    expect(last('Operator: El logo está listo.', 'Contact A: ¡Muchas gracias!')).toBe('acknowledged');
    // The other side's thanks answer nothing they asked before.
    expect(last('Contact A: ¿Me mandas el logo?', 'Contact A: ¡Gracias!')).toBeNull();
  });

  it('classifies who is waiting: person, operator, machine, acknowledgment, or call', () => {
    const classifyWhatsapp = (lines: string[]) => {
      const parsed = extractLastMessages(whatsappLog('Contact A', lines), 'WhatsApp', ['Operator'])!;
      return classifyCommsAttention({ channel: 'WhatsApp', parsed, operatorNames: ['Operator'] });
    };

    expect(
      classifyWhatsapp([
        '[2026-12-18 14:10:00 +05:00] [id A1] Operator: Checking in on the proposal.',
        '[2026-12-18 14:12:30 +05:00] [id A2] Contact A: Looks good, can we launch Monday?',
      ])
    ).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });

    expect(
      classifyWhatsapp([
        '[2026-12-18 14:12:30 +05:00] [id B1] Contact A: Can we launch Monday?',
        '[2026-12-18 14:20:00 +05:00] [id B2] Operator: Yes, Monday works.',
      ])
    ).toEqual({ direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' });

    expect(
      classifyWhatsapp([
        '[2026-12-18 14:20:00 +05:00] [id C1] Operator: Yes, Monday works.',
        '[2026-12-18 14:21:00 +05:00] [id C2] Contact A: ok thanks 👍',
      ])
    ).toEqual({ direction: 'inbound', state: 'waiting', waitReason: 'acknowledged' });

    // A question followed by "thanks" is still a question nobody answered
    expect(
      classifyWhatsapp([
        '[2026-12-18 14:20:00 +05:00] [id D1] Operator: Sent the invoice.',
        '[2026-12-18 14:21:00 +05:00] [id D2] Contact A: Can you also add the export?',
        '[2026-12-18 14:21:30 +05:00] [id D3] Contact A: thanks',
      ])
    ).toEqual({ direction: 'inbound', state: 'needs_reply', waitReason: null });

    const missive = (payload: unknown) =>
      `---\ntitle: "Team Missive comments"\n---\n# Team Missive\n\n~~~json\n${JSON.stringify(payload)}\n~~~\n`;

    // A teammate asking the operator something is a person waiting
    const teammate = extractLastMessages(
      missive({
        internal_comments: [
          { created_at: 1797480715, body: 'Operator, which branch should I deploy?', author: { name: 'Teammate One' } },
        ],
        external_messages: [],
      }),
      'Missive',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Missive', parsed: teammate }).state).toBe('needs_reply');

    // A teammate's chat is never scanned for bulk-mail markers
    const teammateQuote = extractLastMessages(
      missive({
        internal_comments: [
          {
            created_at: 1797480715,
            body: 'Their footer says do not reply to this email, so where do I answer?',
            author: { name: 'Teammate One' },
          },
        ],
      }),
      'Missive',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Missive', parsed: teammateQuote }).state).toBe('needs_reply');

    // A machine address hidden behind a display name is still a machine
    const vendorMail = extractLastMessages(
      missive({
        external_messages: [
          {
            delivered_at: 1797480715,
            preview: 'Your invoice is ready.',
            from_field: { name: 'Vendor', address: 'noreply@vendor.example' },
          },
        ],
      }),
      'Missive',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Missive', parsed: vendorMail })).toEqual({
      direction: 'inbound',
      state: 'waiting',
      waitReason: 'automated',
    });

    const call = extractLastMessages(
      '---\nchannel: call-recording\ntitle: Partner Weekly Sync\n---\n# Partner Weekly Sync\n\nSummary of the weekly call with the partner team.\n',
      'Calls',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Calls', parsed: call })).toEqual({
      direction: 'inbound',
      state: 'waiting',
      waitReason: 'call',
    });

    // An email that only says thanks, with a sign-off, closes the thread
    const thanksMail = extractLastMessages(
      emailNote(
        ['Sender: Partner One <partner.one@client.example>', 'Subject: Re: Launch timeline'],
        'Thanks, got it.\n\nBest,\nPartner One'
      ),
      'Email',
      ['Operator'],
      'operator@team.example'
    )!;
    expect(classifyCommsAttention({ channel: 'Email', parsed: thanksMail }).waitReason).toBe('acknowledged');
  });

  it('gives one conversation one identity across dated files and snapshots', () => {
    expect(conversationKeyForVaultFile('2026-12-17-contact-a-whatsapp.md', 'WhatsApp')).toBe(
      conversationKeyForVaultFile('2026-12-18-contact-a-whatsapp.md', 'WhatsApp')
    );
    expect(conversationKeyForVaultFile('2026-12-17-client-missive-tech-1200.md', 'Missive')).toBe(
      conversationKeyForVaultFile('2026-12-18-client-missive-tech-0500.md', 'Missive')
    );
    // A sibling topic with a longer name stays its own conversation
    expect(conversationKeyForVaultFile('2026-12-18-client-missive-tech-ops-0900.md', 'Missive')).not.toBe(
      conversationKeyForVaultFile('2026-12-18-client-missive-tech-1200.md', 'Missive')
    );
    // Each call keeps its own row and its existing id
    expect(conversationKeyForVaultFile('2026-12-18-client-call-1-transcript.md', 'Calls')).toBe(
      dedupeKeyForVaultFilename('2026-12-18-client-call-1-transcript.md')
    );

    const inbound = {
      subjectOverride: 'Launch timeline',
      lastSender: 'Partner One <partner.one@client.example>',
      isOperatorLast: false,
    };
    const followUp = { ...inbound, subjectOverride: 'RE: Fwd: Launch timeline' };
    const operatorReply = {
      subjectOverride: 'Re: Launch timeline',
      lastSender: 'Operator <operator@team.example>',
      isOperatorLast: true,
      recipient: 'Partner One <partner.one@client.example>',
    };
    const otherSender = { ...inbound, lastSender: 'Contact C <contact.c@client.example>' };
    const key = conversationKeyForVaultFile('2026-12-17-team-zoho-inbox-080000.md', 'Email', inbound);
    expect(conversationKeyForVaultFile('2026-12-18-team-zoho-inbox-090000.md', 'Email', followUp)).toBe(key);
    expect(conversationKeyForVaultFile('2026-12-18-team-zoho-sent-101500.md', 'Email', operatorReply)).toBe(key);
    expect(conversationKeyForVaultFile('2026-12-18-team-zoho-inbox-091500.md', 'Email', otherSender)).not.toBe(key);
  });

  it('scans a vault into one row per conversation and counts only people who are waiting', () => {
    const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-attention-'));
    try {
      const meetingsDir = path.join(tmpVault, 'meetings');
      fs.mkdirSync(meetingsDir, { recursive: true });
      const write = (name: string, content: string) => fs.writeFileSync(path.join(meetingsDir, name), content);

      // Contact A asked late on the 17th, the operator answered on the 18th: nobody is waiting
      write(
        '2026-12-17-contact-a-whatsapp.md',
        whatsappLog('Contact A', ['[2026-12-17 23:50:00 +05:00] [id W1] Contact A: Can we launch Monday?'])
      );
      write(
        '2026-12-18-contact-a-whatsapp.md',
        whatsappLog('Contact A', ['[2026-12-18 09:05:00 +05:00] [id W2] Operator: Yes, Monday works.'])
      );
      // Contact B asked on the 17th and only said thanks on the 18th: the question still waits
      write(
        '2026-12-17-contact-b-whatsapp.md',
        whatsappLog('Contact B', [
          '[2026-12-17 21:00:00 +05:00] [id X1] Operator: Sent the invoice.',
          '[2026-12-17 21:05:00 +05:00] [id X2] Contact B: Can you also add the export?',
        ])
      );
      write(
        '2026-12-18-contact-b-whatsapp.md',
        whatsappLog('Contact B', ['[2026-12-18 08:00:00 +05:00] [id X3] Contact B: thanks'])
      );
      // The same email thread captured on two days is one row
      write(
        '2026-12-17-team-zoho-inbox-080000.md',
        emailNote(
          ['Sender: Partner One <partner.one@client.example>', 'Subject: Launch timeline'],
          'Can we move the launch to Thursday?'
        )
      );
      write(
        '2026-12-18-team-zoho-inbox-090000.md',
        emailNote(
          ['Sender: Partner One <partner.one@client.example>', 'Subject: Re: Launch timeline'],
          'Following up, can we move the launch to Thursday?'
        )
      );
      // A second person in the same inbox on the same day is their own row
      write(
        '2026-12-18-team-zoho-inbox-091500.md',
        emailNote(
          ['Sender: Contact C <contact.c@client.example>', 'Subject: Contract question'],
          'Which clause covers the handover?'
        )
      );
      // Machines never wait
      write(
        '2026-12-18-team-zoho-inbox-093000.md',
        emailNote(['Sender: Tracker <notifications@tracker.example>', 'Subject: Issue assigned to you'], 'Issue 42 was assigned to you.')
      );
      write(
        '2026-12-18-team-zoho-inbox-094500.md',
        emailNote(
          ['Sender: Vendor News <hello@vendor.example>', 'Subject: December product news'],
          'Here is what shipped this month.\n\nUnsubscribe from these emails'
        )
      );
      write(
        '2026-12-18-team-zoho-inbox-095000.md',
        emailNote(['Sender: Vendor <accounts@vendor.example>', 'Subject: Your verification code'], 'Use 482913 to sign in.')
      );
      // The operator answered Contact D by email: the thread is one row and nobody is waiting
      write(
        '2026-12-18-team-zoho-inbox-100000.md',
        emailNote(['Sender: Contact D <contact.d@client.example>', 'Subject: Invoice 42'], 'Can you resend invoice 42?')
      );
      write(
        '2026-12-18-team-zoho-sent-101500.md',
        emailNote(
          ['Sender: Operator <operator@team.example>', 'To: Contact D <contact.d@client.example>', 'Subject: Re: Invoice 42'],
          'Resent just now.'
        )
      );
      // A Missive conversation across two days is one row; the operator spoke last
      const missiveSnapshot = (entries: { ts: number; name: string; text: string }[]) =>
        `---\ntitle: "Client Tech Missive comments"\n---\n# Client Tech\n\n~~~json\n${JSON.stringify({
          internal_comments: entries.map((e) => ({ created_at: e.ts, body: e.text, author: { name: e.name } })),
        })}\n~~~\n`;
      write(
        '2026-12-17-client-missive-tech-1200.md',
        missiveSnapshot([{ ts: 1797500000, name: 'Teammate One', text: 'Which branch should I deploy?' }])
      );
      write(
        '2026-12-18-client-missive-tech-0900.md',
        missiveSnapshot([
          { ts: 1797500000, name: 'Teammate One', text: 'Which branch should I deploy?' },
          { ts: 1797570000, name: 'Operator', text: 'Deploy the release branch.' },
        ])
      );
      write(
        '2026-12-18-partner-call-1-transcript.md',
        '---\nchannel: call-recording\ntitle: Partner Weekly Sync\n---\n# Partner Weekly Sync\n\nSummary of the weekly call with the partner team.\n'
      );

      const res = collectVaultComms(commsConfig(tmpVault));
      expect(res.scannedOk).toBe(true);
      const byContact = (name: string) => res.items.filter((i) => i.contact.includes(name));

      // 15 files, 10 conversations
      expect(res.items).toHaveLength(10);
      expect(new Set(res.items.map((i) => i.id)).size).toBe(10);
      expect([...res.supersededFiles].sort()).toEqual([
        '2026-12-17-client-missive-tech-1200.md',
        '2026-12-17-contact-a-whatsapp.md',
        '2026-12-17-contact-b-whatsapp.md',
        '2026-12-17-team-zoho-inbox-080000.md',
        '2026-12-18-team-zoho-inbox-100000.md',
      ]);

      const contactA = byContact('Contact A');
      expect(contactA).toHaveLength(1);
      expect(contactA[0]).toMatchObject({
        direction: 'waiting_external',
        state: 'waiting',
        waitReason: 'operator_replied',
        sourceFile: '2026-12-18-contact-a-whatsapp.md',
        workspace: 'ws-alpha',
      });
      // The thread reads across midnight, oldest first
      expect(contactA[0].messages!.map((m) => m.id)).toEqual(['W1', 'W2']);
      expect(contactA[0].updatedAt).toBe('2026-12-18T04:05:00.000Z');

      const contactB = byContact('Contact B');
      expect(contactB).toHaveLength(1);
      expect(contactB[0]).toMatchObject({ direction: 'inbound', state: 'needs_reply', waitReason: null });
      expect(contactB[0].messages!.map((m) => m.id)).toEqual(['X1', 'X2', 'X3']);

      const partner = byContact('Partner One');
      expect(partner).toHaveLength(1);
      expect(partner[0]).toMatchObject({
        channel: 'Email',
        state: 'needs_reply',
        sourceFile: '2026-12-18-team-zoho-inbox-090000.md',
        workspace: 'ws-alpha',
      });
      expect(byContact('Contact C')[0]).toMatchObject({ channel: 'Email', state: 'needs_reply' });
      expect(byContact('Contact D')).toHaveLength(1);
      expect(byContact('Contact D')[0]).toMatchObject({
        direction: 'waiting_external',
        state: 'waiting',
        waitReason: 'operator_replied',
      });
      for (const name of ['Tracker', 'Vendor News', 'Vendor']) {
        const bot = res.items.find((i) => i.contact === name)!;
        expect(bot, name).toMatchObject({ direction: 'inbound', state: 'waiting', waitReason: 'automated' });
      }
      expect(res.items.find((i) => i.channel === 'Missive')).toMatchObject({
        direction: 'waiting_external',
        state: 'waiting',
        waitReason: 'operator_replied',
        sourceFile: '2026-12-18-client-missive-tech-0900.md',
      });
      expect(res.items.find((i) => i.channel === 'Calls')).toMatchObject({ state: 'waiting', waitReason: 'call' });

      // Store: three people wait (Contact B, Partner One, Contact C), and the list holds exactly those
      const store = new Store(':memory:');
      // A row an older build wrote for the superseded day must not survive as a second bubble
      store.upsertCommsItem(
        storedRow({
          id: 'comm_legacy_day',
          preview: 'Contact A: Can we launch Monday?',
          sourceFile: '2026-12-17-contact-a-whatsapp.md',
        })
      );
      for (const item of res.items) store.upsertCommsItem(item);
      store.pruneSupersededVaultSnapshots(res.items, res.supersededFiles);
      expect(store.getCommsById('comm_legacy_day')).toBeNull();

      const counts = store.countActionableCommsByWorkspace();
      expect(counts).toEqual({ 'ws-alpha': 1, 'ws-beta': 2 });
      const waiting = store.listComms().filter((i) => i.direction === 'inbound' && i.state === 'needs_reply');
      expect(waiting.map((i) => i.contact).sort()).toEqual(['Contact B', 'Contact C', 'Partner One']);
      expect(store.getCommsById(contactA[0].id)).toMatchObject({
        waitReason: 'operator_replied',
        conversationKey: 'whatsapp:contact-a-whatsapp',
      });

      // A second scan of the same vault changes nothing
      const again = collectVaultComms(commsConfig(tmpVault));
      for (const item of again.items) store.upsertCommsItem(item);
      store.pruneSupersededVaultSnapshots(again.items, again.supersededFiles);
      expect(store.countActionableCommsByWorkspace()).toEqual(counts);
      expect(store.listComms()).toHaveLength(10);
      store.close();
    } finally {
      fs.rmSync(tmpVault, { recursive: true, force: true });
    }
  });

  it('keeps the badge and the list in step for stored rows, archived rows, and drafts', () => {
    const store = new Store(':memory:');
    const classify = (item: CommsItem) => classifyStoredCommsItem(item, ['Operator']);

    // Two rows an older build wrote for one chat on two days: only the newest day is the truth
    store.upsertCommsItem(
      storedRow({ id: 'comm_day_1', sourceFile: '2026-12-01-contact-a-whatsapp.md', updatedAt: '2026-12-01T10:00:00.000Z' })
    );
    store.upsertCommsItem(
      storedRow({
        id: 'comm_day_2',
        direction: 'waiting_external',
        state: 'waiting',
        preview: 'Operator: Yes, today at four.',
        sourceFile: '2026-12-02-contact-a-whatsapp.md',
        updatedAt: '2026-12-02T10:00:00.000Z',
      })
    );
    // A single stored conversation outside the scan is never deleted
    store.upsertCommsItem(
      storedRow({
        id: 'comm_partner',
        contact: 'Partner One',
        preview: 'Partner One: Please confirm the scope.',
        sourceFile: '2026-12-03-partner-one-whatsapp.md',
        workspace: 'ws-beta',
      })
    );
    // Older bot mail and an older closing acknowledgment that an earlier build marked needs_reply
    store.upsertCommsItem(
      storedRow({
        id: 'comm_bot',
        channel: 'Email',
        contact: 'Service',
        subject: 'Your receipt · 2026-12-04',
        preview: 'Service <noreply@service.example>: Your receipt - Payment received.',
        fullText: 'Payment received.',
        sourceFile: '2026-12-04-team-zoho-inbox-080000.md',
      })
    );
    store.upsertCommsItem(
      storedRow({
        id: 'comm_ack',
        contact: 'Contact E',
        preview: 'Contact E: ok thanks 👍',
        messages: [
          { id: 'm1', sender: 'Operator', isOperator: true, sentAt: '2026-12-05T10:00:00.000Z', text: 'Deployed.' },
          { id: 'm2', sender: 'Contact E', isOperator: false, sentAt: '2026-12-05T10:01:00.000Z', text: 'ok thanks 👍' },
        ],
        sourceFile: '2026-12-05-contact-e-whatsapp.md',
      })
    );
    // Things that are never a person waiting
    store.upsertCommsItem(
      storedRow({ id: 'comm_call', channel: 'Calls', state: 'waiting', waitReason: 'call', sourceFile: '2026-12-05-partner-call-1-transcript.md' })
    );
    store.upsertCommsItem(
      storedRow({
        id: 'draft_pending',
        direction: 'outbound_draft',
        state: 'pending_review',
        sourceFile: null,
        threadId: 'thread-draft-1',
      })
    );
    store.upsertCommsItem(storedRow({ id: 'comm_archived', contact: 'Contact F', sourceFile: '2026-12-06-contact-f-whatsapp.md' }));
    store.updateCommsState('comm_archived', 'archived');

    expect(store.pruneSupersededVaultSnapshots([])).toBe(1);
    expect(store.getCommsById('comm_day_1')).toBeNull();
    expect(store.getCommsById('comm_day_2')).not.toBeNull();
    expect(store.getCommsById('comm_partner')).not.toBeNull();

    expect(store.reclassifyStoredVaultComms(new Set(), classify)).toBe(2);
    expect(store.getCommsById('comm_bot')).toMatchObject({ state: 'waiting', waitReason: 'automated' });
    expect(store.getCommsById('comm_ack')).toMatchObject({ state: 'waiting', waitReason: 'acknowledged' });
    expect(store.getCommsById('comm_partner')).toMatchObject({ state: 'needs_reply', waitReason: null });
    // A row the current scan refreshed is left to the collector
    store.upsertCommsItem(storedRow({ id: 'comm_fresh_bot', preview: 'noreply@service.example: Hello', sourceFile: '2026-12-07-other-whatsapp.md' }));
    expect(store.reclassifyStoredVaultComms(new Set(['comm_fresh_bot']), classify)).toBe(0);
    store.updateCommsState('comm_fresh_bot', 'archived');

    // Only Partner One waits: drafts, calls, archived rows, bots, and acknowledgments never count
    expect(store.countActionableCommsByWorkspace()).toEqual({ 'ws-beta': 1 });

    // A waiting person is never pushed out of the list by newer rows that nobody waits on
    for (let i = 0; i < 90; i++) {
      store.upsertCommsItem(
        storedRow({
          id: `comm_noise_${i}`,
          state: 'waiting',
          waitReason: 'automated',
          contact: `Service ${i}`,
          sourceFile: `2026-12-10-service-${i}-whatsapp.md`,
          updatedAt: `2026-12-10T10:${String(i % 60).padStart(2, '0')}:00.000Z`,
        })
      );
    }
    const listed = store.listComms();
    const listedWaiting = listed.filter((i) => i.direction === 'inbound' && i.state === 'needs_reply');
    expect(listedWaiting.map((i) => i.id)).toEqual(['comm_partner']);
    expect(listedWaiting.length).toBe(
      Object.values(store.countActionableCommsByWorkspace()).reduce((sum, n) => sum + n, 0)
    );

    // An archived conversation reopens for a real request, never for a closing "thanks"
    store.upsertCommsItem(
      storedRow({ id: 'comm_archived', contact: 'Contact F', state: 'waiting', waitReason: 'acknowledged', preview: 'Contact F: thanks', sourceFile: '2026-12-06-contact-f-whatsapp.md' })
    );
    expect(store.getCommsById('comm_archived')).toMatchObject({ state: 'archived', waitReason: null });
    store.upsertCommsItem(
      storedRow({ id: 'comm_archived', contact: 'Contact F', preview: 'Contact F: One more thing, can you add the export?', sourceFile: '2026-12-06-contact-f-whatsapp.md' })
    );
    expect(store.getCommsById('comm_archived')!.state).toBe('needs_reply');
    store.close();
  });

  it('blocks irreversible merge/deploy/erase defaults, separates email feeds, preserves archived emails, and avoids Missive/client misclassification', () => {
    // 1. Irreversible actions are never marked reversible or accepted via default choice
    for (const action of [
      'Merge PR #42 into main',
      'Deploy the release to production',
      'Permanently erase all backups',
    ]) {
      const classified = classifyDefaultAction(action);
      expect(classified.hasDefault, action).toBe(true);
      expect(classified.reversible, action).toBe(false);
    }

    const store = new Store(':memory:');
    const cardRes = store.upsertCard({
      fingerprint: 'fp_irrev_guard',
      kind: 'decision',
      workspace: 'ws-alpha',
      priority: 'normal',
      basePriority: 'normal',
      score: 50,
      status: 'open',
      title: 'Release Guard',
      summary: 'Merge PR #42 into main',
      body: 'Merge PR #42 into main',
      recommendedDefault: 'Merge PR #42 into main',
      defaultDeadlinePkt: null,
      reversibleDefault: true,
      items: [
        {
          ask: 'Merge PR #42?',
          defaultAction: 'Merge PR #42 into main',
          hasDefault: true,
          reversible: true,
          deadlinePkt: null,
        },
      ],
      threadId: 'thread-irrev',
      threadTitle: 'Release Guard',
      threadLink: 't3-thread://v2/env/thread-irrev',
      sourceRef: 't3:thread-irrev',
      sender: 'Release Guard',
      channel: 'T3 Thread',
      buriedTurns: 0,
      askCreatedAt: new Date().toISOString(),
      snoozedUntil: null,
      resolvedAt: null,
      resolutionNote: null,
      appliedRuleIds: [],
      metadata: {},
    });
    const reloaded = store.getCardById(cardRes.card.id)!;
    expect(reloaded.items[0].reversible).toBe(false);
    expect(reloaded.reversibleDefault).toBe(false);
    const rejected = validateAndComposeDecisions(
      {
        ...reloaded,
        items: [{ ...reloaded.items[0], reversible: true }],
      },
      { decisions: [{ index: 0, choice: 'default', expectedDefaultAction: 'Merge PR #42 into main' }] },
      os.tmpdir()
    );
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.status).toBe(400);

    // 2. Separate email feeds in different workspaces never collapse onto one conversation key
    const sameThread = {
      subjectOverride: 'Contract review',
      lastSender: 'Partner One <partner.one@client.example>',
      isOperatorLast: false,
    };
    const keyWsA = conversationKeyForVaultFile('2026-12-18-ws-a-zoho-inbox-120000.md', 'Email', sameThread);
    const keyWsB = conversationKeyForVaultFile('2026-12-18-ws-b-gmail-inbox-120000.md', 'Email', sameThread);
    expect(keyWsA).not.toBe(keyWsB);

    // 3. Archiving a noon email survives a 13:00 snapshot of the same feed carrying a different subject
    store.upsertCommsItem({
      id: 'comm_email_noon',
      workspace: 'ws-alpha',
      channel: 'Email',
      direction: 'inbound',
      state: 'needs_reply',
      conversationKey: 'email:ws-a-zoho:invoice:partner.one@client.example',
      waitReason: null,
      contact: 'Partner One',
      subject: 'Invoice · 2026-12-18',
      preview: 'Partner One: Attached invoice',
      fullText: 'Attached invoice',
      sourceFile: '2026-12-18-ws-a-zoho-1200.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T12:00:00.000Z',
      updatedAt: '2026-12-18T12:00:00.000Z',
    });
    store.updateCommsState('comm_email_noon', 'archived');
    store.upsertCommsItem({
      id: 'comm_email_1300',
      workspace: 'ws-alpha',
      channel: 'Email',
      direction: 'inbound',
      state: 'needs_reply',
      conversationKey: 'email:ws-a-zoho:roadmap:contact.b@client.example',
      waitReason: null,
      contact: 'Contact B',
      subject: 'Roadmap · 2026-12-18',
      preview: 'Contact B: Quick roadmap question?',
      fullText: 'Quick roadmap question?',
      sourceFile: '2026-12-18-ws-a-zoho-1300.md',
      threadId: null,
      threadLink: null,
      createdAt: '2026-12-18T13:00:00.000Z',
      updatedAt: '2026-12-18T13:00:00.000Z',
    });
    expect(
      store.pruneSupersededVaultSnapshots([{ id: 'comm_email_1300', sourceFile: '2026-12-18-ws-a-zoho-1300.md' }])
    ).toBe(0);
    expect(store.getCommsById('comm_email_noon')).not.toBeNull();
    expect(store.getCommsById('comm_email_noon')!.state).toBe('archived');

    // 4. Successive email snapshots in one feed preserve an unanswered question followed by "Thanks"
    const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-email-burst-'));
    try {
      const meetingsDir = path.join(tmpVault, 'meetings');
      fs.mkdirSync(meetingsDir, { recursive: true });
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-ws-a-zoho-1200.md'),
        [
          '---',
          'source: zoho-mail',
          'title: Partner One',
          '---',
          '- **Sender:** Partner One <partner.one@client.example>',
          '- **Subject:** Launch scope',
          '',
          'Can you confirm whether the export API ships this week?',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(meetingsDir, '2026-12-18-ws-a-zoho-1300.md'),
        [
          '---',
          'source: zoho-mail',
          'title: Partner One',
          '---',
          '- **Sender:** Partner One <partner.one@client.example>',
          '- **Subject:** Re: Launch scope',
          '',
          'Thanks!',
        ].join('\n')
      );
      const scanned = collectVaultComms({
        ...loadConfig(),
        vaultDir: tmpVault,
        operatorNames: ['Operator'],
        operatorEmail: 'operator@team.example',
        workspaces: [{ id: 'ws-a', label: 'Alpha', threadTitlePatterns: [], commsFilePatterns: ['ws-a'], trackerSources: [] }],
      });
      expect(scanned.items.length).toBe(1);
      expect(scanned.items[0].state).toBe('needs_reply');
      expect(scanned.items[0].messages?.length).toBe(2);
    } finally {
      fs.rmSync(tmpVault, { recursive: true, force: true });
    }

    // 5. Real client questions about password reset links or unsubscribe buttons are NEVER dropped as automated
    const pwClient = extractLastMessages(
      [
        '---',
        'source: zoho-mail',
        'title: Partner One',
        '---',
        '- **Sender:** Partner One <partner.one@client.example>',
        '- **Subject:** Password reset link expired',
        '',
        'Hey, the password reset link expired when I tried signing in. Can you resend?',
      ].join('\n'),
      'Email',
      ['Operator'],
      'operator@team.example'
    )!;
    expect(classifyCommsAttention({ channel: 'Email', parsed: pwClient }).state).toBe('needs_reply');

    const unsubClient = extractLastMessages(
      [
        '---',
        'source: zoho-mail',
        'title: Partner One',
        '---',
        '- **Sender:** Partner One <partner.one@client.example>',
        '- **Subject:** Footer bug',
        '',
        'Can you fix the unsubscribe button on the account settings page?',
      ].join('\n'),
      'Email',
      ['Operator'],
      'operator@team.example'
    )!;
    expect(classifyCommsAttention({ channel: 'Email', parsed: unsubClient }).state).toBe('needs_reply');

    // 6. Missive teammate quoting "do not reply" stays needs_reply on stored reclassification;
    //    Missive external newsletter whose unsubscribe footer lives only in body is automated
    const missiveTeammate = extractLastMessages(
      [
        '---',
        'channel: missive',
        'title: Client Tech',
        '---',
        '```json',
        JSON.stringify({
          internal_comments: [
            { created_at: 1797480715, author: { name: 'Teammate One' }, body: 'Careful, the client wrote do not reply on the old thread — should we escalate?' },
          ],
          external_messages: [],
        }),
        '```',
      ].join('\n'),
      'Missive',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Missive', parsed: missiveTeammate }).state).toBe('needs_reply');
    expect(
      classifyStoredCommsItem({
        id: 'comm_m_team',
        workspace: 'ws-a',
        channel: 'Missive',
        direction: 'inbound',
        state: 'needs_reply',
        contact: 'Client Tech',
        subject: 'Client Tech · 2026-12-18',
        preview: `Teammate One: ${missiveTeammate.lastLine}`,
        fullText: missiveTeammate.tailBlock,
        messages: missiveTeammate.messages,
        sourceFile: '2026-12-18-client-missive-1200.md',
        threadId: null,
        threadLink: null,
        createdAt: '2026-12-18T12:00:00.000Z',
        updatedAt: '2026-12-18T12:00:00.000Z',
      }).state
    ).toBe('needs_reply');

    const missiveNewsletter = extractLastMessages(
      [
        '---',
        'channel: missive',
        'title: Digest',
        '---',
        '```json',
        JSON.stringify({
          internal_comments: [],
          external_messages: [
            {
              delivered_at: 1797480715,
              preview: 'Top engineering updates this week',
              body: '<p>Top engineering updates this week.</p><p><a href="https://example.com">Click here to unsubscribe from these emails</a></p>',
              from_field: { name: 'Weekly News', address: 'editor@news.example' },
            },
          ],
        }),
        '```',
      ].join('\n'),
      'Missive',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Missive', parsed: missiveNewsletter })).toEqual({
      direction: 'inbound',
      state: 'waiting',
      waitReason: 'automated',
    });
    // Stored Missive item preserves body-only automated evidence even though preview had none
    expect(
      classifyStoredCommsItem({
        id: 'comm_m_news',
        workspace: 'ws-a',
        channel: 'Missive',
        direction: 'inbound',
        state: 'needs_reply',
        contact: 'Weekly News',
        subject: 'Digest · 2026-12-18',
        preview: 'Weekly News: Top engineering updates this week',
        fullText: 'Weekly News: Top engineering updates this week',
        messages: missiveNewsletter.messages,
        sourceFile: '2026-12-18-digest-missive-1200.md',
        threadId: null,
        threadLink: null,
        createdAt: '2026-12-18T12:00:00.000Z',
        updatedAt: '2026-12-18T12:00:00.000Z',
      }).waitReason
    ).toBe('automated');

    // 7. Round 2 hardening: broader irreversible defaults + affirmative against irreversible asks
    for (const action of [
      'squash and merge at 18:00 PKT',
      'auto-merge once checks pass',
      'push to main',
      'git push --force',
      'ship to production tonight',
      'run the migration on the production database',
      'remove all user records older than 90 days',
      'terraform destroy the old stack',
      'tell the client we are delayed',
      'buy the domain',
      'cancel the subscription',
    ]) {
      expect(classifyDefaultAction(action).reversible, action).toBe(false);
    }
    for (const def of ['ok', 'Approve', 'Ship it', 'Confirmed', 'Proceed']) {
      expect(classifyDefaultAction(def, 'Should I delete all customer records?').reversible, def).toBe(false);
      expect(classifyDefaultAction(def, 'Should I merge #42?').reversible, def).toBe(false);
      expect(classifyDefaultAction(def, 'Should I merge the PR?').reversible, def).toBe(false);
      expect(classifyDefaultAction(def, 'Should I merge this?').reversible, def).toBe(false);
    }
    expect(classifyDefaultAction('Keep PR #42 open for review', 'Should I merge #42?').reversible).toBe(true);

    // 8. Round 2 Comms: Alert:/Cleared: subjects, standalone Unsubscribe, client password reset expiry,
    // newer Missive comments key, frontmatter account collapsing descriptive filenames, unparsed sender quiet,
    // and trusted workspace precedence
    expect(isAutomatedContent({ subject: 'Alert: Service latency exceeded' })).toBe(true);
    expect(isAutomatedContent({ subject: 'Cleared: Service latency recovered' })).toBe(true);
    expect(isAutomatedContent({ subject: 'Your password reset link expired' })).toBe(false);
    expect(isAutomatedContent({ text: 'Hello\n\nUnsubscribe\n' })).toBe(true);
    expect(isAutomatedContent({ text: 'Click here to unsubscribe' })).toBe(true);

    const newerMissive = extractLastMessages(
      [
        '---',
        'source: missive',
        '---',
        '```json',
        JSON.stringify({
          comments: [
            { created_at: 1797480710, author: { name: 'Teammate A' }, body: 'Can you approve?' },
            { created_at: 1797480720, author: { name: 'Operator' }, body: 'done' },
          ],
        }),
        '```',
      ].join('\n'),
      'Missive',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Missive', parsed: newerMissive }).waitReason).toBe('operator_replied');

    const unparsedEmail = extractLastMessages(
      ['---', 'source: zoho-mail', '---', 'General archive summary without any parsed sender header.'].join('\n'),
      'Email',
      ['Operator']
    )!;
    expect(classifyCommsAttention({ channel: 'Email', parsed: unparsedEmail })).toEqual({
      direction: 'inbound',
      state: 'waiting',
      waitReason: 'unparsed',
    });

    // Two different descriptive email filenames with the same frontmatter account collapse to ONE key
    const k1 = conversationKeyForVaultFile(
      '2026-12-16-project-zoho-round-6-0800.md',
      'Email',
      { subjectOverride: 'Re: Status update', lastSender: 'alice@partner.example', isOperatorLast: false },
      'ops@workspace-a.example'
    );
    const k2 = conversationKeyForVaultFile(
      '2026-12-18-project-zoho-backlog-0600.md',
      'Email',
      { subjectOverride: 'Status update', lastSender: 'alice@partner.example', isOperatorLast: false },
      'ops@workspace-a.example'
    );
    const kOtherAccount = conversationKeyForVaultFile(
      '2026-12-18-project-zoho-backlog-0600.md',
      'Email',
      { subjectOverride: 'Status update', lastSender: 'alice@partner.example', isOperatorLast: false },
      'ops@workspace-b.example'
    );
    expect(k1).toBe(k2);
    expect(k1).not.toBe(kOtherAccount);

    store.close();
  });
});
