import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import { ToggleSwitch } from '@/components/settings/ToggleSwitch';
import type { DashboardSnapshot, InboxCard, PreferenceRule } from '@/lib/types';
import { byAttr, byType, call, click, findAll, hasAttr, json, mount, stubWindow, type, unmountAll } from '../../onboarding/__tests__/harness';
import { RulesSection } from '../RulesSection';

const rule = (id: string, change: Partial<PreferenceRule> = {}): PreferenceRule => ({
  id, ruleType: 'suppress', matchField: 'thread_id', matchValue: `thread-${id}`, matchName: 'Nightly digest', workspace: null,
  priorityOverride: null, reason: '', active: true, createdAt: '2026-12-24T05:00:00.000Z', ...change,
});
const cards = (...statuses: InboxCard['status'][]) => statuses.map((status, i) => ({
  id: `card-${i}`, status, kind: 'decision', workspace: 'work', title: 'Digest', summary: '', items: [], metadata: {},
}) as unknown as InboxCard);
const page = (rules: PreferenceRule[], ...shown: InboxCard[]) => ({
  rules, cards: shown, workspaces: [{ id: 'work', label: 'Work' }], syncedAt: '2026-12-24T05:00:00.000Z', counts: {}, pushStatus: {},
  voiceStatus: {}, workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], recentAudit: [],
}) as unknown as DashboardSnapshot;

const asked: { method?: string; url: string; body?: unknown }[] = [];
let answer: () => Response | Promise<Response>;
const onSnapshot = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow();
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push({ method: init?.method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return answer();
  });
  toast.dismiss();
});
afterEach(async () => {
  await unmountAll();
  asked.length = 0;
  onSnapshot.mockReset();
  vi.unstubAllGlobals();
});

const open = (snapshot: DashboardSnapshot) => mount(() => RulesSection({ snapshot, onSnapshot }));
const notice = () => toast.toasts().map(({ title, description, action }) => [title, description, action?.label].filter(Boolean).join(' | '))[0];

it('says how rules come about while there is none', async () => {
  const html = (await open(page([]))).markup();
  expect(html).toContain('from the notice after you hide a card');
  expect(html).toContain('There are no rules yet.');
  expect(html).not.toContain('data-rule-row');
});

it('shows each rule as a sentence, with its switch and the words of the person who made it', async () => {
  const { markup, view } = await open(page([rule('a'), rule('b', { matchField: 'keyword', matchValue: 'staging', reason: 'CI does it', active: false })]));
  expect(markup()).toContain('Cards from the thread “Nightly digest” are hidden.');
  expect(markup()).toContain('Cards with the word “staging” are hidden.');
  expect(markup()).toContain('You wrote: “CI does it”');
  expect(markup()).not.toMatch(/thread-a|thread_id|suppress/);
  expect(findAll(view(), (el) => el.type === ToggleSwitch).map((el) => el.props.checked)).toEqual([true, false]);
});

it('says what turning a rule off or deleting it did, and brings a deleted one back as it was', async () => {
  const off = rule('a', { active: false });
  const { view } = await open(page([off], ...cards('hidden', 'hidden')));
  answer = () => json({ ok: true, snapshot: page([rule('a')], ...cards('open', 'open')) });
  await call(byType(view(), ToggleSwitch).onChange, false);
  expect(asked.at(-1)).toEqual({ method: 'PATCH', url: '/api/rules/a', body: { active: false } });
  expect(notice()).toBe('Rule turned off | 2 cards are back in Open.');

  answer = () => json({ ok: true, snapshot: page([], ...cards('hidden', 'open')) });
  await click(byAttr(view(), 'data-rule-delete', 'a'));
  expect(asked.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/rules/a' });
  expect(notice()).toBe('Rule deleted | 1 card is back in Open. | Undo');
  expect(onSnapshot).toHaveBeenCalledTimes(2);

  await call((toast.toasts()[0].action as unknown as { onAction: () => Promise<unknown> }).onAction);
  expect(asked.at(-1)).toEqual({ method: 'POST', url: '/api/rules', body: off });
  expect(notice()).toContain('Rule brought back');
});

it('says which cards go to Closed again with a rule that is brought back', async () => {
  let now = page([rule('a')], ...cards('hidden', 'hidden'));
  const { view } = await mount(() => RulesSection({ snapshot: now, onSnapshot: (next) => { now = next; } }));
  answer = () => json({ ok: true, snapshot: page([], ...cards('open', 'open')) });
  await click(byAttr(view(), 'data-rule-delete', 'a'));
  expect(notice()).toBe('Rule deleted | 2 cards are back in Open. | Undo');
  await vi.waitFor(() => expect(hasAttr(view(), 'data-rule-delete')).toBe(false));
  answer = () => json({ ok: true, snapshot: page([rule('a')], ...cards('hidden', 'hidden')) });
  await call((toast.toasts()[0].action as unknown as { onAction: () => Promise<unknown> }).onAction);
  expect(notice()).toBe('Rule brought back | 2 cards went to Closed.');
});

it('offers to bring a deleted rule back once more when that did not go through', async () => {
  const { view } = await open(page([rule('a')]));
  answer = () => json({ ok: true, snapshot: page([]) });
  await click(byAttr(view(), 'data-rule-delete', 'a'));
  const press = () => call((toast.toasts()[0].action as unknown as { onAction: () => Promise<unknown> }).onAction);
  answer = () => json({ error: 'The disk is full.' }, 500);
  await press();
  expect(notice()).toBe('The rule was not brought back | The disk is full. | Try again');
  answer = () => json({ ok: true, snapshot: page([rule('a')]) });
  await press();
  expect(asked.at(-1)).toEqual({ method: 'POST', url: '/api/rules', body: rule('a') });
  expect(notice()).toBe('Rule brought back');
});

it('takes the words of a new rule, and keeps them when it was not saved', async () => {
  const { view } = await open(page([], ...cards('open')));
  const submit = () => call(byAttr(view(), 'onSubmit').onSubmit, { preventDefault() {} });
  await submit();
  expect(asked).toEqual([]);
  await type(byAttr(view(), 'id', 'rule-words'), ' staging notice ');
  answer = () => json({ error: 'The disk is full.' }, 500);
  await submit();
  expect(asked).toEqual([{ method: 'POST', url: '/api/rules', body: { ruleType: 'suppress', matchField: 'keyword', matchValue: 'staging notice' } }]);
  expect([notice(), toast.toasts()[0].type, byAttr(view(), 'id', 'rule-words').value]).toEqual(['The rule was not added | The disk is full.', 'error', ' staging notice ']);
  answer = () => json({ ok: true, snapshot: page([], ...cards('hidden')) });
  await submit();
  expect([notice(), byAttr(view(), 'id', 'rule-words').value]).toEqual(['Rule added | 1 card went to Closed.', '']);
});
