import { inboxCardSchema } from '@dusk/shared/schemas';
import { describe, expect, it } from 'vitest';
import { parseClosingBlock } from '../collectors/t3.js';
import { Store } from '../db.js';

const items = (text: string) => parseClosingBlock(text, '2026-12-23T15:30:00.000Z')?.items ?? [];
const notes = (text: string) => items(text).map((item) => item.defaultNote);

describe('the reason an agent gives for having no default', () => {
  it('stays with the question, and the default stays empty', () => {
    const [item] = items(
      'NEEDS YOU\nNeeds operator: Publish the page today?\nDefault: wait, because the old prices stay in search results for days.'
    );
    expect(item).toMatchObject({
      ask: 'Publish the page today?', defaultAction: '', hasDefault: false,
      defaultNote: 'wait, because the old prices stay in search results for days.',
    });
  });

  it('is kept without a reason too, and absent without a default or with one to take', () => {
    expect(notes('NEEDS YOU\nNeeds operator: Publish the page today?\nDefault: wait')).toEqual(['wait']);
    for (const line of ['', '\nDefault: none', '\nDefault: None.', '\nDefault: nothing', '\nDefault: n/a', '\nDefault: no default', '\nDefault: publish it at 22:05 PKT']) {
      expect(notes(`NEEDS YOU\nNeeds operator: Publish the page today?${line}`)).toEqual([undefined]);
    }
  });

  it('is kept beside "no default" too, and says when a part of it is missing', () => {
    expect(notes('NEEDS YOU\nNeeds operator: Send the report?\nDefault: no default, because a sent message cannot be taken back'))
      .toEqual(['no default, because a sent message cannot be taken back']);
    const [note] = notes(`NEEDS YOU\nNeeds operator: Send the report?\nDefault: wait, because ${'the list is long and '.repeat(30)}then I send it to Dana`);
    expect([note!.length, note!.endsWith('…')]).toEqual([500, true]);
  });

  it('is kept per question', () => {
    expect(notes([
      'NEEDS YOU',
      'Needs operator: Merge pull request 214?', 'Default: wait, because a merge goes live at once',
      'Needs operator: Which banner goes up?', 'Default: the winter one',
      'Needs operator: Send the report?', 'Default: none, because a sent message cannot be taken back',
    ].join('\n'))).toEqual([
      'wait, because a merge goes live at once', undefined, 'none, because a sent message cannot be taken back',
    ]);
  });

  it('goes to each numbered question the closing lines sum up, unless one has its own', () => {
    expect(notes('NEEDS YOU\nNeeds operator: (1) Merge pull request 214?; (2) Delete the old bucket?\nDefault: wait, because neither can be undone'))
      .toEqual(['wait, because neither can be undone', 'wait, because neither can be undone']);
    expect(notes('NEEDS YOU\nNeeds operator: (1) Merge pull request 214?; (2) Which banner goes up?\nDefault: (1) wait, because a merge goes live at once; (2) the winter one'))
      .toEqual(['wait, because a merge goes live at once', undefined]);
    expect(notes([
      '1. Merge pull request 214?', '   Default: wait, because a merge goes live at once',
      '2. Delete the old bucket?', '3. Which banner goes up?', '   Default: the winter one', '',
      'NEEDS YOU', 'Needs operator: decisions 1 to 3 above', 'Default: wait, because none can be undone',
    ].join('\n'))).toEqual(['wait, because a merge goes live at once', 'wait, because none can be undone', undefined]);
  });

  it('says nothing for a question that a line about other defaults does not cover', () => {
    expect(notes([
      '1. Merge pull request 214?', '2. Which banner goes up?', '   Default: the winter one', '',
      'NEEDS YOU', 'Needs operator: decisions 1 and 2 above', 'Default: use the defaults above',
    ].join('\n'))).toEqual([undefined, undefined]);
  });

  it('is saved with the card and sent to the page', () => {
    const store = new Store(':memory:');
    try {
      const { card } = store.upsertCard({
        fingerprint: 'fp', kind: 'decision', workspace: 'studio', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
        title: 'Merge pull request 214?', summary: 'Merge pull request 214?', body: '', recommendedDefault: null, defaultDeadlinePkt: null,
        askMessageId: 'ask', reversibleDefault: false,
        items: items('NEEDS YOU\nNeeds operator: Merge pull request 214?\nDefault: wait, because a merge goes live at once'),
        threadId: 'thread', threadTitle: 'Shop', threadLink: null, sourceRef: null, sender: 'Claude', channel: 'T3', buriedTurns: 0,
        askCreatedAt: '2026-12-23T15:30:00.000Z', snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
      });
      expect(store.getCardById(card.id)?.items[0].defaultNote).toBe('wait, because a merge goes live at once');
      expect(inboxCardSchema.parse(store.getCardById(card.id)).items[0].defaultNote).toBe('wait, because a merge goes live at once');
    } finally {
      store.close();
    }
  });
});
