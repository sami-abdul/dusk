import { afterEach, describe, expect, it, vi } from 'vitest';
import { findDeletedThreadIds, T3KeptReads, withT3KeptReads } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import type { InboxCard } from '../types.js';
import {
  anotherMachine, cleanUp, database, dusk, later, listed, NEEDS, ownHistory, said, type Said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const makeThreadCard = (overrides: Partial<InboxCard> = {}): Omit<InboxCard, 'id' | 'updatedAt'> => ({
  fingerprint: 't3:th-old:pick-font',
  kind: 'decision',
  workspace: 'studio',
  priority: 'high',
  basePriority: 'high',
  score: 70,
  status: 'open',
  title: 'Website refresh',
  summary: 'Pick the headline font',
  body: 'NEEDS YOU\nNeeds operator: Pick the headline font\nDefault: wait',
  recommendedDefault: 'wait',
  defaultDeadlinePkt: null,
  dueAt: null,
  askMessageId: 'ask-old-1',
  reversibleDefault: true,
  items: [{ ask: 'Pick the headline font', defaultAction: 'wait', deadlinePkt: null, reversible: true }],
  threadId: 'th-old',
  threadTitle: 'Website refresh',
  threadLink: 't3-thread://v2/local/th-old',
  sourceRef: 't3:th-old',
  sender: 'Studio agent',
  channel: 't3',
  buriedTurns: 0,
  askCreatedAt: daysAgo(35),
  snoozedUntil: null,
  resolvedAt: null,
  resolutionNote: null,
  appliedRuleIds: [],
  metadata: { closingState: 'NEEDS YOU' },
  ...overrides,
});

describe('Pruned Done and Hidden cards stay closed after 30 days', () => {
  it('keeps minimal identifying fields with no card text and stops a pruned Done card from returning via local history sync', async () => {
    const history = ownHistory();
    const oldAskTime = daysAgo(35);
    const oldAsk: Said = {
      ...said('ask-old-1', 'assistant', NEEDS('Pick the headline font'), 1),
      createdAt: oldAskTime,
      updatedAt: oldAskTime,
    };
    const recentProgressTime = daysAgo(2);
    const recentProgress: Said = {
      ...said('progress-recent-1', 'assistant', 'Still checking the typography scale.', 2),
      createdAt: recentProgressTime,
      updatedAt: recentProgressTime,
    };

    // Initial sync with the old ask present while the thread is active.
    history.hold(listed('th-old', 'Website refresh', { status: 'completed', updatedAt: recentProgressTime }), [oldAsk]);
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow(true);
    const open = d.store.listCards('open').filter((c) => c.threadId === 'th-old');
    expect(open).toHaveLength(1);
    const doneCard = open[0]!;

    // Operator marks the card Done more than 30 days ago.
    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(doneCard.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, doneCard.id);

    // Retention pruning deletes the full card row and saves only lightweight keys.
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    expect(d.store.getCardById(doneCard.id)).toBeNull();
    const remembered = d.store.db.prepare('SELECT * FROM pruned_cards').all();
    expect(remembered).toHaveLength(1);
    // Must not store any words from the card's title, summary, body, or items.
    const serialized = JSON.stringify(remembered);
    expect(serialized).not.toContain('Pick the headline font');
    expect(serialized).not.toContain('Website refresh');
    expect(serialized).not.toContain('NEEDS YOU');

    // The thread is touched within the last 14 days (non-settling progress), so history sync scans it again.
    history.hold(listed('th-old', 'Website refresh', { status: 'completed', updatedAt: recentProgressTime }), [oldAsk, recentProgress]);
    await d.sync.syncNow(true);

    // The old Done card does not come back in open or done, and does not reopen the workstream.
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-old')).toEqual([]);
    expect(d.store.listCards('done').filter((c) => c.threadId === 'th-old')).toEqual([]);
    expect(d.store.listWorkstreams().find((w) => w.threadId === 'th-old')?.status).not.toBe('needs_operator');

    // A genuinely new ask later on that same thread (even in the same words) still opens normally.
    const freshAskTime = daysAgo(1);
    const freshAsk: Said = {
      ...said('ask-new-1', 'assistant', NEEDS('Pick the headline font'), 3),
      createdAt: freshAskTime,
      updatedAt: freshAskTime,
    };
    history.hold(listed('th-old', 'Website refresh', { status: 'completed', updatedAt: freshAskTime }), [oldAsk, recentProgress, freshAsk]);
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-old').map((c) => c.askMessageId)).toEqual(['ask-new-1']);
  });

  it('keeps a pruned RUNNING in-passing wish closed when its thread is touched again', async () => {
    const history = ownHistory();
    const oldWishTime = daysAgo(35);
    const oldWish: Said = {
      ...said('wish-old-1', 'assistant', 'RUNNING\nNeeds operator: Review the footer copy\nDefault: wait', 1),
      createdAt: oldWishTime,
      updatedAt: oldWishTime,
    };
    const recentProgressTime = daysAgo(2);
    const recentProgress: Said = {
      ...said('progress-recent-2', 'assistant', 'Building the preview bundle.', 2),
      createdAt: recentProgressTime,
      updatedAt: recentProgressTime,
    };

    history.hold(listed('th-wish', 'Footer copy', { status: 'completed', updatedAt: recentProgressTime }), [oldWish]);
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow(true);
    const open = d.store.listCards('open').filter((c) => c.threadId === 'th-wish');
    expect(open).toHaveLength(1);

    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(open[0]!.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, open[0]!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    history.hold(listed('th-wish', 'Footer copy', { status: 'completed', updatedAt: recentProgressTime }), [oldWish, recentProgress]);
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-wish')).toEqual([]);
    expect(d.store.listCards('done').filter((c) => c.threadId === 'th-wish')).toEqual([]);
  });

  it('lets a genuinely new question or a later re-ask on the same thread open normally, while keeping hidden cards and fingerprint upgrades closed', () => {
    const store = new Store(database());
    const oldResolvedAt = daysAgo(31);

    // 1. Done card pruned >30d ago stays closed on upsertCard, even if its fingerprint changed on upgrade with the same body.
    const first = store.upsertCard(makeThreadCard()).card;
    store.updateCardStatus(first.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, first.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);

    const sameAgain = store.upsertCard(makeThreadCard());
    expect(sameAgain.isNew).toBe(false);
    expect(sameAgain.changed).toBe(false);
    expect(sameAgain.card.status).toBe('done');
    expect(store.listCards()).toEqual([]);

    const upgradedFp = store.upsertCard(makeThreadCard({ fingerprint: 't3:th-old:pick-font:v2' }));
    expect(upgradedFp.isNew).toBe(false);
    expect(upgradedFp.card.status).toBe('done');
    expect(store.listCards()).toEqual([]);

    // 2. A later re-ask with the SAME fingerprint after resolvedAt opens as a fresh episode and drops the old tombstone.
    const reasked = store.upsertCard(makeThreadCard({ askMessageId: 'ask-new-2', askCreatedAt: daysAgo(1) }));
    expect(reasked.isNew).toBe(true);
    expect(reasked.card.status).toBe('open');
    expect(store.listCards('open')).toHaveLength(1);
    expect(store.db.prepare('SELECT 1 FROM pruned_cards WHERE fingerprint = ?').get('t3:th-old:pick-font')).toBeUndefined();

    // 3. A Hidden card pruned >30d ago stays hidden even when the same fingerprint is seen again.
    const hidden = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-old:hidden-ask',
      askMessageId: 'ask-hidden-1',
      body: 'NEEDS YOU\nNeeds operator: Ignore this check\nDefault: wait',
    })).card;
    store.updateCardStatus(hidden.id, 'hidden', { resolutionNote: 'manual_hide' });
    store.db.prepare('UPDATE cards SET resolved_at = ?, updated_at = ? WHERE id = ?').run(oldResolvedAt, oldResolvedAt, hidden.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);

    const hiddenAgain = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-old:hidden-ask',
      askMessageId: 'ask-hidden-1',
      body: 'NEEDS YOU\nNeeds operator: Ignore this check\nDefault: wait',
    }));
    expect(hiddenAgain.isNew).toBe(false);
    expect(hiddenAgain.card.status).toBe('hidden');
    expect(store.listCards('open').some((c) => c.fingerprint === 't3:th-old:hidden-ask')).toBe(false);

    // 4. A card closed only by settled_in_t3 is not kept closed by pruned_cards if the thread returns unsettled.
    const settled = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-old:settled-ask',
      askMessageId: 'ask-settled-1',
      body: 'NEEDS YOU\nNeeds operator: Confirm the domain\nDefault: wait',
    })).card;
    store.updateCardStatus(settled.id, 'done', { resolutionNote: 'settled_in_t3', resolvedAt: oldResolvedAt });
    store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, settled.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);

    const unsettledAgain = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-old:settled-ask',
      askMessageId: 'ask-settled-1',
      body: 'NEEDS YOU\nNeeds operator: Confirm the domain\nDefault: wait',
    }));
    expect(unsettledAgain.isNew).toBe(true);
    expect(unsettledAgain.card.status).toBe('open');
  });

  it('keeps a pruned Done card on a paired machine from coming back after environment_asks is cleared and the machine reconnects', async () => {
    const t3 = await anotherMachine();
    const oldAskTime = daysAgo(35);
    const oldAsk: Said = {
      ...said('paired-ask-1', 'assistant', NEEDS('Confirm the rollout window'), 1),
      createdAt: oldAskTime,
      updatedAt: oldAskTime,
    };
    const recentTime = daysAgo(2);
    t3.hold(listed('paired-old', 'Rollout window', {
      status: 'completed',
      createdAt: oldAskTime,
      latestRunStartedAt: oldAskTime,
      latestRunCompletedAt: oldAskTime,
      latestUserMessageAt: null,
      latestUserAuthoredMessageAt: null,
      updatedAt: recentTime,
    }), [oldAsk]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(d.store.listCards('open').filter((c) => c.threadTitle === 'Rollout window')).toHaveLength(1), { timeout: 5000 });
    const card = d.store.listCards('open').find((c) => c.threadTitle === 'Rollout window')!;

    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(card.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, card.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    // Simulate environment_asks losing its old card_id mapping too (e.g. after re-pairing or ask pruning).
    d.store.db.prepare('DELETE FROM environment_asks').run();
    await d.close();

    // Machine reconnects with the same old ask still in the thread.
    const next = await dusk(t3, d.dbPath);
    await later();
    expect(next.store.listCards('open').filter((c) => c.threadTitle === 'Rollout window')).toEqual([]);
    expect(next.store.listCards('done').filter((c) => c.threadTitle === 'Rollout window')).toEqual([]);
    const askRow = next.store.db.prepare('SELECT card_id FROM environment_asks WHERE native_thread_id = ?').get('paired-old') as { card_id: string | null } | undefined;
    expect(askRow?.card_id ?? null).toBeNull();
    await next.close();
  });

  it('opens a later RUNNING report after an earlier hidden RUNNING report was pruned', async () => {
    const history = ownHistory();
    const oldTime = daysAgo(35);
    const oldReport: Said = {
      ...said('rep-old-1', 'assistant', 'RUNNING\nNeeds operator: Pick the headline font\nDefault: wait', 1),
      createdAt: oldTime,
      updatedAt: oldTime,
    };
    const recentTime = daysAgo(2);
    history.hold(listed('th-rep-hide', 'Release prep', { status: 'completed', updatedAt: recentTime }), [oldReport]);
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow(true);
    const open = d.store.listCards('open').filter((c) => c.threadId === 'th-rep-hide');
    expect(open).toHaveLength(1);

    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(open[0]!.id, 'hidden', { resolutionNote: 'manual_hide', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET resolved_at = ?, updated_at = ? WHERE id = ?').run(oldResolvedAt, oldResolvedAt, open[0]!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    // Same old hidden report stays suppressed on sync.
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-rep-hide')).toEqual([]);

    // A later RUNNING report on the same thread (sharing passingFingerprint) still opens cleanly.
    const newTime = daysAgo(1);
    const newReport: Said = {
      ...said('rep-new-2', 'assistant', 'RUNNING\nNeeds operator: Pick the shipping carrier\nDefault: wait', 2),
      createdAt: newTime,
      updatedAt: newTime,
    };
    history.hold(listed('th-rep-hide', 'Release prep', { status: 'completed', updatedAt: newTime }), [oldReport, newReport]);
    await d.sync.syncNow(true);
    const after = d.store.listCards('open').filter((c) => c.threadId === 'th-rep-hide');
    expect(after).toHaveLength(1);
    expect(after[0]!.askMessageId).toBe('rep-new-2');
    expect(after[0]!.summary).toContain('shipping carrier');
  });

  it('opens a newer pending outbound draft with the same approval line after an older hidden draft was pruned', async () => {
    const history = ownHistory();
    const oldTime = daysAgo(35);
    const draftMsg = (id: string, text: string, when: string, ord: number): Said => ({
      ...said(
        id,
        'assistant',
        `**Draft for Maya, Email**\n\n${text}\n\nNEEDS YOU\nNeeds operator: Send the estimate to Maya\nDefault: wait`,
        ord
      ),
      createdAt: when,
      updatedAt: when,
    });
    const oldDraft = draftMsg('draft-msg-1', 'Hi Maya, here is the June estimate.', oldTime, 1);
    const recentTime = daysAgo(2);
    history.hold(listed('th-draft-hide', 'Client note', { status: 'completed', updatedAt: recentTime }), [oldDraft]);
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow(true);
    const open = d.store.listCards('open').filter((c) => c.threadId === 'th-draft-hide');
    expect(open).toHaveLength(1);
    expect(open[0]!.kind).toBe('outbound_draft');

    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(open[0]!.id, 'hidden', { resolutionNote: 'manual_hide', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET resolved_at = ?, updated_at = ? WHERE id = ?').run(oldResolvedAt, oldResolvedAt, open[0]!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    // Same hidden draft stays suppressed.
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-draft-hide')).toEqual([]);

    // A newer message with the same approval line and a new pending draft opens cleanly.
    const newTime = daysAgo(1);
    const newDraft = draftMsg('draft-msg-2', 'Hi Maya, here is the updated July estimate.', newTime, 2);
    history.hold(listed('th-draft-hide', 'Client note', { status: 'completed', updatedAt: newTime }), [oldDraft, newDraft]);
    await d.sync.syncNow(true);
    const after = d.store.listCards('open').filter((c) => c.threadId === 'th-draft-hide');
    expect(after).toHaveLength(1);
    expect(after[0]!.askMessageId).toBe('draft-msg-2');
    expect(after[0]!.body).toContain('updated July estimate');
  });

  it('surfaces a second question parsed from the same message after an older 1-question Done card was pruned', async () => {
    const listAsk = 'Approve the new price list before it goes to print.';
    const logoAsk = 'Say which logo the summer page gets.';
    const fullText = `Here is where it stands.\n\nNEEDS YOU\nNeeds operator: ${listAsk}\nDefault: the old one\n\nNeeds operator: ${logoAsk}\nDefault: the first one`;
    const oldTime = daysAgo(35);
    const oldResolvedAt = daysAgo(31);

    // 1. Direct check of cardMarks (hadAll), filedAs, and upsertCard on the Store.
    const store = new Store(database());
    const singleItem = [{ itemNumber: 1, ask: listAsk, defaultAction: 'the old one', deadlinePkt: null, reversible: true }];
    const twoItems = [
      ...singleItem,
      { itemNumber: 2, ask: logoAsk, defaultAction: 'the first one', deadlinePkt: null, reversible: true },
    ];
    const oldCard = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-upgrade:price-list-only',
      threadId: 'th-upgrade',
      askMessageId: 'ask-two-1',
      askCreatedAt: oldTime,
      summary: listAsk,
      body: fullText,
      items: singleItem,
    })).card;
    store.updateCardStatus(oldCard.id, 'done', { resolutionNote: 'pr_merged', resolvedAt: oldResolvedAt });
    store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, oldCard.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);

    const marks = store.cardMarks(store.listClosedT3Asks('th-upgrade')).get('th-upgrade') ?? [];
    expect(marks).toHaveLength(1);
    expect(marks[0]!.hadAll?.(singleItem)).toBe(true);
    expect(marks[0]!.hadAll?.(twoItems)).toBe(false);

    const expanded = makeThreadCard({
      fingerprint: 't3:th-upgrade:price-list-and-logo',
      threadId: 'th-upgrade',
      askMessageId: 'ask-two-1',
      askCreatedAt: oldTime,
      summary: listAsk,
      body: fullText,
      items: twoItems,
    });
    expect(store.filedAs(expanded)).toBeNull();
    const upserted = store.upsertCard(expanded);
    expect(upserted.isNew).toBe(true);
    expect(upserted.card.status).toBe('open');
    expect(upserted.card.items.map((i) => i.ask)).toEqual([listAsk, logoAsk]);

    // 2. End-to-end local history sync: pre-upgrade 1-question Done card pruned -> upgraded reader finds both.
    const history = ownHistory();
    const recentTime = daysAgo(2);
    const twoQMsg: Said = { ...said('ask-two-2', 'assistant', fullText, 1), createdAt: oldTime, updatedAt: oldTime };
    history.hold(listed('th-upgrade-sync', 'Summer print', { status: 'completed', updatedAt: recentTime }), [twoQMsg]);
    const d = await dusk(null, database(), history.config);
    const seeded = d.store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-upgrade-sync:price-list-only',
      threadId: 'th-upgrade-sync',
      threadTitle: 'Summer print',
      sourceRef: 't3:th-upgrade-sync',
      askMessageId: 'ask-two-2',
      askCreatedAt: oldTime,
      summary: listAsk,
      body: fullText,
      items: singleItem,
    })).card;
    d.store.updateCardStatus(seeded.id, 'done', { resolutionNote: 'pr_merged', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, seeded.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    await d.sync.syncNow(true);
    const opened = d.store.listCards('open').filter((c) => c.threadId === 'th-upgrade-sync');
    expect(opened).toHaveLength(1);
    expect(opened[0]!.items.map((i) => i.ask)).toEqual([listAsk, logoAsk]);
  });

  it('opens an edited remote decision on the same message after pruning and avoids binding live asks to deleted cards', async () => {
    const t3 = await anotherMachine();
    const oldAskTime = daysAgo(35);
    const recentTime = daysAgo(2);
    const fontAsk: Said = {
      ...said('paired-edit-msg', 'assistant', NEEDS('Pick the headline font'), 1),
      createdAt: oldAskTime,
      updatedAt: oldAskTime,
    };
    const row = listed('paired-edit', 'Launch page', {
      status: 'completed',
      createdAt: oldAskTime,
      latestRunStartedAt: oldAskTime,
      latestRunCompletedAt: oldAskTime,
      latestUserMessageAt: null,
      latestUserAuthoredMessageAt: null,
      updatedAt: recentTime,
    });
    t3.hold(row, [fontAsk]);
    const d = await dusk(t3);
    await vi.waitFor(() => expect(d.store.listCards('open').filter((c) => c.threadTitle === 'Launch page')).toHaveLength(1), { timeout: 5000 });
    const card = d.store.listCards('open').find((c) => c.threadTitle === 'Launch page')!;

    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(card.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, card.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    d.store.db.prepare('DELETE FROM environment_asks').run();
    await d.close();

    // Agent edits the exact same message from font choice to shipping choice while ask mapping is gone.
    const shippingAsk: Said = {
      ...said('paired-edit-msg', 'assistant', NEEDS('Pick the shipping tier'), 1),
      createdAt: oldAskTime,
      updatedAt: daysAgo(1),
    };
    t3.hold({ ...row, updatedAt: daysAgo(1) }, [shippingAsk]);

    const next = await dusk(t3, d.dbPath);
    await vi.waitFor(() => expect(next.store.listCards('open').filter((c) => c.threadTitle === 'Launch page')).toHaveLength(1), { timeout: 5000 });
    const opened = next.store.listCards('open').find((c) => c.threadTitle === 'Launch page')!;
    expect(opened.summary).toContain('shipping tier');
    expect(next.store.getCardById(opened.id)?.status).toBe('open');
    await next.close();
  });

  it('reopens a pruned answered runtime question when multiSelect or question id changes with the same labels', async () => {
    const history = ownHistory();
    const recentTime = daysAgo(2);
    history.hold(listed('th-rt-q', 'Build targets', { status: 'waiting', updatedAt: recentTime }), []);
    const baseQuestion = {
      id: 'q-mode',
      header: 'Targets',
      question: 'Pick build targets',
      multiSelect: false,
      options: [{ label: 'Web' }, { label: 'Desktop' }],
    };
    history.asks('th-rt-q', 'req-1', [baseQuestion]);
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow(true);
    const first = d.store.listCards('open').find((c) => c.threadId === 'th-rt-q');
    expect(first).toBeTruthy();

    // Mark answered and prune after 30 days.
    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(first!.id, 'done', { resolutionNote: 'answered_in_dusk', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, first!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    // Unchanged request stays closed.
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-rt-q')).toEqual([]);

    // Flip multiSelect while keeping identical turn/request IDs and labels -> reopens.
    history.asks('th-rt-q', 'req-1', [{ ...baseQuestion, multiSelect: true }]);
    await d.sync.syncNow(true);
    const afterMulti = d.store.listCards('open').filter((c) => c.threadId === 'th-rt-q');
    expect(afterMulti).toHaveLength(1);

    // Answer and prune again, then change only question id -> reopens.
    d.store.updateCardStatus(afterMulti[0]!.id, 'done', { resolutionNote: 'answered_in_dusk', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, afterMulti[0]!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    history.asks('th-rt-q', 'req-1', [{ ...baseQuestion, multiSelect: true, id: 'q-targets' }]);
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-rt-q')).toHaveLength(1);
  });

  it('does not keep pruned superseded_duplicate or unread no_operator_action_needed closures when an ask returns', async () => {
    const oldResolvedAt = daysAgo(31);
    const store = new Store(database());
    const dupCard = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-nonanswer:dup',
      threadId: 'th-nonanswer',
      askMessageId: 'msg-dup-1',
      summary: 'Pick the headline font',
    })).card;
    const unreadNoAction = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-nonanswer:unread',
      threadId: 'th-nonanswer',
      askMessageId: 'msg-unread-1',
      summary: 'Confirm staging URL',
      body: 'NEEDS YOU\nNeeds operator: Confirm staging URL\nDefault: wait',
    })).card;
    const readNoAction = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-nonanswer:read',
      threadId: 'th-nonanswer',
      askMessageId: 'msg-read-1',
      summary: 'Confirm QA checklist',
      body: 'NEEDS YOU\nNeeds operator: Confirm QA checklist\nDefault: wait',
    })).card;

    store.updateCardStatus(dupCard.id, 'done', { resolutionNote: 'superseded_duplicate', resolvedAt: oldResolvedAt });
    store.updateCardStatus(unreadNoAction.id, 'done', { resolutionNote: 'no_operator_action_needed', resolvedAt: oldResolvedAt });
    store.updateCardStatus(readNoAction.id, 'done', { resolutionNote: 'no_operator_action_needed', resolvedAt: oldResolvedAt });
    store.updateCardMetadata(readNoAction.id, { ...readNoAction.metadata, closedByReading: { at: oldResolvedAt } });
    store.db.prepare('UPDATE cards SET updated_at = ?').run(oldResolvedAt);
    expect(store.pruneOldResolvedCards(30)).toBe(3);

    const keptFps = (store.db.prepare('SELECT fingerprint FROM pruned_cards').all() as { fingerprint: string }[]).map((r) => r.fingerprint);
    expect(keptFps).toEqual(['t3:th-nonanswer:read']);

    expect(store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-nonanswer:dup',
      threadId: 'th-nonanswer',
      askMessageId: 'msg-dup-1',
      summary: 'Pick the headline font',
    })).isNew).toBe(true);
    expect(store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-nonanswer:unread',
      threadId: 'th-nonanswer',
      askMessageId: 'msg-unread-1',
      summary: 'Confirm staging URL',
      body: 'NEEDS YOU\nNeeds operator: Confirm staging URL\nDefault: wait',
    })).isNew).toBe(true);
    expect(store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-nonanswer:read',
      threadId: 'th-nonanswer',
      askMessageId: 'msg-read-1',
      summary: 'Confirm QA checklist',
      body: 'NEEDS YOU\nNeeds operator: Confirm QA checklist\nDefault: wait',
    })).isNew).toBe(false);
  });

  it('uses updatedAt fallback when a pruned Done card had no resolvedAt so a repeated question still opens', async () => {
    const history = ownHistory();
    const oldAskTime = daysAgo(35);
    const recentTime = daysAgo(2);
    const oldAsk: Said = { ...said('nr-ask-1', 'assistant', NEEDS('Confirm the banner copy'), 1), createdAt: oldAskTime, updatedAt: oldAskTime };
    history.hold(listed('th-no-res', 'Banner copy', { status: 'completed', updatedAt: recentTime }), [oldAsk]);
    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow(true);
    const open = d.store.listCards('open').filter((c) => c.threadId === 'th-no-res');
    expect(open).toHaveLength(1);

    const oldUpdatedAt = daysAgo(31);
    d.store.db.prepare("UPDATE cards SET status = 'done', resolved_at = NULL, resolution_note = 'manual_done', updated_at = ? WHERE id = ?")
      .run(oldUpdatedAt, open[0]!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    // Same old ask stays closed.
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-no-res')).toEqual([]);

    // Repeated question in a newer message opens via local history sync.
    const freshTime = daysAgo(1);
    const repeatAsk: Said = { ...said('nr-ask-2', 'assistant', NEEDS('Confirm the banner copy'), 2), createdAt: freshTime, updatedAt: freshTime };
    history.hold(listed('th-no-res', 'Banner copy', { status: 'completed', updatedAt: freshTime }), [oldAsk, repeatAsk]);
    await d.sync.syncNow(true);
    const reopened = d.store.listCards('open').filter((c) => c.threadId === 'th-no-res');
    expect(reopened).toHaveLength(1);
    expect(reopened[0]!.askMessageId).toBe('nr-ask-2');

    // Direct upsertCard fallback also handles a pruned_cards row with NULL resolved_at.
    const store = new Store(database());
    const c = store.upsertCard(makeThreadCard({ fingerprint: 't3:th-nr-direct:copy', askMessageId: 'nr-d-1' })).card;
    store.db.prepare("UPDATE cards SET status = 'done', resolved_at = NULL, resolution_note = 'manual_done', updated_at = ? WHERE id = ?")
      .run(oldUpdatedAt, c.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);
    store.db.prepare('UPDATE pruned_cards SET resolved_at = NULL WHERE fingerprint = ?').run('t3:th-nr-direct:copy');
    const fresh = store.upsertCard(makeThreadCard({ fingerprint: 't3:th-nr-direct:copy', askMessageId: 'nr-d-2', askCreatedAt: freshTime }));
    expect(fresh.isNew).toBe(true);
    expect(fresh.card.status).toBe('open');
  });

  it('drops freeform reply text, default text, and user notes from pruned_cards while keeping fixed reason codes', () => {
    const store = new Store(database());
    const oldResolvedAt = daysAgo(31);
    const cases: [string, string, string | null][] = [
      ['t3:th-notes:reply', 'Replied: Please ship the Tuesday batch to Northwind', null],
      ['t3:th-notes:default', 'Default accepted: Use the quarterly template for the board deck', null],
      ['t3:th-notes:custom', 'Custom operator note about budget signoff', null],
      ['t3:th-notes:pr', 'pr_closed', 'pr_closed'],
      ['t3:th-notes:manual', 'manual_done', 'manual_done'],
    ];
    for (const [idx, [fp, note]] of cases.entries()) {
      const card = store.upsertCard(makeThreadCard({
        fingerprint: fp,
        threadId: 'th-notes',
        askMessageId: `msg-note-${idx}`,
        summary: `Note check ${idx}`,
        body: `NEEDS YOU\nNeeds operator: Note check ${idx}\nDefault: wait`,
      })).card;
      store.updateCardStatus(card.id, 'done', { resolutionNote: note, resolvedAt: oldResolvedAt });
    }
    store.db.prepare('UPDATE cards SET updated_at = ?').run(oldResolvedAt);
    expect(store.pruneOldResolvedCards(30)).toBe(cases.length);

    const rows = store.db.prepare('SELECT fingerprint, resolution_note FROM pruned_cards').all() as { fingerprint: string; resolution_note: string | null }[];
    const byFp = new Map(rows.map((r) => [r.fingerprint, r.resolution_note]));
    for (const [fp, , expected] of cases) {
      expect(byFp.get(fp)).toBe(expected);
    }
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain('Tuesday batch');
    expect(serialized).not.toContain('quarterly template');
    expect(serialized).not.toContain('budget signoff');
  });

  it('keeps a hidden pruned local native request hidden via linked machine until its questions change', async () => {
    const history = ownHistory('desk-hidden');
    const recentTime = daysAgo(2);
    const question = {
      id: 'q-deploy',
      header: 'Region',
      question: 'Pick the rollout region',
      multiSelect: false,
      options: [{ label: 'East' }, { label: 'West' }],
    };
    history.hold(listed('th-native-hide', 'Region choice', { status: 'waiting', updatedAt: recentTime }), []);
    history.asks('th-native-hide', 'req-native-1', [question]);

    const d = await dusk(null, database(), history.config);
    await d.sync.syncNow(true);
    const localCard = d.store.listCards('open').find((c) => c.threadId === 'th-native-hide');
    expect(localCard).toBeTruthy();

    const oldResolvedAt = daysAgo(31);
    d.store.updateCardStatus(localCard!.id, 'hidden', { resolutionNote: 'manual_hide', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET resolved_at = ?, updated_at = ? WHERE id = ?').run(oldResolvedAt, oldResolvedAt, localCard!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    await d.close();

    // Connect the machine over the link (scoped ID, no prior ask mapping, local history reader unavailable).
    const t3 = await anotherMachine('remote-desk-hidden', 'Desk');
    const row = listed('th-native-hide', 'Region choice', {
      status: 'waiting',
      updatedAt: recentTime,
      latestUserMessageAt: null,
      latestUserAuthoredMessageAt: null,
    });
    t3.asks(row, [question], { id: 'req-native-1' });
    const linked = await dusk(t3, d.dbPath);
    await linked.shows('Region choice');
    await later();
    expect(linked.store.listCards('open').filter((c) => c.threadTitle === 'Region choice')).toEqual([]);
    await linked.close();

    // If multiSelect changes on the same native request, the changed question reopens over the link.
    t3.asks({ ...row, updatedAt: daysAgo(1) }, [{ ...question, multiSelect: true }], { id: 'req-native-1' });
    const changed = await dusk(t3, d.dbPath);
    await vi.waitFor(() => expect(changed.store.listCards('open').filter((c) => c.threadTitle === 'Region choice')).toHaveLength(1), { timeout: 5000 });
    await changed.close();
  });

  it('loads pruned marks only for scanned threads and removes pruned records when source history is deleted or a machine is removed', async () => {
    const history = ownHistory();
    const oldAskTime = daysAgo(40);
    const oldResolvedAt = daysAgo(31);
    const recentTime = daysAgo(2);

    const activeMsg: Said = { ...said('act-msg-1', 'assistant', NEEDS('Confirm active release'), 1), createdAt: oldAskTime, updatedAt: oldAskTime };
    history.hold(listed('th-active', 'Active release', { status: 'completed', updatedAt: recentTime }), [activeMsg]);
    history.hold(listed('th-settled', 'Settled thread', { status: 'completed', updatedAt: oldAskTime, settledAt: oldResolvedAt }), []);
    history.hold(listed('th-archived', 'Archived thread', { status: 'completed', updatedAt: oldAskTime }), []);
    history.hold(listed('th-deleted-flag', 'Deleted flag thread', { status: 'completed', updatedAt: oldAskTime }), []);
    history.change("UPDATE orchestration_v2_projection_threads SET archived_at = '2026-11-20T00:00:00.000Z' WHERE thread_id = 'th-archived'");
    history.change("UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-11-20T00:00:00.000Z' WHERE thread_id = 'th-deleted-flag'");

    const d = await dusk(null, database(), history.config);
    // Seed pruned rows across active, settled, archived, soft-deleted, and completely absent threads.
    for (const [tid, msgId, body] of [
      ['th-active', 'act-msg-1', NEEDS('Confirm active release')],
      ['th-settled', 'settled-msg-1', NEEDS('Old settled check')],
      ['th-archived', 'arch-msg-1', NEEDS('Old archived check')],
      ['th-deleted-flag', 'del-msg-1', NEEDS('Old deleted check')],
      ['th-gone', 'gone-msg-1', NEEDS('Old vanished check')],
    ] as const) {
      const card = d.store.upsertCard(makeThreadCard({
        fingerprint: `t3:${tid}:${msgId}`,
        threadId: tid,
        askMessageId: msgId,
        askCreatedAt: oldAskTime,
        summary: `Check ${tid}`,
        body,
      })).card;
      d.store.updateCardStatus(card.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    }
    d.store.db.prepare('UPDATE cards SET updated_at = ?').run(oldResolvedAt);
    expect(d.store.pruneOldResolvedCards(30)).toBe(5);

    // Full-sync listClosedT3Asks() does not load pruned historical rows into memory.
    expect(d.store.listClosedT3Asks()).toEqual([]);

    const loadSpy = vi.spyOn(d.store, 'listPrunedClosedT3Asks');
    await d.sync.syncNow(true);
    // Only the scanned active thread was queried for pruned records (not settled/archived/deleted threads).
    expect(loadSpy).toHaveBeenCalled();
    expect(loadSpy.mock.calls.flatMap(([ids]) => [...ids])).toEqual(['th-active']);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-active')).toEqual([]);

    // Explicitly soft-deleted threads (deleted_at set) drop on the first pass; absent rows wait for a second full read.
    const afterFirstPass = (d.store.db.prepare('SELECT thread_id FROM pruned_cards ORDER BY thread_id').all() as { thread_id: string }[])
      .map((r) => r.thread_id);
    expect(afterFirstPass).toEqual(['th-active', 'th-archived', 'th-gone', 'th-settled']);

    // If an absent thread reappears on the next pass (e.g. after a transient table rebuild), its pruned record survives;
    // a thread still absent on a second consecutive full read is discarded.
    history.hold(listed('th-transient', 'Transient thread', { status: 'completed', updatedAt: oldAskTime, settledAt: oldResolvedAt }), []);
    const transientCard = d.store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-transient:trans-msg-1',
      threadId: 'th-transient',
      askMessageId: 'trans-msg-1',
      askCreatedAt: oldAskTime,
      summary: 'Check th-transient',
      body: NEEDS('Old transient check'),
    })).card;
    d.store.updateCardStatus(transientCard.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, transientCard.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    // Simulate a transient missing row on pass 2 while th-gone stays absent for a second pass.
    history.change("DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'th-transient'");
    await d.sync.syncNow(true);
    const afterSecondPass = (d.store.db.prepare('SELECT thread_id FROM pruned_cards ORDER BY thread_id').all() as { thread_id: string }[])
      .map((r) => r.thread_id);
    expect(afterSecondPass).toEqual(['th-active', 'th-archived', 'th-settled', 'th-transient']);

    // th-transient comes back before pass 3, so its pruned record stays kept.
    history.hold(listed('th-transient', 'Transient thread', { status: 'completed', updatedAt: oldAskTime, settledAt: oldResolvedAt }), []);
    await d.sync.syncNow(true);
    const afterThirdPass = (d.store.db.prepare('SELECT thread_id FROM pruned_cards ORDER BY thread_id').all() as { thread_id: string }[])
      .map((r) => r.thread_id);
    expect(afterThirdPass).toEqual(['th-active', 'th-archived', 'th-settled', 'th-transient']);
    await d.close();

    // Removing a paired machine discards its scoped pruned_cards rows too.
    const t3 = await anotherMachine('rem-machine', 'Studio box');
    const pairedMsg: Said = { ...said('rem-msg-1', 'assistant', NEEDS('Approve icon set'), 1), createdAt: oldAskTime, updatedAt: oldAskTime };
    t3.hold(listed('rem-th', 'Icon set', {
      status: 'completed',
      createdAt: oldAskTime,
      latestRunStartedAt: oldAskTime,
      latestRunCompletedAt: oldAskTime,
      latestUserMessageAt: null,
      latestUserAuthoredMessageAt: null,
      updatedAt: recentTime,
    }), [pairedMsg]);
    const linked = await dusk(t3);
    await vi.waitFor(() => expect(linked.store.listCards('open').filter((c) => c.threadTitle === 'Icon set')).toHaveLength(1), { timeout: 5000 });
    const pairedCard = linked.store.listCards('open').find((c) => c.threadTitle === 'Icon set')!;
    linked.store.updateCardStatus(pairedCard.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    linked.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, pairedCard.id);
    expect(linked.store.pruneOldResolvedCards(30)).toBe(1);
    expect(linked.store.db.prepare('SELECT COUNT(*) AS n FROM pruned_cards').get()).toEqual({ n: 1 });

    const del = await linked.call('DELETE', `/environments/${encodeURIComponent(t3.id)}`);
    expect(del.status).toBe(200);
    expect(linked.store.db.prepare('SELECT COUNT(*) AS n FROM pruned_cards').get()).toEqual({ n: 0 });
    await linked.close();
  });

  it('reopens a rule-hidden card after pruning once its rule is deleted, while keeping it hidden while the rule stands', async () => {
    const history = ownHistory();
    const oldAskTime = daysAgo(35);
    const recentTime = daysAgo(2);
    const askMsg: Said = {
      ...said('rule-msg-1', 'assistant', NEEDS('Approve the staging notice'), 1),
      createdAt: oldAskTime,
      updatedAt: oldAskTime,
    };
    history.hold(listed('th-rule-hide', 'Staging notice', { status: 'completed', updatedAt: recentTime }), [askMsg]);
    const d = await dusk(null, database(), history.config);

    // Add an active rule that hides cards mentioning "staging notice".
    const rule = d.store.addRule({
      ruleType: 'suppress',
      matchField: 'keyword',
      matchValue: 'staging notice',
      priorityOverride: null,
      reason: 'Hide staging notices',
      active: true,
    });

    await d.sync.syncNow(true);
    const hidden = d.store.listCards('hidden').filter((c) => c.threadId === 'th-rule-hide');
    expect(hidden).toHaveLength(1);
    expect(hidden[0]!.resolutionNote).toBe('suppressed_by_rule');

    // Prune after 30 days: suppressed_by_rule cards are NOT remembered in pruned_cards.
    const oldResolvedAt = daysAgo(31);
    d.store.db.prepare('UPDATE cards SET resolved_at = ?, updated_at = ? WHERE id = ?').run(oldResolvedAt, oldResolvedAt, hidden[0]!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    expect(d.store.db.prepare('SELECT * FROM pruned_cards WHERE thread_id = ?').all('th-rule-hide')).toEqual([]);

    // While the rule still stands, syncing hides the card again by itself.
    await d.sync.syncNow(true);
    expect(d.store.listCards('open').filter((c) => c.threadId === 'th-rule-hide')).toEqual([]);
    const hiddenAgain = d.store.listCards('hidden').filter((c) => c.threadId === 'th-rule-hide');
    expect(hiddenAgain).toHaveLength(1);
    expect(hiddenAgain[0]!.resolutionNote).toBe('suppressed_by_rule');

    // Prune again, delete the rule, and sync -> the card reopens cleanly.
    d.store.db.prepare('UPDATE cards SET resolved_at = ?, updated_at = ? WHERE id = ?').run(oldResolvedAt, oldResolvedAt, hiddenAgain[0]!.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    expect(d.store.deleteRule(rule.id)).toBe(true);

    await d.sync.syncNow(true);
    const opened = d.store.listCards('open').filter((c) => c.threadId === 'th-rule-hide');
    expect(opened).toHaveLength(1);
    expect(opened[0]!.askMessageId).toBe('rule-msg-1');
  });

  it('keeps an answered pruned card closed when an update cuts the same single question with slightly different wording on the same message text', () => {
    const store = new Store(database());
    const oldTime = daysAgo(35);
    const oldResolvedAt = daysAgo(31);
    const body = 'NEEDS YOU\nNeeds operator: Approve the spring catalog before Friday\nDefault: wait';
    const card = store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-clause:catalog-v1',
      threadId: 'th-clause',
      askMessageId: 'clause-msg-1',
      askCreatedAt: oldTime,
      summary: 'Approve the spring catalog',
      body,
      items: [{ itemNumber: 1, ask: 'Approve the spring catalog', defaultAction: 'wait', deadlinePkt: null, reversible: true }],
    })).card;
    // Answered with a typed reply (freeform note maps to null in pruned_cards).
    store.updateCardStatus(card.id, 'done', { resolutionNote: 'Replied: Approved for Friday print', resolvedAt: oldResolvedAt });
    store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, card.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);

    // Upgraded reader includes one extra clause from the same unaltered message text (still 1 question).
    const recutItems = [{ itemNumber: 1, ask: 'Approve the spring catalog before Friday', defaultAction: 'wait', deadlinePkt: null, reversible: true }];
    const recutCard = makeThreadCard({
      fingerprint: 't3:th-clause:catalog-v2',
      threadId: 'th-clause',
      askMessageId: 'clause-msg-1',
      askCreatedAt: oldTime,
      summary: 'Approve the spring catalog before Friday',
      body,
      items: recutItems,
    });
    const marks = store.cardMarks(store.listClosedT3Asks('th-clause')).get('th-clause') ?? [];
    expect(marks).toHaveLength(1);
    expect(marks[0]!.hadAll?.(recutItems)).toBe(true);
    expect(store.filedAs(recutCard)).toBe('t3:th-clause:catalog-v1');
    const upserted = store.upsertCard(recutCard);
    expect(upserted.isNew).toBe(false);
    expect(upserted.card.status).toBe('done');
    expect(store.listCards('open')).toEqual([]);
  });

  it('opens a newer approval request under a reused request ID after pruning while keeping the older occurrence and sign-ins closed', async () => {
    // 1. Store-level check: pruning keeps max(ask_created_at, metadata.environment.askAt) so a newer
    // non-sign-in approval opens, an older/equal one stays closed, and a sign-in stays closed.
    const store = new Store(database());
    const t1 = daysAgo(40);
    const t2 = daysAgo(35);
    const t3 = daysAgo(1);
    const oldResolvedAt = daysAgo(31);
    const approvalBase = {
      fingerprint: '@studio/th-appr/approval',
      kind: 'decision' as const,
      threadId: '@studio/th-appr',
      askMessageId: null,
      askCreatedAt: t1,
      summary: 'Review approval in T3',
      body: 'Review approval in T3',
      items: [],
      metadata: {
        closingState: 'NEEDS YOU',
        environment: {
          environmentId: 'studio',
          environmentName: 'Studio',
          environmentKind: 'desktop',
          threadId: 'th-appr',
          askId: 'approval',
          request: true,
          askAt: t2,
        },
      },
    };
    const first = store.upsertCard(makeThreadCard(approvalBase)).card;
    store.updateCardStatus(first.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, first.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);

    // Same t2 occurrence stays closed (not reopened by t1 < t2 because max(t1, t2) = t2 was stored).
    const sameAgain = store.upsertCard(makeThreadCard({
      ...approvalBase,
      askCreatedAt: t2,
      metadata: { ...approvalBase.metadata, environment: { ...approvalBase.metadata.environment, askAt: t2 } },
    }));
    expect(sameAgain.isNew).toBe(false);
    expect(sameAgain.pruned).toBe(true);
    expect(store.isPrunedAskPutAway(makeThreadCard({
      ...approvalBase,
      askCreatedAt: t2,
      metadata: { ...approvalBase.metadata, environment: { ...approvalBase.metadata.environment, askAt: t2 } },
    }))).toBe(true);

    // Newer t3 occurrence under the same reused request ID opens and is no longer put away.
    const newerInput = makeThreadCard({
      ...approvalBase,
      askCreatedAt: t3,
      metadata: { ...approvalBase.metadata, environment: { ...approvalBase.metadata.environment, askAt: t3 } },
    });
    expect(store.isPrunedAskPutAway(newerInput)).toBe(false);
    const reopened = store.upsertCard(newerInput);
    expect(reopened.isNew).toBe(true);
    expect(reopened.card.status).toBe('open');

    // Sign-in request stays closed under its ID even if a newer timestamp arrives.
    const signInBase = {
      fingerprint: '@studio/th-appr/signin-1',
      kind: 'auth_grant' as const,
      threadId: '@studio/th-appr',
      askMessageId: null,
      askCreatedAt: t1,
      summary: 'Sign in to Shop in T3',
      body: 'Sign in to Shop in T3',
      items: [],
      metadata: {
        closingState: 'NEEDS YOU',
        t3SignIn: { id: 'signin-1', kind: 'secret', label: 'Shop' },
        environment: {
          environmentId: 'studio',
          environmentName: 'Studio',
          environmentKind: 'desktop',
          threadId: 'th-appr',
          askId: 'signin-1',
          request: true,
          askAt: t1,
        },
      },
    };
    const signInCard = store.upsertCard(makeThreadCard(signInBase)).card;
    store.updateCardStatus(signInCard.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, signInCard.id);
    expect(store.pruneOldResolvedCards(30)).toBe(1);
    const signInAgain = store.upsertCard(makeThreadCard({
      ...signInBase,
      askCreatedAt: t3,
      metadata: { ...signInBase.metadata, environment: { ...signInBase.metadata.environment, askAt: t3 } },
    }));
    expect(signInAgain.isNew).toBe(false);
    expect(signInAgain.pruned).toBe(true);

    // 2. End-to-end paired machine: pruned Done approval under reused request ID opens when asked anew
    // at a newer time, and stands in front of closing lines behind it.
    const remote = await anotherMachine('studio-reused', 'Studio');
    const firstReq = { id: 'approval', kind: 'command_execution', status: 'pending', createdAt: t2 };
    const closingMsg: Said = { ...said('behind-msg-1', 'assistant', NEEDS('Confirm release note'), 1), createdAt: t2, updatedAt: t2 };
    const baseRow = listed('th-reused', 'Build deploy', {
      status: 'waiting',
      createdAt: t2,
      latestRunStartedAt: t2,
      latestRunCompletedAt: null,
      latestUserMessageAt: null,
      latestUserAuthoredMessageAt: null,
      updatedAt: t2,
      pendingRuntimeRequest: firstReq,
    });
    remote.hold(baseRow, [closingMsg], [firstReq]);
    const d = await dusk(remote);
    await vi.waitFor(() => expect(d.store.listCards('open').filter((c) => c.threadTitle === 'Build deploy')).toHaveLength(1), { timeout: 5000 });
    const firstCard = d.store.listCards('open').find((c) => c.threadTitle === 'Build deploy')!;
    d.store.updateCardStatus(firstCard.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, firstCard.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);
    await d.close();

    // Newer approval arrives with the same request ID 'approval' and a newer createdAt.
    const nextReq = { id: 'approval', kind: 'command_execution', status: 'pending', createdAt: t3 };
    remote.hold({ ...baseRow, updatedAt: t3, pendingRuntimeRequest: nextReq }, [closingMsg], [nextReq]);
    const next = await dusk(remote, d.dbPath);
    await vi.waitFor(() => {
      const open = next.store.listCards('open').filter((c) => c.threadTitle === 'Build deploy');
      expect(open.some((c) => c.body.includes('Review command execution in T3'))).toBe(true);
    }, { timeout: 5000 });
    const openCards = next.store.listCards('open').filter((c) => c.threadTitle === 'Build deploy');
    expect(openCards).toHaveLength(1);
    expect(openCards[0]!.body).toContain('Review command execution in T3');
    await next.close();
  });

  it('does not confirm deletion of a transiently absent thread from cached T3 reads on the next cached pass', async () => {
    const history = ownHistory();
    const oldAskTime = daysAgo(40);
    const oldResolvedAt = daysAgo(31);
    const recentTime = daysAgo(2);

    history.hold(listed('th-stay', 'Active stay', { status: 'completed', updatedAt: recentTime }), []);
    history.hold(listed('th-rebuild', 'Rebuilding thread', { status: 'completed', updatedAt: oldAskTime, settledAt: oldResolvedAt }), []);

    const d = await dusk(null, database(), history.config);
    const card = d.store.upsertCard(makeThreadCard({
      fingerprint: 't3:th-rebuild:reb-1',
      threadId: 'th-rebuild',
      askMessageId: 'reb-1',
      askCreatedAt: oldAskTime,
      summary: 'Old rebuild check',
      body: NEEDS('Old rebuild check'),
    })).card;
    d.store.updateCardStatus(card.id, 'done', { resolutionNote: 'manual_done', resolvedAt: oldResolvedAt });
    d.store.db.prepare('UPDATE cards SET updated_at = ? WHERE id = ?').run(oldResolvedAt, card.id);
    expect(d.store.pruneOldResolvedCards(30)).toBe(1);

    // Direct T3KeptReads check: a cached empty read in kept reads must never be reused by findDeletedThreadIds.
    const cfg = loadConfig(undefined, undefined, undefined, history.config);
    const kept = new T3KeptReads();
    kept.start('mark-same', null);
    history.change("DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'th-rebuild'");
    const pass1 = await withT3KeptReads(kept, () => findDeletedThreadIds(cfg, ['th-rebuild']));
    expect([...pass1.missing]).toEqual(['th-rebuild']);
    history.hold(listed('th-rebuild', 'Rebuilding thread', { status: 'completed', updatedAt: oldAskTime, settledAt: oldResolvedAt }), []);
    const pass2 = await withT3KeptReads(kept, () => findDeletedThreadIds(cfg, ['th-rebuild']));
    expect([...pass2.missing]).toEqual([]);

    // Pass 1 (uncached): th-rebuild is transiently missing from projection_threads.
    history.change("DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'th-rebuild'");
    await d.sync.syncNow(false, { cached: false });
    expect(d.store.db.prepare('SELECT thread_id FROM pruned_cards').all()).toEqual([{ thread_id: 'th-rebuild' }]);

    // Thread is restored before pass 2, which runs as a cached pass (same kept reads).
    // findDeletedThreadIds must read fresh rather than reusing pass 1's cached empty result.
    history.hold(listed('th-rebuild', 'Rebuilding thread', { status: 'completed', updatedAt: oldAskTime, settledAt: oldResolvedAt }), []);
    await d.sync.syncNow(false, { cached: true });
    expect(d.store.db.prepare('SELECT thread_id FROM pruned_cards').all()).toEqual([{ thread_id: 'th-rebuild' }]);
    await d.close();
  });
});
