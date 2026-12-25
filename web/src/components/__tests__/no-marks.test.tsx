import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { questionsMark, readQuestions } from '@dusk/shared';
import { describe, expect, it } from 'vitest';
import { DecisionRow } from '@/components/decision/DecisionRow';
import { buildRowModels } from '@/components/decision/logic';
import { AlertCard } from '@/components/inbox/AlertCard';
import { CardDetail } from '@/components/inbox/CardDetail';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import { PhoneCardHead } from '@/components/inbox/PhoneCardHead';
import { QuestionForm, ToldAnswers } from '@/components/inbox/QuestionForm';
import { InlineMarkdown, MarkdownText } from '@/components/MarkdownText';
import { safeHttpUrl } from '@/lib/api';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, InboxCard, TrackerItem } from '@/lib/types';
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
    more: true, onMore: none, moreRef: { current: null },
  }))}</p>),
  'an alert': () => draw(<AlertCard card={card({ source: 'health', kind: 'connector_alert', metadata: { checkId: 'connector:linear' }, body: `${LINE}\n\n${CUT}` })}
    nowMs={Date.parse(NOW)} keysEnabled={false} onSnapshot={none} />),
  'a question that T3 waits on': () => draw(<QuestionForm question={{ requestId: 'r', mark: questionsMark('r', questions), questions }} draftKey="draft" blocked={null} onSend={async () => null} />),
  'what was answered to it': () => draw(<ToldAnswers told={[{ question: MESSAGE, answer: [LINE, CUT] }]} />),
};

describe('no mark shows', () => {
  it.each(Object.entries(PLACES))('%s', (_, place) => {
    const html = place();
    expect(html).toContain('the new price list');
    expect(marksIn(html)).toEqual([]);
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
