import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { groupCommsPeople, questionsMark, readQuestions } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { describe, expect, it } from 'vitest';
import { ActivityDrawer } from '@/components/ActivityDrawer';
import { CommandPalette } from '@/components/CommandPalette';
import { AboutPanel } from '@/components/comms/AboutPanel';
import { PersonRow } from '@/components/comms/PersonRow';
import { LaterActivityNotice } from '@/components/composer/LaterActivityNotice';
import { DecisionRow } from '@/components/decision/DecisionRow';
import { buildRowModels } from '@/components/decision/logic';
import { HealthPage } from '@/components/HealthView';
import { AlertCard } from '@/components/inbox/AlertCard';
import { ApprovalRequestBanner } from '@/components/inbox/ApprovalRequestBanner';
import { CardDetail } from '@/components/inbox/CardDetail';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import { PhoneCardHead } from '@/components/inbox/PhoneCardHead';
import { QuestionForm, ToldAnswers } from '@/components/inbox/QuestionForm';
import { InlineMarkdown, MarkdownText } from '@/components/MarkdownText';
import { newCardWords } from '@/components/NewCardNotices';
import { RulesSection } from '@/components/settings/RulesSection';
import { GroupPanel } from '@/components/workstreams/GroupPanel';
import { WorkItems } from '@/components/workstreams/WorkItems';
import { WorkList } from '@/components/workstreams/WorkList';
import { WorkPanel } from '@/components/workstreams/WorkPanel';
import { WorkPulls } from '@/components/workstreams/WorkPulls';
import { WorkRow } from '@/components/workstreams/WorkRow';
import { safeHttpUrl } from '@/lib/api';
import { aboutFromPage } from '@/lib/comms-about';
import { buildThreads, searchPeople } from '@/lib/comms-people';
import { FluidProvider } from '@/lib/fluid-provider';
import { ruleSentence } from '@/lib/rules';
import type {
  CommsItem, DashboardSnapshot, FoundTask, FoundWorkstream, FoundWorkstreamDetail, InboxCard, PreferenceRule, TrackerItem, WorkGroup, WorkGroupDetail, WorkstreamWait,
} from '@/lib/types';
import { waitWords } from '@/lib/workstreams-words';
import { CUT, LINE, marksIn, MESSAGE } from './every-mark';

/** What people, agents and tools write has marks. No place shows one, whichever part of the page draws it. */

const NOW = '2026-12-20T03:00:00.000Z';
const none = () => undefined;
const draw = (node: ReactNode) => renderToStaticMarkup(<FluidProvider>{node}</FluidProvider>);

const card = (patch: Partial<InboxCard> = {}) => ({
  id: 'card-1', fingerprint: 'fp-1', kind: 'decision', workspace: 'shop', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
  title: LINE, summary: LINE, body: MESSAGE, recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null, askMessageId: 'ask-1', reversibleDefault: false,
  items: [LINE, CUT].map((ask) => ({ ask, context: LINE, beside: LINE, defaultAction: LINE, hasDefault: true, reversible: true, deadlinePkt: null })),
  threadId: 'th-1', threadTitle: LINE, threadLink: 't3-thread://v2/local/th-1', sourceRef: 't3:th-1', sender: LINE, channel: 'T3 Thread', buriedTurns: 0,
  askCreatedAt: NOW, snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, updatedAt: NOW, ...patch,
}) as unknown as InboxCard;

const opened = (shown: InboxCard, trackers: TrackerItem[] = []) => draw(
  <CardDetail card={shown} nowMs={Date.parse(NOW)} workspaceLabel="Shop" threadCount={2} threadFilterActive={false} onToggleThreadFilter={none} keysEnabled={false}
    onSnapshot={none} onOpenHealth={none} snapshot={{
      syncedAt: NOW, hostName: 'studio', tailscaleUrl: '', workspaces: [{ id: 'shop', label: 'Shop' }], cards: [shown], trackers, counts: {}, pushStatus: {}, voiceStatus: {},
      ...Object.fromEntries(['workstreams', 'projects', 'comms', 'health', 'subscriptions', 'rules', 'recentAudit'].map((list) => [list, []])),
    } as unknown as DashboardSnapshot} />
);

const questions = readQuestions([{ id: 'q', header: LINE, question: MESSAGE, options: [{ label: LINE, description: MESSAGE, preview: MESSAGE }, { label: CUT }] }])!;
const answered = { ...buildRowModels(card())[0], answered: { choice: 'override' as const, text: LINE, answeredAt: NOW } };
const row = (props: Partial<ComponentProps<typeof DecisionRow>>) => draw(
  <DecisionRow row={answered} draft={{ choice: null, text: '' }} pending={false} multi active={false} disabled={false} onAnswer={none} onText={none}
    onChanged={none} onReopen={none} onKeepAnswer={none} onReviewLatest={none} onActivate={none} registerInput={none} {...props} />
);
/** The sheet of a phone hangs on the page itself, which there is none of here. Its title is the name it has. */
function sheetTitle(head: ReactNode): string {
  for (const part of Children.toArray(head)) {
    if (!isValidElement<{ title?: string; from?: object; children?: ReactNode }>(part)) continue;
    const title = part.props.from ? part.props.title : sheetTitle(part.props.children);
    if (title) return title;
  }
  return '';
}

const PLACES: Record<string, () => string> = {
  'a whole message': () => draw(<MarkdownText content={MESSAGE} />),
  'one line': () => draw(<p><InlineMarkdown text={LINE} /> <InlineMarkdown text={CUT} /> <InlineMarkdown text={MESSAGE} /></p>),
  'the list, also of one thread': () => draw(
    <InboxQueue hiddenOnMobile={false} placeKey="open" statusTab="open" onStatusTab={none} query="" onQuery={none} threadFilter={{ threadId: 'th-1', title: LINE }}
      onClearThreadFilter={none} cards={[card(), card({ id: 'card-2', summary: CUT, items: [], sender: null }), card({ id: 'card-3', status: 'done', resolutionNote: LINE })]} sections={null} activeCardId="card-1" nowMs={Date.parse(NOW)}
      workspaceLabelFor={null} selectMode={false} selectedIds={new Set()} selectedCount={0} batchBusy={false} onToggleSelectMode={none} onToggleSelected={none}
      onSelectAll={none} onBatch={none} onOpenCard={none} />),
  'a card with its questions': () => opened(card()),
  'a card that the person has answered': () => opened(card({ status: 'done', resolutionNote: LINE })),
  'a failed run': () => opened(card({ kind: 'failed_run', items: [], metadata: { runFailed: true } })),
  'due items on a card': () => opened(card({ kind: 'tracker_triage', items: [], metadata: { trackerItemIds: ['linear:1'] } }), [{
    id: 'linear:1', source: 'linear', workspace: 'shop', issueKey: 'SHOP-1', title: LINE, stateName: 'Todo', stateGroup: 'unstarted', priority: 'normal', assigneeName: null,
    ownerBucket: 'me', dueDate: null, isOverdue: false, isDueToday: true, url: null, projectName: null, updatedAt: NOW,
  }]),
  'a question that is answered': () => row({}),
  'an answer that another tab gave': () => row({ pending: true, staleReason: 'revision' }),
  'the sheet of a card on a phone': () => draw(<p>{sheetTitle(PhoneCardHead({
    title: '', meta: '', headline: LINE, level: 'normal', open: true, priority: 'normal', busy: false, finishing: false, threadLink: null, thread: null,
    more: true, onMore: none, moreRef: { current: null }, onTell: none,
  }))}</p>),
  'an alert': () => draw(<AlertCard card={card({ source: 'health', kind: 'connector_alert', metadata: { checkId: 'connector:linear' }, body: `${LINE}\n\n${CUT}` })}
    nowMs={Date.parse(NOW)} keysEnabled={false} onSnapshot={none} />),
  'a question that T3 waits on': () => draw(<QuestionForm question={{ requestId: 'r', mark: questionsMark('r', questions), questions }} draftKey="draft" blocked={null} onSend={async () => null} />),
  'what was answered to it': () => draw(<ToldAnswers told={[{ question: MESSAGE, answer: [LINE, CUT] }]} />),
  'an approval in T3': () => draw(<ApprovalRequestBanner request={{ kind: 'approval_request', title: LINE, reason: CUT, command: 'pnpm test', detail: 'Run pnpm test in web/', t3Url: null }} />),
  'a notice of a new card': () => {
    const one = newCardWords([card()], () => 'Shop');
    const failed = newCardWords([card({ kind: 'failed_run', summary: 'Run failed', threadTitle: LINE })], () => 'Shop');
    const plain = newCardWords([card({ summary: CUT, threadTitle: null })], () => 'Shop');
    return draw(<p>{one.title} {one.from} {failed.title} {failed.from} {plain.title} {plain.from}</p>);
  },
  'a row in Comms': () => {
    const items: CommsItem[] = [
      {
        id: 'c1', workspace: 'shop', channel: 'Slack', direction: 'inbound', state: 'needs_reply', contact: 'Dana Reyes', subject: LINE,
        conversationKey: 'C1', preview: LINE, fullText: MESSAGE, messages: [{ id: 'm1', sender: 'Dana Reyes', isOperator: false, sentAt: NOW, text: LINE }],
        sourceFile: null, threadId: null, threadLink: null, lastInboundAt: NOW, lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      },
      {
        id: 'c2', workspace: 'shop', channel: 'WhatsApp', direction: 'outbound_draft', state: 'pending_review', contact: 'Omar Lindqvist', subject: 'Draft',
        conversationKey: null, preview: CUT, fullText: CUT, sourceFile: null, threadId: 'th-1', threadLink: 't3-thread://v2/local/th-1',
        lastInboundAt: null, lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      },
    ];
    const people = groupCommsPeople(items);
    const byId = new Map(items.map((item) => [item.id, item]));
    const hits = searchPeople(people, 'approve', byId);
    return draw(<div>{hits.map((hit, index) => (
      <PersonRow key={hit.person.id} hit={hit} index={index} selected={false} nowMs={Date.parse(NOW)} query="approve" sort="newest"
        inNeedsYou={new Set()} groupLabel={null} registerItem={none} onOpen={none} />
    ))}</div>);
  },
  'About a person': () => {
    const items: CommsItem[] = [
      {
        id: 'c1', workspace: 'shop', channel: 'Email', direction: 'inbound', state: 'needs_reply', contact: 'Omar Lindqvist', subject: LINE,
        conversationKey: 'email:me:1:omar@northwind.example', preview: LINE, fullText: MESSAGE,
        messages: [{ id: 'm1', sender: 'Omar Lindqvist', isOperator: false, sentAt: NOW, text: LINE }],
        sourceFile: null, threadId: null, threadLink: null, lastInboundAt: NOW, lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      },
      {
        id: 'c2', workspace: 'shop', channel: 'Email', direction: 'outbound_draft', state: 'pending_review', contact: 'Omar Lindqvist', subject: CUT,
        conversationKey: null, preview: CUT, fullText: CUT, sourceFile: null, threadId: 'th-1', threadLink: 't3-thread://v2/local/th-1',
        lastInboundAt: null, lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      },
      {
        id: 'c3', workspace: 'shop', channel: 'Calls', direction: 'inbound', state: 'waiting', waitReason: 'call', contact: 'Omar Lindqvist', subject: LINE,
        conversationKey: null, preview: LINE, fullText: LINE, sourceFile: '2026-12-20-call.md', threadId: null, threadLink: null,
        lastInboundAt: null, lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      },
    ];
    const [person] = groupCommsPeople(items);
    const threads = buildThreads(person!, new Map(items.map((item) => [item.id, item])));
    const about = aboutFromPage(person!, threads);
    return draw(<AboutPanel person={person!} about={about} state="ready" nowMs={Date.parse(NOW)} onRetry={none} onOpen={none} onThisIsMe={null} />);
  },
  'a workstream row and its tasks': () => {
    const pull = {
      repository: 'northwind/web', number: 42, title: CUT, url: 'https://github.com/northwind/web/pull/42',
      reviewers: [], pills: [{ kind: 'review_by_you', label: 'Review by you' }], movedAt: NOW,
    } as unknown as FoundWorkstreamDetail['pullRequests'][number];
    const task = {
      id: 't1', issueKey: 'SHOP-1', title: LINE, stateName: 'In Progress', stateGroup: 'started',
      priority: 'high', assigneeName: 'Omar', mine: true, dueDate: null, url: 'https://linear.app/shop/issue/SHOP-1', updatedAt: NOW, labels: [], pullRequests: [pull],
    } as unknown as FoundTask;
    const workRow = {
      id: 'w1', groupId: 'g1', name: 'Shop', about: '', context: null, pinned: false, standing: 'needs_you', apart: 'moving',
      nextNeeded: null, thenNeeded: [], finished: [],
      status: 'One task waits for you.', next: { text: plainWords(LINE), url: null }, waitsOn: ['Omar'], asks: 0, askCards: [],
      counts: { threads: 0, tasks: 1, pullRequests: 1 }, movedAt: NOW, places: [],
    } as unknown as FoundWorkstream;
    const wait: WorkstreamWait = { on: 'Omar', kind: 'review', text: LINE, ref: '#42', since: NOW, url: pull.url, about: 'pr:42' };
    const detail = { ...workRow, tasks: [task], pullRequests: [pull], waits: [wait, { ...wait, on: 'you', text: CUT }] } as unknown as FoundWorkstreamDetail;
    const group: WorkGroup = { id: 'g1', name: 'Northwind', context: null, hidden: false, loose: { tasks: 1, pullRequests: 1 }, askCards: [], nextNeeded: null, thenNeeded: [] };
    return draw(<div>
      <WorkRow hit={{ row: workRow, found: { kind: 'task', ref: 'SHOP-1', text: LINE } }} index={0} chosen={false} open pulls={false} groupName={null} held={false} naming={false}
        drags={false} nowMs={Date.parse(NOW)} registerItem={none} onOpen={none} onFold={none} onPulls={none} onNeed={none} onNear={none} onMenu={none} onNamed={none}>
        <WorkItems inside={{ tasks: [task], pullRequests: [pull] }} counts={workRow.counts} failed={false} onRetry={none} nowMs={Date.parse(NOW)} />
      </WorkRow>
      <WorkList sections={[{
        id: 'g1', name: 'Northwind', kind: 'group', day: null, count: 1,
        rows: [{ row: workRow, found: null, level: 1, day: { id: 'today', kind: 'today', standing: 'today', label: 'Today' } }],
        quiet: [], groups: [],
        loose: { tasks: 1, pullRequests: 0 }, looseFound: { first: { kind: 'task', ref: 'SHOP-1', text: CUT }, words: 'price' }, found: null,
      }]} groupName={() => 'Northwind'} chosen={null} held={null} naming={null} drags={false} open={null} pulls={false} phone={false} unfolded={new Set()} moving={false}
        nowMs={Date.parse(NOW)} hoverRef={{ current: null }} onOpen={none} onFold={none} onPulls={none} onNeed={none} onOpenGroup={none} onNear={none} onUnfold={none} onMenu={none} onNamed={none}>
        {null}
      </WorkList>
      <WorkPanel row={workRow} detail={detail} failed={false} onRetry={none} nowMs={Date.parse(NOW)} part="needs" onPart={none} />
      <WorkPanel row={workRow} detail={detail} failed={false} onRetry={none} nowMs={Date.parse(NOW)} part="pulls" onPart={none} />
      <WorkPanel row={workRow} detail={detail} failed={false} onRetry={none} nowMs={Date.parse(NOW)} part="about" onPart={none} />
      <GroupPanel group={group} detail={{ tasks: [task], pullRequests: [pull], waits: [{ ...wait, on: 'you' }] } as unknown as WorkGroupDetail}
        failed={false} onRetry={none} part="needs" onPart={none} nowMs={Date.parse(NOW)} />
      <GroupPanel group={group} detail={{ tasks: [task], pullRequests: [pull], waits: [{ ...wait, on: 'you' }] } as unknown as WorkGroupDetail}
        failed={false} onRetry={none} part="about" onPart={none} nowMs={Date.parse(NOW)} />
    </div>);
  },
  'Search': () => draw(
    <CommandPalette open onClose={none} snapshot={{
      syncedAt: NOW, hostName: 'studio', tailscaleUrl: '', workspaces: [{ id: 'shop', label: 'Shop' }],
      cards: [card()], trackers: [{
        id: 'linear:1', source: 'linear', workspace: 'shop', issueKey: 'SHOP-1', title: LINE, stateName: 'Todo', stateGroup: 'unstarted',
        priority: 'normal', assigneeName: null, ownerBucket: 'me', dueDate: null, isOverdue: false, isDueToday: false, url: null, projectName: null, updatedAt: NOW,
      }],
      workstreams: [{ id: 'th-1', workspace: 'shop', title: LINE, threadId: 'th-1', threadLink: 't3-thread://v2/local/th-1', status: 'running', activeProvider: 'p', activeModel: 'm', lane: 'max', blockedOnMeCount: 0, waitingOnOthersCount: 0, runningWorkersCount: 0, itemCount: 0, compactionRisk: false, openPrs: [], blockedOnMeSummary: [], waitingOnOthersSummary: [], runningSummary: [], lastActivityAt: NOW }],
      comms: [{ id: 'c1', workspace: 'shop', channel: 'Email', direction: 'inbound', state: 'needs_reply', contact: 'Omar Lindqvist', subject: LINE, conversationKey: null, preview: LINE, fullText: LINE, sourceFile: null, threadId: null, threadLink: null, lastInboundAt: NOW, lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW }],
      health: [{ id: 'connector:linear', category: 'connector', name: LINE, state: 'broken', summary: LINE, detail: CUT, lastCheckedAt: NOW }],
      projects: [], subscriptions: [], rules: [], recentAudit: [], counts: {}, pushStatus: {}, voiceStatus: {},
    } as unknown as DashboardSnapshot} onNavigate={none} onSelectCard={none} onSelectComms={none} onSyncNow={none} onOpenSettings={none} />
  ),
  'Recent activity': () => draw(
    <ActivityDrawer open onClose={none} snapshot={{
      cards: [], comms: [],
      recentAudit: [
        { id: 'a1', action: 'card_reply', targetType: 'card', targetId: 'card-1', summary: LINE, detail: MESSAGE, createdAt: NOW },
        { id: 'a2', action: 'card_done', targetType: 'card', targetId: 'card-2', summary: CUT, detail: LINE, createdAt: NOW },
      ],
    }} onSelectCard={none} onSelectComms={none} onUndo={none} />
  ),
  'Health': () => draw(
    <HealthPage snapshot={{
      syncedAt: NOW, hostName: 'studio', tailscaleUrl: '', workspaces: [{ id: 'shop', label: 'Shop' }],
      cards: [], trackers: [], workstreams: [], projects: [], comms: [], subscriptions: [], rules: [], recentAudit: [], counts: {}, pushStatus: {}, voiceStatus: {},
      health: [
        { id: 'connector:linear', category: 'connector', name: LINE, state: 'broken', summary: LINE, detail: CUT, lastCheckedAt: NOW },
        { id: 'host:disk', category: 'system', name: 'disk', state: 'ok', summary: LINE, detail: null, lastCheckedAt: NOW },
      ],
    } as unknown as DashboardSnapshot} lostSince={null} onCheckNow={none} onOpenSettings={none} nowMs={Date.parse(NOW)}
      reads={{ ready: true, tools: null, toolsFailed: false, whatsapp: null, plans: null, refresh: async () => undefined }} />
  ),
  'a notice about later activity': () => draw(
    <LaterActivityNotice activity={{ reason: 'user', messageId: 'm1', at: NOW, excerpt: LINE }} mode="send" onSendAnyway={none} onDontSend={none} />
  ),
  'Rules for cards': () => draw(
    <RulesSection snapshot={{
      workspaces: [{ id: 'shop', label: 'Shop' }], cards: [card()], contextVisibility: undefined,
      rules: [
        { id: 'r1', ruleType: 'suppress', matchField: 'thread_id', matchValue: 'th-1', matchName: LINE, workspace: 'shop', groupId: null, priorityOverride: null, reason: '', active: true, createdAt: NOW } as PreferenceRule,
        { id: 'r2', ruleType: 'boost', matchField: 'sender', matchValue: LINE, matchName: LINE, workspace: 'shop', groupId: null, priorityOverride: 'high', reason: '', active: true, createdAt: NOW } as PreferenceRule,
      ],
    }} onSnapshot={none} />
  ),
};

describe('no mark shows', () => {
  it.each(Object.entries(PLACES))('%s', (_, place) => {
    const html = place();
    expect(html).toContain('the new price list');
    expect(marksIn(html)).toEqual([]);
  });

  it('and no text is read twice, so marks inside code stay as written', () => {
    const code = 'Use `**bold**`';
    const [person] = groupCommsPeople([{
      id: 'c1', workspace: 'shop', channel: 'Email', direction: 'inbound', state: 'needs_reply', contact: 'Omar Lindqvist', subject: code,
      conversationKey: 'email:me:1:omar@northwind.example', preview: code, fullText: code,
      messages: [{ id: 'm1', sender: 'Omar Lindqvist', isOperator: false, sentAt: NOW, text: code }],
      sourceFile: null, threadId: null, threadLink: null, lastInboundAt: NOW, lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
    }]);
    expect(person!.lastLine?.text).toBe('Use **bold**');
    expect(draw(<PersonRow hit={{ person: person!, found: null }} index={0} selected={false} nowMs={Date.parse(NOW)} query="" sort="newest"
      inNeedsYou={new Set()} groupLabel={null} registerItem={none} onOpen={none} />)).toContain('Use **bold**');
    expect(newCardWords([card({ sender: null, summary: code, threadTitle: code })], () => 'Shop')).toEqual({ title: 'Use **bold**', from: 'Shop' });
    expect(waitWords({ on: 'Omar', kind: 'review', text: code, ref: '#1', since: null, url: null, about: null }, Date.parse(NOW)).title).toBe('Omar reviews: Use **bold**');
    expect(ruleSentence({
      id: 'r1', ruleType: 'suppress', matchField: 'thread_id', matchValue: 'th-1', matchName: code, workspace: 'shop', groupId: null, priorityOverride: null, reason: '', active: true, createdAt: NOW,
    } as PreferenceRule, { workspaces: [{ id: 'shop', label: 'Shop' }], cards: [] })).toBe('Cards from the thread “Use **bold**” are hidden.');
  });

  it('keeps approval details verbatim with line breaks and indentation', () => {
    const diff = '- old line\n+ new line\n# comment\n  indented';
    const html = draw(<ApprovalRequestBanner request={{ kind: 'approval_request', title: LINE, reason: CUT, command: null, detail: diff, t3Url: null }} />);
    expect(html).toContain('whitespace-pre-wrap');
    expect(html).toContain(diff);
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('<ul');
  });

  it('keeps code-span underscores intact in pull request titles', () => {
    const detail = {
      tasks: [], waits: [],
      pullRequests: [{ repository: 'northwind/shop', number: 12, title: 'Rename `_draft_` to `final`', url: 'https://github.com/northwind/shop/pull/12', reviewers: [], pills: [], movedAt: NOW }],
    } as unknown as FoundWorkstreamDetail;
    const html = draw(<WorkPulls detail={detail} count={1} failed={false} onRetry={none} nowMs={Date.parse(NOW)} />);
    expect(html).toContain('>_draft_</code>');
    expect(html).not.toContain('<em>draft</em>');
  });

  it('and the test finds every kind of them', () => {
    for (const line of MESSAGE.split('\n').filter((one) => /[*_~`#>|[\]-]/.test(one) && !/^(?:pnpm|\||```)/.test(one))) expect(marksIn(`<p>${line}</p>`), line).toHaveLength(1);
    expect(marksIn('<p title="**a**"><code>**a**</code>5 - 3, 2 * 3, snake_case, a|b</p>')).toEqual(['**a**']);
  });

  it('never turns a masked address into a clickable link', () => {
    expect(safeHttpUrl('https://linear.[masked:high-entropy]')).toBeNull();
    expect(safeHttpUrl('https://linear.app/acme/issue/LFG-1')).toBe('https://linear.app/acme/issue/LFG-1');
    const html = draw(<MarkdownText content="[LFG-1](https://linear.app/acme/%5Bmasked:high-entropy%5D)" />);
    expect(html).toContain('LFG-1');
    expect(html).not.toContain('<a ');
    const plain = draw(<MarkdownText content="See https://linear.[masked:high-entropy] now" />);
    expect(plain).not.toContain('<a ');
  });
});
