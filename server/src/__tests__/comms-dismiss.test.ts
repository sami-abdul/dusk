import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aboutPerson } from '../comms/about.js';
import { LinkedWork } from '../comms/linked-work.js';
import { WhoIsMe } from '../comms/me.js';
import { CommsPeople } from '../comms/people.js';
import { CommsSummaries } from '../comms/summaries.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { createApp } from '../index.js';
import type { CommsItem } from '../types.js';

vi.mock('../collectors/health.js', () => ({
  collectHealthAndUsage: vi.fn(async () => ({ health: [], subscriptions: [], alertCards: [], failedSourcePrefixes: [] })),
  isActionableHealthIssue: () => false,
  isTrackerAuthError: () => false,
}));
vi.mock('../collectors/trackers.js', () => ({
  getTodayPkt: () => '2026-12-24',
  collectLinearTrackers: vi.fn(async () => ({ items: [], error: null })),
  collectPlaneTrackers: vi.fn(async () => ({ items: [], error: null })),
}));
vi.mock('../services/push.js', () => ({
  PushService: class {
    getPublicKey() { return null; }
    wouldNotify() { return false; }
    async notifyForCard() { return false; }
  },
}));

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const dirs: string[] = [];
const apps: Awaited<ReturnType<typeof createApp>>[] = [];

function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-comms-dismiss-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.app.close();
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function whatsappChat(overrides: Partial<CommsItem> = {}): CommsItem {
  const sentAt = '2026-12-24T10:00:00.000Z';
  const messages = overrides.messages ?? [
    { id: 'wa-1', sender: 'Dana Reyes', isOperator: false, sentAt, text: 'Can we move it to Friday?', keyText: 'Can we move it to Friday?' },
  ];
  const fullText = overrides.fullText ?? messages.map((m) => `${m.sender}: ${m.text}`).join('\n');
  return {
    id: 'wa-dana',
    workspace: 'studio',
    channel: 'WhatsApp',
    direction: 'inbound',
    state: 'needs_reply',
    conversationKey: 'whatsapp-mac:491701234567@s.whatsapp.net',
    sourceMessageId: messages.at(-1)?.id ?? null,
    lastInboundAt: messages.findLast((m) => !m.isOperator)?.sentAt ?? sentAt,
    lastActivityAt: messages.at(-1)?.sentAt ?? sentAt,
    waitReason: null,
    contact: 'Dana Reyes',
    subject: 'Dana Reyes',
    preview: messages.at(-1)?.text ?? '',
    fullText,
    messages,
    sourceFile: null,
    threadId: null,
    threadLink: null,
    createdAt: sentAt,
    updatedAt: sentAt,
    ...overrides,
  };
}

function makeDraft(overrides: Partial<CommsItem> = {}): CommsItem {
  const at = '2026-12-24T10:05:00.000Z';
  return {
    id: 'draft-dana',
    workspace: 'studio',
    channel: 'WhatsApp',
    direction: 'outbound_draft',
    state: 'pending_review',
    contact: 'Dana Reyes',
    subject: 'Dana Reyes',
    preview: 'Friday works.',
    fullText: 'Friday works.',
    sourceFile: null,
    threadId: 'thread-1',
    threadLink: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

function testConfig(dir: string) {
  return {
    ...loadConfig(),
    apiToken: null,
    t3DataDir: path.join(dir, 'no-t3'),
    t3HistoryBin: path.join(dir, 'no-t3-history'),
    t3CliBin: path.join(dir, 'no-t3-cli'),
    vaultDir: path.join(dir, 'no-vault'),
    wattsonDir: path.join(dir, 'no-kit'),
    operatorNames: ['Operator'],
    workspaces: [{ id: 'studio', label: 'Studio', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [] }],
  };
}

async function bootApp() {
  const dir = tempDir();
  const dbPath = path.join(dir, 'inbox.sqlite');
  const config = testConfig(dir);
  const app = await createApp({ dbPath, disableTimer: true, configOverride: config, uploadsDir: path.join(dir, 'uploads') });
  apps.push(app);
  return { ...app, dir, dbPath, config };
}

describe('Dismiss in Comms', () => {
  it('dismisses a waiting conversation, keeps it under All, leaves drafts alone, logs Recent activity, and restores on Undo', async () => {
    const { app, store, config } = await bootApp();
    const chat = whatsappChat();
    const draft = makeDraft();
    store.upsertCommsItem(chat);
    store.upsertCommsItem(draft);

    // Drafts cannot be dismissed
    const draftRes = await app.inject({
      method: 'POST',
      url: `/api/comms/${draft.id}/action`,
      payload: { action: 'dismiss' },
    });
    expect(draftRes.statusCode).toBe(409);
    expect(store.getCommsById(draft.id)?.state).toBe('pending_review');

    // Dismiss the incoming conversation
    const dismissRes = await app.inject({
      method: 'POST',
      url: `/api/comms/${chat.id}/action`,
      payload: {
        action: 'dismiss',
        expectedBodyHash: sha256(chat.fullText),
        expectedEventId: chat.sourceMessageId,
        expectedLastInboundAt: chat.lastInboundAt,
      },
    });
    expect(dismissRes.statusCode).toBe(200);
    const afterDismiss = dismissRes.json().snapshot;
    const dismissedItem = store.getCommsById(chat.id)!;
    expect(dismissedItem.state).toBe('waiting');
    expect(dismissedItem.waitReason).toBe('dismissed');
    expect(store.getCommsById(draft.id)?.state).toBe('pending_review');

    // Stays under All (not archived), no longer waiting on you
    const dana = afterDismiss.people.find((p: { name: string }) => p.name === 'Dana Reyes');
    expect(dana).toBeDefined();
    expect(dana.next).toBe('draft');
    const chatEntry = dana.conversations.find((c: { itemId: string }) => c.itemId === chat.id);
    expect(chatEntry.next).toBe('none');
    expect(chatEntry.archived).toBeUndefined();

    // About says it was dismissed
    const people = new CommsPeople(store, config);
    const about = aboutPerson(chat.id, {
      store,
      people,
      summaries: new CommsSummaries(store),
      linkedWork: new LinkedWork(store),
      config,
      hiddenGroups: () => new Set(),
    });
    expect(about?.status.line).toContain('draft');

    // Recent activity records the dismiss
    expect(afterDismiss.recentAudit[0]).toMatchObject({
      action: 'comms_dismiss',
      targetType: 'comms',
      targetId: chat.id,
      summary: 'Dismissed: Dana Reyes',
      detail: 'WhatsApp',
    });

    // Undo puts it back in Waiting on you
    const undoRes = await app.inject({
      method: 'POST',
      url: `/api/comms/${chat.id}/action`,
      payload: {
        action: 'undismiss',
        expectedEventId: chat.sourceMessageId,
        expectedLastInboundAt: chat.lastInboundAt,
      },
    });
    expect(undoRes.statusCode).toBe(200);
    const afterUndo = undoRes.json().snapshot;
    const restoredItem = store.getCommsById(chat.id)!;
    expect(restoredItem.state).toBe('needs_reply');
    expect(restoredItem.waitReason).toBeNull();
    const danaBack = afterUndo.people.find((p: { name: string }) => p.name === 'Dana Reyes');
    expect(danaBack.next).toBe('you');
    expect(afterUndo.recentAudit[0]).toMatchObject({
      action: 'comms_undismiss',
      targetType: 'comms',
      targetId: chat.id,
      summary: 'Back in Waiting on you: Dana Reyes',
      detail: 'WhatsApp',
    });
  });

  it('rejects a stale dismiss when a newer inbound message arrived meanwhile', async () => {
    const { app, store } = await bootApp();
    const older = whatsappChat();
    store.upsertCommsItem(older);

    const newerAt = '2026-12-24T10:12:00.000Z';
    const newer = whatsappChat({
      messages: [
        ...older.messages!,
        { id: 'wa-2', sender: 'Dana Reyes', isOperator: false, sentAt: newerAt, text: 'Actually, can we meet at 15:00?', keyText: 'Actually, can we meet at 15:00?' },
      ],
      sourceMessageId: 'wa-2',
      lastInboundAt: newerAt,
      lastActivityAt: newerAt,
      updatedAt: newerAt,
    });
    store.upsertCommsItem(newer);

    // Client still holds older timestamps
    const res = await app.inject({
      method: 'POST',
      url: `/api/comms/${older.id}/action`,
      payload: {
        action: 'dismiss',
        expectedBodyHash: sha256(older.fullText),
        expectedEventId: older.sourceMessageId,
        expectedLastInboundAt: older.lastInboundAt,
      },
    });
    expect(res.statusCode).toBe(409);
    expect(store.getCommsById(older.id)?.state).toBe('needs_reply');
  });

  it('survives restarts, repeated reads, later contact and own-name resolution, and tidying, and reopens on a new message', () => {
    const dir = tempDir();
    const dbPath = path.join(dir, 'inbox.sqlite');
    const config = testConfig(dir);
    let store = new Store(dbPath);

    const initial = whatsappChat({
      contact: '+491701234567',
      subject: '+491701234567',
      messages: [
        { id: 'wa-0', sender: 'Alex', isOperator: false, sentAt: '2026-12-24T09:50:00.000Z', text: 'Checking in.', keyText: 'Checking in.' },
        { id: 'wa-1', sender: '+491701234567', isOperator: false, sentAt: '2026-12-24T10:00:00.000Z', text: 'Ping @123450000000001?', keyText: 'Ping @123450000000001?' },
      ],
      sourceMessageId: 'wa-1',
      lastInboundAt: '2026-12-24T10:00:00.000Z',
      lastActivityAt: '2026-12-24T10:00:00.000Z',
    });
    store.upsertCommsItem(initial);
    expect(store.resolveCommsEvent(store.getCommsById(initial.id)!, 'dismissed')).toBe(true);

    // 1. Restart: reopen Store from disk
    store.close();
    store = new Store(dbPath);
    expect(store.getCommsById(initial.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });

    // 2. About reports dismissed reason clearly when no draft stands beside it
    const about = aboutPerson(initial.id, {
      store,
      people: new CommsPeople(store, config),
      summaries: new CommsSummaries(store),
      linkedWork: new LinkedWork(store),
      config,
      hiddenGroups: () => new Set(),
    });
    expect(about?.status.line).toBe('You dismissed this. Nobody waits for you.');

    // 3. Re-read of the same messages keeps it dismissed (not needs_reply, not resolved_by_reconciler)
    store.upsertCommsItem(initial);
    expect(store.getCommsById(initial.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });

    // 4. A WhatsApp contact and mention name comes later (rename + next full read)
    const renamedMessages = [
      { id: 'wa-0', sender: 'Alex', isOperator: false, sentAt: '2026-12-24T09:50:00.000Z', text: 'Checking in.', keyText: 'Checking in.' },
      { id: 'wa-1', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-24T10:00:00.000Z', text: 'Ping @Mira Holt?', keyText: 'Ping @123450000000001?' },
    ];
    store.renameCommsPeople({
      id: initial.id,
      contact: 'Dana Reyes',
      subject: 'Dana Reyes',
      preview: 'Dana Reyes: Ping @Mira Holt?',
      fullText: renamedMessages.map((m) => `${m.sender}: ${m.text}`).join('\n'),
      messages: renamedMessages,
    });
    expect(store.getCommsById(initial.id)).toMatchObject({ contact: 'Dana Reyes', state: 'waiting', waitReason: 'dismissed' });
    store.upsertCommsItem(whatsappChat({
      id: initial.id,
      contact: 'Dana Reyes',
      subject: 'Dana Reyes',
      messages: renamedMessages,
      sourceMessageId: 'wa-1',
      lastInboundAt: '2026-12-24T10:00:00.000Z',
      lastActivityAt: '2026-12-24T10:00:00.000Z',
    }));
    expect(store.getCommsById(initial.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });

    // 5. Own-name resolution ("This is me") via WhoIsMe keeps it dismissed on repair and next read
    const me = new WhoIsMe(store, config, () => []);
    me.say('Alex', true);
    expect(store.getCommsById(initial.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });
    const afterMe = store.getCommsById(initial.id)!;
    store.upsertCommsItem({ ...afterMe, state: 'needs_reply', waitReason: null });
    expect(store.getCommsById(initial.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });

    // 6. Tidying reclassify skips dismissed rows
    expect(store.reclassifyStoredVaultComms(new Set(), () => ({ state: 'waiting', waitReason: 'acknowledged' }))).toBe(0);
    expect(store.getCommsById(initial.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });

    // 7. A newer inbound message that waits on the operator reopens it
    const nextAt = '2026-12-24T11:30:00.000Z';
    store.upsertCommsItem(whatsappChat({
      id: initial.id,
      contact: 'Dana Reyes',
      subject: 'Dana Reyes',
      messages: [
        ...afterMe.messages!,
        { id: 'wa-2', sender: 'Dana Reyes', isOperator: false, sentAt: nextAt, text: 'Any update on Friday?', keyText: 'Any update on Friday?' },
      ],
      sourceMessageId: 'wa-2',
      lastInboundAt: nextAt,
      lastActivityAt: nextAt,
      updatedAt: nextAt,
    }));
    expect(store.getCommsById(initial.id)).toMatchObject({ state: 'needs_reply', waitReason: null });

    store.close();
  });

  it('closes a linked_item card on dismiss and reopens it on undo', async () => {
    const { app, store } = await bootApp();
    const slackItem = whatsappChat({
      id: 'slack-mira',
      channel: 'Slack',
      conversationKey: 'D-MIRA',
      contact: 'Mira Holt',
      subject: 'Mira Holt',
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'DM' },
    });
    store.upsertCommsItem(slackItem);
    store.upsertCard({
      id: 'card-slack-mira',
      fingerprint: slackItem.id,
      workspace: 'studio',
      kind: 'linked_item',
      priority: 'normal',
      basePriority: 'normal',
      status: 'open',
      title: 'Mira Holt on Slack',
      summary: 'Can we move it to Friday?',
      body: 'Can we move it to Friday?',
      recommendedDefault: null,
      defaultDeadlinePkt: null,
      reversibleDefault: false,
      sender: 'Mira Holt',
      channel: 'Slack',
      sourceRef: null,
      threadTitle: null,
      buriedTurns: 0,
      appliedRuleIds: [],
      score: 50,
      askCreatedAt: slackItem.createdAt,
      dueAt: null,
      snoozedUntil: null,
      resolvedAt: null,
      resolutionNote: null,
      threadId: null,
      threadLink: null,
      askMessageId: null,
      items: [],
      metadata: { commsId: slackItem.id },
    });

    const d = await app.inject({
      method: 'POST',
      url: `/api/comms/${slackItem.id}/action`,
      payload: {
        action: 'dismiss',
        expectedBodyHash: sha256(slackItem.fullText),
        expectedEventId: slackItem.sourceMessageId,
        expectedLastInboundAt: slackItem.lastInboundAt,
      },
    });
    expect(d.statusCode).toBe(200);
    expect(store.getCardById('card-slack-mira')).toMatchObject({ status: 'done', resolutionNote: 'comms_closed' });

    const u = await app.inject({
      method: 'POST',
      url: `/api/comms/${slackItem.id}/action`,
      payload: {
        action: 'undismiss',
        expectedEventId: slackItem.sourceMessageId,
        expectedLastInboundAt: slackItem.lastInboundAt,
      },
    });
    expect(u.statusCode).toBe(200);
    expect(store.getCardById('card-slack-mira')).toMatchObject({ status: 'open' });
  });

  it('keeps multiple dismissed Slack rows in the same channel dismissed on re-sync while letting a new message wait', async () => {
    const { app, store } = await bootApp();
    const msg1 = whatsappChat({
      id: 'linked:slack:D-MIRA:1001',
      channel: 'Slack',
      conversationKey: 'D-MIRA',
      contact: 'Mira Holt',
      subject: 'Mira Holt',
      sourceMessageId: '1001',
      lastInboundAt: '2026-12-24T10:00:00.000Z',
      lastActivityAt: '2026-12-24T10:00:00.000Z',
      messages: [
        { id: '1001', sender: 'Mira Holt', isOperator: false, sentAt: '2026-12-24T10:00:00.000Z', text: 'First question?', keyText: 'First question?' },
      ],
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'DM' },
    });
    const msg2 = whatsappChat({
      id: 'linked:slack:D-MIRA:1002',
      channel: 'Slack',
      conversationKey: 'D-MIRA',
      contact: 'Mira Holt',
      subject: 'Mira Holt',
      sourceMessageId: '1002',
      lastInboundAt: '2026-12-24T10:05:00.000Z',
      lastActivityAt: '2026-12-24T10:05:00.000Z',
      messages: [
        { id: '1002', sender: 'Mira Holt', isOperator: false, sentAt: '2026-12-24T10:05:00.000Z', text: 'Second question?', keyText: 'Second question?' },
      ],
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'DM' },
    });
    store.upsertCommsItem(msg1);
    store.upsertCommsItem(msg2);

    for (const row of [msg1, msg2]) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/comms/${row.id}/action`,
        payload: {
          action: 'dismiss',
          expectedBodyHash: sha256(row.fullText),
          expectedEventId: row.sourceMessageId,
          expectedLastInboundAt: row.lastInboundAt,
        },
      });
      expect(res.statusCode).toBe(200);
    }

    // Next Slack sync re-upserts both rows unchanged — both must stay dismissed
    store.upsertCommsItem(msg1);
    store.upsertCommsItem(msg2);
    expect(store.getCommsById(msg1.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });
    expect(store.getCommsById(msg2.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });

    // A brand-new third message in the same channel still waits on the operator
    const msg3 = whatsappChat({
      id: 'linked:slack:D-MIRA:1003',
      channel: 'Slack',
      conversationKey: 'D-MIRA',
      contact: 'Mira Holt',
      subject: 'Mira Holt',
      sourceMessageId: '1003',
      lastInboundAt: '2026-12-24T10:15:00.000Z',
      lastActivityAt: '2026-12-24T10:15:00.000Z',
      messages: [
        { id: '1003', sender: 'Mira Holt', isOperator: false, sentAt: '2026-12-24T10:15:00.000Z', text: 'One more thing?', keyText: 'One more thing?' },
      ],
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'DM' },
    });
    store.upsertCommsItem(msg3);
    store.upsertCommsItem(msg1);
    store.upsertCommsItem(msg2);
    expect(store.getCommsById(msg3.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
    expect(store.getCommsById(msg1.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });
    expect(store.getCommsById(msg2.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });
  });

  it('keeps a dismissed chat dismissed when an older message drops out of the read window, while edits and new messages still reopen it', () => {
    const dir = tempDir();
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    const day1 = { id: 'wa-day1', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-17T09:00:00.000Z', text: 'Old note from day 1', keyText: 'Old note from day 1' };
    const day4 = { id: 'wa-day4', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-20T14:00:00.000Z', text: 'Can we talk Friday?', keyText: 'Can we talk Friday?' };
    const full = whatsappChat({
      messages: [day1, day4],
      sourceMessageId: day4.id,
      lastInboundAt: day4.sentAt,
      lastActivityAt: day4.sentAt,
      createdAt: day1.sentAt,
      updatedAt: day4.sentAt,
    });
    store.upsertCommsItem(full);
    expect(store.resolveCommsEvent(store.getCommsById(full.id)!, 'dismissed')).toBe(true);

    // Day 1 drops out of the 7-day window; newest inbound message is unchanged
    const trimmed = whatsappChat({
      messages: [day4],
      sourceMessageId: day4.id,
      lastInboundAt: day4.sentAt,
      lastActivityAt: day4.sentAt,
      createdAt: day4.sentAt,
      updatedAt: day4.sentAt,
    });
    store.upsertCommsItem(trimmed);
    expect(store.getCommsById(full.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });
    // Repeated sync with the trimmed window also stays dismissed
    store.upsertCommsItem(trimmed);
    expect(store.getCommsById(full.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });

    // Editing the remaining message still counts as changed and reopens it
    const editedDay4 = { ...day4, text: 'Can we talk Monday instead?', keyText: 'Can we talk Monday instead?' };
    store.upsertCommsItem(whatsappChat({
      messages: [editedDay4],
      sourceMessageId: day4.id,
      lastInboundAt: day4.sentAt,
      lastActivityAt: day4.sentAt,
      createdAt: day4.sentAt,
      updatedAt: day4.sentAt,
    }));
    expect(store.getCommsById(full.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
    store.close();
  });

  it('restores a snoozed linked_item card to snoozed on undo when snoozedUntil is still in the future', async () => {
    const { app, store } = await bootApp();
    const slackItem = whatsappChat({
      id: 'slack-snoozed',
      channel: 'Slack',
      conversationKey: 'D-SNOOZE',
      contact: 'Mira Holt',
      subject: 'Mira Holt',
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'DM' },
    });
    const futureSnooze = new Date(Date.now() + 3600_000).toISOString();
    store.upsertCommsItem(slackItem);
    store.upsertCard({
      id: 'card-slack-snoozed',
      fingerprint: slackItem.id,
      workspace: 'studio',
      kind: 'linked_item',
      priority: 'normal',
      basePriority: 'normal',
      status: 'snoozed',
      title: 'Mira Holt on Slack',
      summary: 'Can we move it to Friday?',
      body: 'Can we move it to Friday?',
      recommendedDefault: null,
      defaultDeadlinePkt: null,
      reversibleDefault: false,
      sender: 'Mira Holt',
      channel: 'Slack',
      sourceRef: null,
      threadTitle: null,
      buriedTurns: 0,
      appliedRuleIds: [],
      score: 50,
      askCreatedAt: slackItem.createdAt,
      dueAt: null,
      snoozedUntil: futureSnooze,
      resolvedAt: null,
      resolutionNote: null,
      threadId: null,
      threadLink: null,
      askMessageId: null,
      items: [],
      metadata: { commsId: slackItem.id },
    });

    const d = await app.inject({
      method: 'POST',
      url: `/api/comms/${slackItem.id}/action`,
      payload: {
        action: 'dismiss',
        expectedBodyHash: sha256(slackItem.fullText),
        expectedEventId: slackItem.sourceMessageId,
        expectedLastInboundAt: slackItem.lastInboundAt,
      },
    });
    expect(d.statusCode).toBe(200);
    expect(store.getCardById('card-slack-snoozed')).toMatchObject({ status: 'done', resolutionNote: 'comms_closed' });

    const u = await app.inject({
      method: 'POST',
      url: `/api/comms/${slackItem.id}/action`,
      payload: {
        action: 'undismiss',
        expectedEventId: slackItem.sourceMessageId,
        expectedLastInboundAt: slackItem.lastInboundAt,
      },
    });
    expect(u.statusCode).toBe(200);
    expect(store.getCardById('card-slack-snoozed')).toMatchObject({ status: 'snoozed', snoozedUntil: futureSnooze });
  });

  it('keeps unanswered questions you asked them visible in About after the chat is dismissed', () => {
    const dir = tempDir();
    const config = testConfig(dir);
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    const chat = whatsappChat({
      messages: [
        { id: 'wa-ask', sender: 'Operator', isOperator: true, sentAt: '2026-12-24T09:00:00.000Z', text: 'Did you sign the studio lease?', keyText: 'Did you sign the studio lease?' },
        { id: 'wa-reply', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-24T10:00:00.000Z', text: 'Also, can we shift Monday?', keyText: 'Also, can we shift Monday?' },
      ],
      sourceMessageId: 'wa-reply',
      lastInboundAt: '2026-12-24T10:00:00.000Z',
      lastActivityAt: '2026-12-24T10:00:00.000Z',
    });
    store.upsertCommsItem(chat);
    expect(store.resolveCommsEvent(store.getCommsById(chat.id)!, 'dismissed')).toBe(true);

    const about = aboutPerson(chat.id, {
      store,
      people: new CommsPeople(store, config),
      summaries: new CommsSummaries(store),
      linkedWork: new LinkedWork(store),
      config,
      hiddenGroups: () => new Set(),
    });
    expect(about?.waitingOnThem.some((p) => p.text.includes('studio lease'))).toBe(true);
    store.close();
  });

  it('reopens a dismissed conversation when an added message with an earlier timestamp appears in the thread, while ignoring an older copy', () => {
    const dir = tempDir();
    const store = new Store(path.join(dir, 'inbox.sqlite'));
    const m1 = { id: 'wa-m1', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-24T12:05:00.000Z', text: 'First question?', keyText: 'First question?' };
    const first = whatsappChat({
      messages: [m1],
      sourceMessageId: m1.id,
      lastInboundAt: m1.sentAt,
      lastActivityAt: m1.sentAt,
      createdAt: m1.sentAt,
      updatedAt: m1.sentAt,
    });
    store.upsertCommsItem(first);
    expect(store.resolveCommsEvent(store.getCommsById(first.id)!, 'dismissed')).toBe(true);

    // A true older snapshot (does not include m1, earlier lastInboundAt) is ignored
    const m0 = { id: 'wa-m0', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-24T12:00:00.000Z', text: 'Earlier note', keyText: 'Earlier note' };
    store.upsertCommsItem(whatsappChat({
      messages: [m0],
      sourceMessageId: m0.id,
      lastInboundAt: m0.sentAt,
      lastActivityAt: m0.sentAt,
      createdAt: m0.sentAt,
      updatedAt: m0.sentAt,
    }));
    expect(store.getCommsById(first.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed', sourceMessageId: 'wa-m1' });

    // A synced thread containing an added message ordered at an earlier timestamp before m1 changes the content fingerprint and reopens
    const m2 = { id: 'wa-m2', sender: 'Dana Reyes', isOperator: false, sentAt: '2026-12-24T12:03:00.000Z', text: 'Second question arrived late?', keyText: 'Second question arrived late?' };
    store.upsertCommsItem(whatsappChat({
      messages: [m2, m1],
      sourceMessageId: m1.id,
      lastInboundAt: m1.sentAt,
      lastActivityAt: m1.sentAt,
      createdAt: m2.sentAt,
      updatedAt: m1.sentAt,
    }));
    expect(store.getCommsById(first.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
    store.close();
  });

  it('refuses Undo with 409 when a linked message was already read or cleared at the source since Dismiss', async () => {
    const { app, store } = await bootApp();
    const slackItem = whatsappChat({
      id: 'linked:slack:D-MIRA:2001',
      channel: 'Slack',
      conversationKey: 'D-MIRA',
      contact: 'Mira Holt',
      subject: 'Mira Holt',
      linkedReply: { connectorId: 'slack', generation: 1, recipient: 'Mira Holt', subject: 'DM' },
    });
    store.upsertCommsItem(slackItem);
    store.upsertCard({
      id: 'card-slack-cleared',
      fingerprint: slackItem.id,
      workspace: 'studio',
      kind: 'linked_item',
      priority: 'normal',
      basePriority: 'normal',
      status: 'open',
      title: 'Mira Holt on Slack',
      summary: 'Can we move it to Friday?',
      body: 'Can we move it to Friday?',
      recommendedDefault: null,
      defaultDeadlinePkt: null,
      reversibleDefault: false,
      sender: 'Mira Holt',
      channel: 'Slack',
      sourceRef: null,
      threadTitle: null,
      buriedTurns: 0,
      appliedRuleIds: [],
      score: 50,
      askCreatedAt: slackItem.createdAt,
      dueAt: null,
      snoozedUntil: null,
      resolvedAt: null,
      resolutionNote: null,
      threadId: null,
      threadLink: null,
      askMessageId: null,
      items: [],
      metadata: { commsId: slackItem.id },
    });

    const d = await app.inject({
      method: 'POST',
      url: `/api/comms/${slackItem.id}/action`,
      payload: {
        action: 'dismiss',
        expectedBodyHash: sha256(slackItem.fullText),
        expectedEventId: slackItem.sourceMessageId,
        expectedLastInboundAt: slackItem.lastInboundAt,
      },
    });
    expect(d.statusCode).toBe(200);

    // Next Slack poll sees the item is gone at source (read/answered in Slack)
    store.resolveStaleLinkedItems(
      new Set(),
      new Set(['slack']),
      new Map([['slack', { account: 'workspace-1', scope: '' }]])
    );

    const u = await app.inject({
      method: 'POST',
      url: `/api/comms/${slackItem.id}/action`,
      payload: {
        action: 'undismiss',
        expectedEventId: slackItem.sourceMessageId,
        expectedLastInboundAt: slackItem.lastInboundAt,
      },
    });
    expect(u.statusCode).toBe(409);
    expect(store.getCommsById(slackItem.id)).toMatchObject({ state: 'waiting', waitReason: 'dismissed' });
    expect(store.getCardById('card-slack-cleared')).toMatchObject({ status: 'done', resolutionNote: 'comms_closed' });

    // When the same live message comes back on the next poll (noteListed clears linkedMissingSince
    // while keeping linkedGoneFor), Undo succeeds again.
    store.resolveStaleLinkedItems(
      new Set([slackItem.id]),
      new Set(['slack']),
      new Map([['slack', { account: 'workspace-1', scope: '' }]])
    );
    const cardAfterReturn = store.getCardById('card-slack-cleared');
    expect(cardAfterReturn?.metadata.linkedMissingSince).toBeUndefined();
    expect(cardAfterReturn?.metadata.linkedGoneFor).toEqual(['workspace-1']);

    const u2 = await app.inject({
      method: 'POST',
      url: `/api/comms/${slackItem.id}/action`,
      payload: {
        action: 'undismiss',
        expectedEventId: slackItem.sourceMessageId,
        expectedLastInboundAt: slackItem.lastInboundAt,
      },
    });
    expect(u2.statusCode).toBe(200);
    expect(store.getCommsById(slackItem.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
    expect(store.getCardById('card-slack-cleared')).toMatchObject({ status: 'open' });
  });

  it('keeps upgraded linked rows already settled by tidying (resolved_by_reconciler) settled across unchanged polls', () => {
    const store = new Store(path.join(tempDir(), 'reconciler-upgrade.sqlite'));
    try {
      const mailItem = whatsappChat({
        id: 'linked:outlook:msg-old-1',
        channel: 'Outlook',
        conversationKey: 'outlook:thread-legacy',
        sourceMessageId: 'mail-1',
        lastInboundAt: '2026-12-24T10:00:00.000Z',
        lastActivityAt: '2026-12-24T10:00:00.000Z',
        fullText: 'Can you confirm?',
        messages: [
          { id: 'mail-1', sender: 'Dana Reyes', text: 'Can you confirm?', sentAt: '2026-12-24T10:00:00.000Z', isOperator: false },
        ],
        linkedReply: {
          connectorId: 'outlook-zoho',
          generation: 1,
          recipient: 'dana@example.test',
          subject: 'Confirm',
        },
      });
      store.upsertCommsItem(mailItem);
      // Simulate a pre-upgrade row settled by tidying with kv_meta stored under the old conversationKey
      store.resolveCommsEvent(mailItem, 'resolved_by_reconciler');
      store.setMeta('comms_suppression:studio:outlook:outlook:thread-legacy', 'old-key');
      // Overwrite the new item.id key to match pre-upgrade state
      store.setMeta(`comms_suppression:studio:outlook:${mailItem.id}`, '');
      expect(store.getCommsById(mailItem.id)).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });

      // Next unchanged poll keeps it settled as resolved_by_reconciler
      store.upsertCommsItem(mailItem);
      expect(store.getCommsById(mailItem.id)).toMatchObject({ state: 'waiting', waitReason: 'resolved_by_reconciler' });

      // A genuinely newer waiting message still reopens it
      const newer: CommsItem = {
        ...mailItem,
        sourceMessageId: 'mail-2',
        lastInboundAt: '2026-12-24T12:00:00.000Z',
        lastActivityAt: '2026-12-24T12:00:00.000Z',
        fullText: 'Still need this today?',
        messages: [
          ...mailItem.messages!,
          { id: 'mail-2', sender: 'Dana Reyes', text: 'Still need this today?', sentAt: '2026-12-24T12:00:00.000Z', isOperator: false },
        ],
      };
      store.upsertCommsItem(newer);
      expect(store.getCommsById(mailItem.id)).toMatchObject({ state: 'needs_reply', waitReason: null });
    } finally {
      store.close();
    }
  });
});
