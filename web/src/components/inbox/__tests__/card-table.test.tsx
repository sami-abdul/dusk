import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { questionsMark, readQuestions } from '@dusk/shared/t3-asks';
import { CardDetail } from '@/components/inbox/CardDetail';
import { ThreadRows } from '@/components/inbox/PhoneCardHead';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import { t3State } from '@/lib/__tests__/t3-state';
import { cardFace } from '@/lib/card-kinds';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const item = (ask: string, extra: object = {}) => ({ ask, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null, ...extra });

/** A card with an agent behind it. */
const card = (patch: Partial<InboxCard> = {}): InboxCard => ({
  id: 'card-1', fingerprint: 'fp-1', kind: 'decision', workspace: 'ws-alpha', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
  title: 'Tidy the shop', summary: 'Which shelf goes first?', body: 'Which shelf goes first?', recommendedDefault: null, defaultDeadlinePkt: null,
  dueAt: null, askMessageId: 'ask-1', reversibleDefault: false, items: [item('Which shelf goes first?')], threadId: 'th-1', threadTitle: 'Tidy the shop',
  threadLink: 't3-thread://v2/local/th-1', sourceRef: 't3:th-1', source: 't3', sender: 'Tidy the shop', channel: 'T3 Thread', buriedTurns: 0,
  askCreatedAt: '2026-12-20T02:00:00.000Z', updatedAt: '2026-12-20T02:00:00.000Z', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
  appliedRuleIds: [], metadata: {}, ...patch,
}) as unknown as InboxCard;

/** A card that no agent waits behind, as the parts of Dusk that make one do it. */
const without = (patch: Partial<InboxCard>): InboxCard =>
  card({ source: undefined, threadId: null, threadTitle: null, threadLink: null, askMessageId: null, ...patch });
const linked = (channel: string, threadLink: string | null, metadata = {}) =>
  without({ kind: 'linked_item', title: 'Waiting for your review: Colours of the shop', channel, sender: 'dana-reyes', threadLink, metadata });
/** What an agent does whom the person sent to a card of a tool. The card is one of its thread from then on. */
const sent = (to: InboxCard, ask?: InboxCard): InboxCard => ({
  ...to, threadId: '@studio/th-9', threadTitle: 'Look at it', threadLink: 't3-thread://v2/studio/th-9',
  request: { words: 'Look at it', askedAt: '2026-12-20T02:00:00.000Z', press: 'press-1', messageId: 'm-1', machine: 'Studio', project: 'Shop', state: ask ? 'asks' : 'working', ask },
});
const alert = (patch: Partial<InboxCard>) => without({ kind: 'connector_alert', source: 'health', channel: 'Health', sender: 'Studio', ...patch });

const REQUEST = { requestId: 'request-1', type: 'user_input_request' };
const QUESTIONS = readQuestions([{ id: 'shelf', question: 'Which shelf goes first?', options: [{ label: 'The upper one', description: '' }] }])!;
const ASKED = { requestId: 'request-1', mark: questionsMark('request-1', QUESTIONS), questions: QUESTIONS };
const APPROVAL = { ...REQUEST, type: 'approval_request' };
const KEY = { id: 'key-1', kind: 'secret', label: 'The key of the shop', words: { reason: 'To put the new page online.', url: null, code: null, isWhole: true,
  fields: [{ name: null, label: 'The key of the shop', isHidden: true, isOptional: false, placeholder: null }] }, form: { mark: 'a'.repeat(64), isReadable: false } };
const PULL = 'https://github.com/northwind/shop/pull/7';

/**
 * Every kind of card: the word for it, and all of these that it has to offer: a list of its `questions`, the `form` that T3 asks
 * with, the `approval` or the `sign-in` that T3 waits for, a reply `box`, a `tip` to connect a tool that it names, and the button
 * to where it is answered instead.
 */
const TABLE: [string, InboxCard, kind: string, offers: string[]][] = [
  ['an agent that asks', card(), 'Question', ['questions', 'box', 'tip']],
  ['a message to somebody', card({ kind: 'outbound_draft', items: [], metadata: { draftBody: 'Hi Dana.', draftContact: 'Dana Reyes', draftChannel: 'email' } }), 'Draft to send', ['box', 'tip']],
  ['a sign-in that an agent waits for', card({ kind: 'auth_grant', items: [item('Sign in to the registry')] }), 'Sign-in or access', ['questions', 'box', 'tip']],
  ['a question in a form of T3', card({ metadata: { t3RuntimeRequest: REQUEST, t3Question: ASKED } }), 'Question', ['form', 'tip']],
  ['a question that only T3 can show', card({ metadata: { t3RuntimeRequest: REQUEST } }), 'Question', ['tip', 'Open in T3']],
  ['a command that needs a yes', card({ kind: 'auth_grant', metadata: { t3RuntimeRequest: APPROVAL, t3Approval: { requestId: 'request-1', kind: 'command', version: 'version-1' } } }), 'Approval', ['approval', 'tip']],
  ['an approval that only T3 can show', card({ kind: 'auth_grant', metadata: { t3RuntimeRequest: APPROVAL } }), 'Approval', ['tip', 'Open in T3']],
  ['a key that T3 asks for', card({ kind: 'auth_grant', metadata: { t3RuntimeRequest: { requestId: 'key-1', type: 'secret_request' }, t3SignIn: KEY } }), 'Sign-in or access', ['sign-in', 'tip']],
  ['a pull request to merge', card({ kind: 'pr_review', summary: 'Merge pull request 7?', items: [item('Merge pull request 7?')] }), 'Pull request', ['questions', 'box']],
  ['a deploy that names no pull request', card({ kind: 'pr_review', summary: 'Deploy the shop?', items: [item('Deploy the shop?')] }), 'Question', ['questions', 'box']],
  ['a run that failed', card({ kind: 'failed_run', items: [] }), 'Failed run', ['box', 'tip']],
  ['work that is due', without({ kind: 'tracker_triage', metadata: { trackerItemIds: [] } }), 'Due items', ['box']],
  ['work that an agent is on', sent(without({ kind: 'tracker_triage', metadata: { trackerItemIds: [] } })), 'Due items', ['box']],
  ['a pull request on GitHub', linked('GitHub', PULL), 'GitHub', ['box', 'Open on GitHub']],
  ['a pull request on GitHub whose agent asks', sent(linked('GitHub', PULL), card({ id: 'card-2' })), 'GitHub', ['questions', 'box', 'tip']],
  ['a merge request on GitLab', linked('GitLab', 'https://gitlab.com/northwind/shop/-/merge_requests/7'), 'GitLab', ['box', 'Open on GitLab']],
  ['an issue in Linear', linked('Linear', 'https://linear.app/northwind/issue/WEB-7'), 'Linear', ['box', 'Open in Linear']],
  ['an issue without an address', linked('Linear', null), 'Linear', ['box']],
  ['a message that Comms has', linked('Slack', 'https://northwind.slack.com/archives/C1/p1', { commsId: 'comm-1' }), 'Slack', ['Reply in Comms']],
  ['a tool that broke', alert({ title: 'Linear refuses its key', metadata: { checkId: 'connector:linear' } }), 'Alert', []],
  ['a plan to pick for tidying', alert({ title: 'Pick a plan', metadata: { checkId: 'pick-tidying-plan' } }), 'Alert', []],
  ['a machine that can be connected', alert({ title: 'Studio can be connected', metadata: { checkId: 'connect-machine' } }), 'Alert', []],
  ['a machine that has to be connected again', without({ kind: 'auth_grant', source: 't3', items: [], sender: 'Studio', channel: 'T3 Thread',
    metadata: { environment: { environmentId: 'studio', signIn: true } } }), 'Alert', []],
];

const nudges = {
  match: () => ({ connectorId: 'github', mentionLabel: 'GitHub', ctaLabel: 'Connect GitHub (read-only)', accessSummary: 'read-only' as const, chipLabel: '' }),
  dismiss: vi.fn(async () => undefined),
  busyId: null,
};

/** The page of a card: on a computer, on a phone, or in the panel of a workstream. */
function page(c: InboxCard, phone: boolean, side = false): string {
  const entries = new Map<string, string>();
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {}, location: { hostname: '127.0.0.1' }, innerHeight: 844, addEventListener() {}, removeEventListener() {},
    matchMedia: (query: string) => ({ matches: phone && query === PHONE_QUERY, addEventListener() {}, removeEventListener() {} }),
    sessionStorage: { getItem: (k: string) => entries.get(k) ?? null, setItem: (k: string, v: string) => void entries.set(k, v), removeItem: (k: string) => void entries.delete(k), key: () => null, length: 0 },
  });
  const snapshot = {
    syncedAt: '2026-12-20T03:00:00.000Z', workspaces: [{ id: 'ws-alpha', label: 'Alpha' }], cards: [c], trackers: [], workstreams: [], comms: [], health: [],
    subscriptions: [], projects: [], rules: [], recentAudit: [], counts: {}, pushStatus: {}, voiceStatus: { available: false, model: 'none' },
  } as unknown as DashboardSnapshot;
  return renderToStaticMarkup(
    <T3State.Provider value={t3State()}><FluidProvider>
      <CardDetail side={side} card={c} snapshot={snapshot} nowMs={Date.parse('2026-12-20T03:00:00.000Z')} workspaceLabel="Alpha" threadCount={1} threadFilterActive={false}
        onToggleThreadFilter={vi.fn()} keysEnabled={false} onSnapshot={vi.fn()} onOpenHealth={vi.fn()} onOpenComms={vi.fn()} onOpenConnectors={vi.fn()} connectorNudges={nudges} />
    </FluidProvider></T3State.Provider>
  );
}

const text = (html: string) => html.replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]+>/g, '');

afterEach(() => vi.unstubAllGlobals());

describe('what a card is and what it has to offer', () => {
  it.each(TABLE)('%s', (_, c, kind, offers) => {
    expect(cardFace(c).kind).toBe(kind);
    for (const phone of [false, true]) {
      const html = page(c, phone);
      const there = [...html.matchAll(/<(a|button)[^>]*>(?:(?!<\/\1>).)*<\/\1>/gs)].map(([button]) => text(button)).filter((words) => /^(Open (on|in) |Reply in )/.test(words));
      expect([
        ...(html.includes('data-decision-panel') ? ['questions'] : []),
        ...(html.includes('data-question-form') ? ['form'] : []),
        ...(html.includes('data-approval=') ? ['approval'] : []),
        ...(html.includes('data-sign-in-form') ? ['sign-in'] : []),
        ...(html.includes('data-prompt-composer') ? ['box'] : []),
        ...(html.includes('data-connector-nudge=') ? ['tip'] : []),
        ...there,
      ]).toEqual(offers);
      // Nothing on the page asks for what nobody reads.
      if (!cardFace(c).agent) expect(html).not.toMatch(/data-choice-button|data-send-decisions/);
      if (!cardFace(c).box) expect(html).not.toContain('<textarea');
    }
  });

  it('names its service on the link of its head too, and opens it beside Dusk', () => {
    const github = linked('GitHub', PULL);
    const link = page(github, false).match(/<a [^>]*aria-label="Open on GitHub"[^>]*>/)?.[0];
    for (const part of [`href="${PULL}"`, 'target="_blank"', 'rel="noopener noreferrer"']) expect(link).toContain(part);
    expect(page(github, false)).not.toContain('Open in T3');
    const row = renderToStaticMarkup(<ThreadRows link={{ href: PULL }} inBrowser={null} name="Open on GitHub" onPick={vi.fn()} />);
    expect(text(row)).toBe('Open on GitHub');
  });

  it('says what a reply does to a run that failed', () => {
    expect(page(card({ kind: 'failed_run', items: [] }), false)).toContain('placeholder="A reply starts the agent again"');
  });

  it('tells the card Done apart from a row Done by tooltip, on a computer, on a phone and in the panel of a workstream', () => {
    const tasks = card({
      kind: 'auth_grant',
      items: [
        item('File the winter grant tonight: https://grants.example/apply'),
        item('Which account should the receipt go to?'),
      ],
    });
    for (const html of [page(tasks, false), page(tasks, true), page(tasks, false, true)]) {
      expect(html).toContain('title="Closes the card here. Tells the agent nothing."');
      expect(html).toContain('title="Tells the agent this is done."');
      const doneRow = html.match(/<button[^>]*data-choice-button="done"[^>]*>.*?<\/button>/s)?.[0];
      expect(doneRow && text(doneRow)).toBe('Done');
      expect(html).not.toContain('I did it');
      // One row asks for a task and the other one only for an answer.
      expect(html.match(/data-choice-button="done"/g)).toHaveLength(1);
    }
    expect(page(linked('GitHub', PULL), false)).toContain('title="Closes the card here."');
    expect(page(tasks, false, true)).toContain('data-card-title-block');
  });
});
