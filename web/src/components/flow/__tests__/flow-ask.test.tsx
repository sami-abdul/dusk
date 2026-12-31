import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DashboardSnapshot, FlowAnswer, InboxCard, TrackerItem } from '@dusk/shared';
import { isWholeAsk, placeList, placeOf, sinceOf, titleOf, wholeOf } from '@dusk/shared/flow';
import { groupOpenCards } from '@dusk/shared/sorting';
import { flowShop } from '../../../../../packages/shared/src/__tests__/fixtures/flow-shop';
import { InboxQueue } from '@/components/inbox/InboxQueue';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { cardText } from '@/lib/card-search';
import { FluidProvider } from '@/lib/fluid-provider';
import { fieldOf, writeNote } from '@/lib/flow-sending';
import { FlowAsk } from '../FlowAsk';
import { useFlowList } from '../useFlowList';

vi.mock('../useFlowList', () => ({ useFlowList: vi.fn() }));

const NOW = Date.parse('2027-03-02T10:00:00Z');
const none = () => undefined;
const own = { snapshot: { cards: [], voiceStatus: { available: true }, subscriptions: [], workstreams: [] } as unknown as DashboardSnapshot, onSnapshot: none, keysEnabled: true };
const words = (html: string) => html.replaceAll(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replaceAll(/\s+/g, ' ');
const list = placeList(flowShop(NOW));

/** The card that the server makes of a question. */
function cardOf(id: string, more: Partial<InboxCard> = {}) {
  const entry = list.asks.get(id)!;
  const place = isWholeAsk(entry) ? wholeOf(entry, list) : placeOf(entry, list);
  return {
    id: `card_${id}`, kind: 'decision', source: 't3', status: 'open', priority: 'normal', title: isWholeAsk(entry) ? place : entry.title, sender: place, summary: entry.ask!.question, body: entry.ask!.question,
    items: [], threadId: null, groupId: null, askCreatedAt: '2027-03-01T00:00:00Z', updatedAt: '2027-03-01T00:00:00Z', dueAt: null, snoozedUntil: null, resolvedAt: null, resolutionNote: null, ...more,
    metadata: { flowAsk: id, flowOrder: 1, flowPlace: place, flowTitle: titleOf(entry), flowSince: sinceOf(entry), ...more.metadata },
  } as unknown as InboxCard;
}
function open(card: InboxCard, { rev = 'r', shown = list as typeof list | null, failed = null as string | null, answers = [] as FlowAnswer[], hasState = true, phone = false } = {}) {
  vi.mocked(useFlowList).mockReturnValue({ shown: shown && { rev: 'r', list: shown, unread: [], unreadCount: 0 }, late: false, failed, loading: false, again: none });
  const state = hasState ? { made: '2027-03-02T09:00:00Z', rev, answers } : undefined;
  return renderToStaticMarkup(<FluidProvider><FlowAsk card={card as ComponentProps<typeof FlowAsk>['card']} state={state} nowMs={NOW} phone={phone} own={own} onBack={none} /></FluidProvider>);
}
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(([tag, inner]) => words(inner).trim() || /aria-label="([^"]*)"/.exec(tag)?.[1]);

beforeEach(() => { installSessionStorage(); });
afterEach(() => { vi.unstubAllGlobals(); });

it('is the card of the page with its answers and "Not now", and without a file, Close or a way to close it', () => {
  const html = open(cardOf('ask-12'));
  expect(html).toContain('data-flow-card="cart-12"');
  const said = words(html);
  expect(said).toContain('Whose address is on the bill?');
  expect(said).toContain('Nothing happens until you answer.');
  const offered = buttons(html);
  expect(offered.slice(0, 6)).toEqual(['Back to Needs you', "The first payer's (Recommended)", 'Both', 'The buyer picks one at the last step, with the address of the first payer filled in already', 'Something else', 'Not now'].map((label) => expect.stringContaining(label.replace(' (Recommended)', ''))));
  for (const never of ['Close', 'Hide', 'Priority', 'Attach']) expect(offered.filter((label) => label?.startsWith(never))).toEqual([]);
  // The page has none of these two, and Needs you only shows the way back where the card covers the list
  expect(/<button[^>]*aria-label="Back to Needs you"[^>]*>/.exec(html)![0]).toContain('lg:hidden');
  expect(/<button[^>]*aria-label="Back to Needs you"[^>]*>/.exec(open(cardOf('ask-12'), { phone: true }))![0]).not.toContain('lg:hidden');
});

it('has the words that were typed for the question on the page of Flow', () => {
  writeNote(fieldOf({ ask: 'ask-12' }), 'Send a copy to Harbour Lane.');
  expect(open(cardOf('ask-12'))).toContain('Send a copy to Harbour Lane.');
});

it('shows what the server keeps while the list is on its way, without a button that answers', () => {
  for (const html of [open(cardOf('ask-31'), { shown: null }), open(cardOf('ask-31'), { hasState: false })]) {
    expect(html).toContain('data-flow-stored');
    expect(words(html)).toContain('Web shop, Orders and returns');
    expect(words(html)).toContain('Go on with these points or leave them as they are?');
    expect(buttons(html)).toEqual(['Back to Needs you']);
  }
  expect(words(open(cardOf('ask-31'), { shown: null }))).toContain('Reading the list');
  expect(buttons(open(cardOf('ask-31', { status: 'snoozed', snoozedUntil: '2027-03-04T04:00:00Z' }), { shown: null }))).toEqual(['Back to Needs you']);
});

it('says that the list could not be read, with another try, and that a question is not in it any more', () => {
  const failed = open(cardOf('ask-12'), { shown: null, failed: 'Dusk does not answer.' });
  expect(words(failed)).toContain('The list could not be read. Dusk does not answer.');
  expect(buttons(failed)).toEqual(['Back to Needs you', 'Try again']);
  const without = placeList({ ...flowShop(NOW), points: [] });
  const gone = open(cardOf('ask-12'), { shown: without });
  expect(words(gone)).toContain('This is not in the list any more.');
  expect(words(gone)).toContain('Whose address is on the bill?');
  expect(buttons(gone)).toEqual(['Back to Needs you']);
  // The one before does not have it, and the newest is on its way
  expect(words(open(cardOf('ask-12'), { shown: without, rev: 'newer' }))).toContain('Reading the list');
});

it('shows a closed one with what was answered, also once the list has nothing of it', () => {
  const closed = cardOf('ask-12', { status: 'done', resolvedAt: '2027-03-02T08:00:00Z', resolutionNote: 'Both\nSend a copy to Dana Reyes.\nAnd one to Harbour Lane.' });
  for (const html of [open(closed), open(closed, { shown: null }), open(closed, { hasState: false })]) {
    const said = words(html);
    expect(said).toContain('Whose address is on the bill?');
    expect(said).toMatch(/Your answer Both Send a copy to Dana Reyes\. And one to Harbour Lane\./);
    expect(said).not.toMatch(/Reading the list|not in the list/);
    expect(buttons(html)).toEqual(['Back to Needs you']);
  }
  // As long as the answer stands it is the card of the page
  const answer: FlowAnswer = { id: 'one', ask: 'ask-12', answer: 'Both', at: '2027-03-02T08:00:00Z', state: 'sent' };
  const standing = open(closed, { answers: [answer] });
  expect(standing).toContain('data-flow-card="cart-12"');
  expect(buttons(standing)).not.toContain('Not now');
});

it('stays the same card for somebody who writes, also when the question closed before the list without it is here', () => {
  writeNote(fieldOf({ ask: 'ask-12' }), 'Send a copy to Harbour Lane.');
  const html = open(cardOf('ask-12', { status: 'done' }), { rev: 'newer' });
  expect(html).toContain('data-flow-card="cart-12"');
  expect(html).toContain('Send a copy to Harbour Lane.');
});

it('says until when one in Later is put off, and brings it back', () => {
  const later = cardOf('ask-12', { status: 'snoozed', snoozedUntil: new Date(2027, 2, 4, 9).toISOString() });
  const html = open(later);
  expect(words(html)).toMatch(/You put this off until .*09:00/);
  expect(buttons(html)).toContain('Bring it back now');
  expect(buttons(html)).not.toContain('Not now');
  expect(buttons(html)).toContain('Both');
});

const row = (cards: InboxCard[], more: Partial<ComponentProps<typeof InboxQueue>> = {}) => renderToStaticMarkup(
  <FluidProvider><InboxQueue hiddenOnMobile={false} placeKey="open" statusTab="open" onStatusTab={none} query="" onQuery={none} threadFilter={null} onClearThreadFilter={none} cards={cards} sections={groupOpenCards(cards, NOW)}
    activeCardId={null} nowMs={NOW} workspaceLabelFor={null} selectMode={false} selectedIds={new Set()} selectedCount={0} batchBusy={false} onToggleSelectMode={none} onToggleSelected={none} onSelectAll={none}
    onBatch={none} onOpenCard={none} {...more} /></FluidProvider>,
);

it('has a row with its place, what is asked in short and since when, under the heading "Flow"', () => {
  const html = row([cardOf('ask-12')]);
  expect(words(html)).toMatch(/Flow .*Web shop, Cart and checkout 5d Two people can pay for one order/);
  expect(words(row([cardOf('ask-31')]))).toContain('Go on with these points or leave them as they are?');
  // One without a time says none, and a day alone is that day here
  expect(row([cardOf('ask-30')])).not.toContain('<time');
  expect(row([cardOf('ask-12', { metadata: { flowSince: '2027-03-01' } })])).toMatch(/<time[^>]*>1d</);
  // A card that an earlier version of the server made has only its question
  const old = cardOf('ask-12');
  expect(words(row([{ ...old, metadata: { flowAsk: 'ask-12', flowOrder: 1 } } as InboxCard]))).toContain('Whose address is on the bill?');
});

it('does not say that nothing is asked today above questions that wait', () => {
  expect(words(row([cardOf('ask-12')]))).not.toMatch(/needs you today|Next/);
});

it('is found by its place, its title and its question', () => {
  const text = cardText(cardOf('ask-12'), new Map<string, TrackerItem>());
  for (const found of ['cart and checkout', 'two people can pay', 'whose address']) expect(text).toContain(found);
});

it('shows a text of the list letter by letter, on the card, in its row and once it is closed', () => {
  const odd = 'Put a <br> and `two` [three into **four** &amp; five';
  const shop = flowShop(NOW);
  const now = placeList({ ...shop, points: shop.points.map((point) => (point.id === 'cart-12' ? { ...point, title: odd } : point)) });
  const card = cardOf('ask-12', { title: odd, metadata: { flowTitle: odd, flowPlace: 'A [b] `c`' } });
  // What the page is made of, without its tags and with its signs again
  const letters = (html: string) => html.replaceAll(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&amp;', '&');
  for (const html of [open(card, { shown: now }), open(card, { shown: null })]) expect(/<h2[^>]*>(.*?)<\/h2>/.exec(html)![1]).toBe(odd.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
  for (const said of [odd, 'A [b] `c`']) expect(letters(row([card]))).toContain(said);
  const closed = { ...card, status: 'done', resolutionNote: 'use_tabs_only' } as InboxCard;
  expect(letters(row([closed], { statusTab: 'closed', sections: null }))).toContain('“use_tabs_only”');
  // A long one is whole below its head, also when only the server's copy is there
  const long = `${odd} ${'word '.repeat(40)}end`;
  expect(letters(open({ ...card, title: long }, { shown: null })).split(long)).toHaveLength(3);
});

it('says that the newest list could not be read, and holds its answers until it can', () => {
  const html = open(cardOf('ask-12'), { failed: 'Dusk does not answer.' });
  expect(words(html)).toContain('The newest list could not be read. Dusk does not answer. You see the one before, so nothing can be sent.');
  const answers = [...html.matchAll(/<button[^>]*data-flow-answer[^>]*>/g)].map(([tag]) => tag);
  expect(answers).toHaveLength(3);
  for (const tag of answers) expect(tag).toContain('disabled=""');
  expect(buttons(html)).toContain('Try again');
  expect(open(cardOf('ask-12'))).not.toContain('data-flow-old');
});
