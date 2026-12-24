import { expect, it } from 'vitest';
import { movedByRules, ruleReason, ruleSentence } from '@/lib/rules';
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

it('has a sentence for every kind of rule, with the workspace where there are several', () => {
  const both = page(['Work', 'Home']);
  const said = (change: Partial<PreferenceRule>, on = both) => ruleSentence(rule(change), on);
  const github = { matchField: 'sender', matchValue: 'GitHub', matchName: 'GitHub', workspace: 'work' } as const;
  expect(said(github)).toBe('Cards from GitHub in Work are hidden.');
  expect(said(github, page(['Work']))).toBe('Cards from GitHub are hidden.');
  // A rule of an earlier version goes by a part of the name.
  expect(said({ ...github, matchName: null })).toBe('Cards from senders like “GitHub” in Work are hidden.');
  expect(said({ matchField: 'keyword', matchValue: 'staging notice' })).toBe('Cards with the words “staging notice” are hidden.');
  expect(said({ matchField: 'keyword', matchValue: 'digest', ruleType: 'demote', priorityOverride: 'low' })).toBe('Cards with the word “digest” get low priority.');
  expect(said({ matchField: 'source', matchValue: 'slack', ruleType: 'boost' })).toBe('Cards from the source “slack” move up the list.');
  expect(said({ matchField: 'kind', matchValue: 'failed_run', ruleType: 'demote' })).toBe('Cards of the kind “Failed run” move down the list.');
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
