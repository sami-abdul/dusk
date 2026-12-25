import { afterEach, describe, expect, it, vi } from 'vitest';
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
    await next.close();
  });
});
