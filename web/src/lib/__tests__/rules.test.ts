import { describe, expect, it } from 'vitest';
import { fromWhom, hideTarget, isOneOf, movedByRules, ruleReason, ruleSentence, ruleThatHides } from '@/lib/rules';
import type { DashboardSnapshot, InboxCard, PreferenceRule } from '@/lib/types';

const rule = (change: Partial<PreferenceRule>): PreferenceRule => ({
  id: 'rule-1', ruleType: 'suppress', matchField: 'thread_id', matchValue: 'e4d285a2-0000', priorityOverride: null, reason: '',
  active: true, createdAt: '2026-12-24T05:00:00.000Z', ...change,
});
const page = (labels: string[], ...cards: Partial<InboxCard>[]) => ({
  workspaces: labels.map((label) => ({ id: label.toLowerCase(), label })), cards,
}) as unknown as DashboardSnapshot;

it('says what a rule does by the name of its thread, and never by an ID', () => {
  const [named, nameless] = [rule({ matchName: 'Nightly digest', workspace: 'work' }), rule({ ruleType: 'boost', priorityOverride: 'high' })];
  expect(ruleSentence(named, page(['Work', 'Home']))).toBe('Cards from the thread “Nightly digest” are hidden.');
  // The thread was given another name in T3 since.
  expect(ruleSentence(named, page(['Work'], { threadId: 'e4d285a2-0000', threadTitle: 'Digest of the night' })))
    .toBe('Cards from the thread “Digest of the night” are hidden.');
  expect(ruleSentence(nameless, page(['Work']))).toBe('Cards from a thread that is gone get high priority.');
});

it('has a sentence for every kind of rule, with its group where the settings file has several workspaces', () => {
  const both = page(['Work', 'Home']);
  const said = (change: Partial<PreferenceRule>, on = both) => ruleSentence(rule(change), on);
  const github = { matchField: 'sender', matchValue: 'GitHub', matchName: 'GitHub', workspace: 'work' } as const;
  expect(said(github)).toBe('Cards from GitHub in Work are hidden.');
  expect(said(github, page(['Work']))).toBe('Cards from GitHub are hidden.');
  // The card stood in a group that the list of workstreams found, whatever its workspace is called.
  const found = { ...both, contextVisibility: { contexts: ['Work', 'Home', 'Northwind'].map((label) => ({ contextId: label.toLowerCase(), label, workspaceIds: [] })) } } as unknown as DashboardSnapshot;
  expect(said({ ...github, groupId: 'northwind' }, found)).toBe('Cards from GitHub in Northwind are hidden.');
  // One that is not kept to a workspace holds in every group.
  expect(said({ ...github, workspace: null, groupId: 'northwind' }, found)).toBe('Cards from GitHub are hidden.');
  // A rule of an earlier version goes by a part of the name.
  expect(said({ ...github, matchName: null })).toBe('Cards from senders like “GitHub” in Work are hidden.');
  expect(said({ matchField: 'keyword', matchValue: 'staging notice' })).toBe('Cards with the words “staging notice” are hidden.');
  expect(said({ matchField: 'keyword', matchValue: 'digest', ruleType: 'demote', priorityOverride: 'low' })).toBe('Cards with the word “digest” get low priority.');
  expect(said({ matchField: 'source', matchValue: 'slack', ruleType: 'boost' })).toBe('Cards from the source “slack” move up the list.');
  expect(said({ matchField: 'kind', matchValue: 'failed_run', ruleType: 'demote' })).toBe('Cards of the kind “Failed run” move down the list.');
});

describe('a rule about due tasks', () => {
  const contexts = ['Acme', 'Northwind'].map((label) => ({ contextId: label.toLowerCase(), label, workspaceIds: [], hidden: false }));
  // The work of "gone" is in Northwind now. A rule for it is not.
  const groups = { ...page(['Work']), contextVisibility: { contexts, movedGroups: { gone: 'northwind' } } } as unknown as DashboardSnapshot;
  const card = (groupId: string | null, change: Partial<InboxCard> = {}) =>
    ({ id: `${groupId}`, kind: 'tracker_triage', threadId: null, sender: 'Plane', workspace: 'work', groupId, ...change }) as InboxCard;

  it('is for the tracker and the group of its card, and says so', () => {
    const [northwind, none] = [hideTarget(card('northwind'))!, hideTarget(card(null))!];
    expect(northwind).toEqual({ matchField: 'due_tasks', matchValue: 'Plane', matchName: 'Plane', workspace: null, groupId: 'northwind' });
    expect([northwind, none].map((target) => fromWhom(target, groups))).toEqual(['from Plane in Northwind', 'from Plane in no group']);
    const cards = [card('northwind'), card('acme'), card(null), card('northwind', { sender: 'Linear' }), card('northwind', { kind: 'linked_item' })];
    expect([northwind, none].map((target) => cards.map((one) => isOneOf(one, target)))).toEqual([[true, false, false, false, false], [false, false, true, false, false]]);
    const saved = rule({ ...northwind });
    expect([northwind, none].map((target) => ruleThatHides([saved], target))).toEqual([saved, undefined]);
  });

  it('has a sentence with the group, also when that is gone, and with none where the page has no groups', () => {
    const said = (groupId: string | null, on = groups) => ruleSentence(rule({ matchField: 'due_tasks', matchValue: 'Plane', groupId }), on);
    expect(['northwind', null, 'gone'].map((groupId) => said(groupId)))
      .toEqual(['Cards from Plane in Northwind are hidden.', 'Cards from Plane in no group are hidden.', 'Cards from Plane in a group that is gone are hidden.']);
    expect(said(null, { ...groups, contextVisibility: { contexts: [] } } as unknown as DashboardSnapshot)).toBe('Cards from Plane are hidden.');
  });
});

it('goes by who a card of due tasks is from, also while an agent works on it in a thread', () => {
  const request = { words: 'Close the first' } as InboxCard['request'];
  const [atWork, inThread] = [{ request }, {}].map((more) => ({ kind: 'tracker_triage', threadId: 'thread-1', threadTitle: 'Close them', sender: 'Linear', workspace: 'work', ...more }) as InboxCard);
  expect([atWork, inThread].map((card) => hideTarget(card)?.matchValue)).toEqual(['Linear', 'thread-1']);
  // A rule for the thread of that agent hides other cards and not this one.
  expect([atWork, inThread].map((card) => isOneOf(card, hideTarget(inThread)!))).toEqual([false, true]);
});

it('repeats what a person wrote about a rule, and nothing that Dusk wrote itself', () => {
  const reasons = ['Handled by CI', '  ', 'Prioritized Nightly digest as low', 'Skip items matching "digest"'];
  expect(reasons.map((reason) => ruleReason(rule({ reason })))).toEqual(['Handled by CI', null, null, null]);
});

it('counts the cards that a change of the rules moved', () => {
  const cards = (...statuses: InboxCard['status'][]) => statuses.map((status, i) => ({ id: `card-${i}`, status }) as InboxCard);
  expect(movedByRules(cards('open', 'open', 'done'), cards('hidden', 'open', 'done'))).toBe('1 card went to Closed.');
  // The page has only the newest closed cards, so one that went there can be missing.
  expect(movedByRules(cards('open', 'open'), [])).toBe('2 cards went to Closed.');
  expect(movedByRules(cards('hidden', 'hidden'), cards('open', 'open'))).toBe('2 cards are back in Open.');
  expect(movedByRules(cards('open'), cards('open'))).toBeUndefined();
  // Done and snoozed by hand while the notice stood there.
  expect(movedByRules(cards('open', 'open', 'open'), cards('done', 'snoozed', 'hidden'))).toBe('1 card went to Closed.');
});
