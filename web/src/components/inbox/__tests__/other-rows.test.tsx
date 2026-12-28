import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { cardHeadline } from '@/lib/card-kinds';
import type { InboxCard } from '@/lib/types';
import { rowsOfCard } from '@/lib/urgency';
import { OtherRows } from '../OtherRows';

const NOW = Date.parse('2026-12-24T09:00:00.000Z');
const item = (ask: string, day?: string) => ({
  ask, defaultAction: '', reversible: false, deadlinePkt: null, ...(day && { needed: { day, at: null, is: 'by', quote: day, messageId: 'm', saidBy: 'agent' } }),
}) as unknown as InboxCard['items'][number];
const card = (...items: InboxCard['items']) => ({
  id: 'poster', kind: 'decision', status: 'open', priority: 'normal', title: 'Poster', summary: 'Four things about the poster', items, metadata: {}, askMessageId: 'ask', askCreatedAt: '2026-12-24T08:00:00.000Z',
}) as unknown as InboxCard;
const words = (html: string) => html.replace(/<[^>]+>/g, '');

describe('the line to the rest of a card', () => {
  const [late, one, two, booked, print] = [item('Pay it?', '2026-12-22'), item('Which colour?'), item('Which size?'), item('Book it?', '2026-12-25'), item('Print it?', '2026-12-29')];
  const line = (at: number, ...items: InboxCard['items']) => {
    const rows = rowsOfCard(card(...items), NOW);
    return words(renderToStaticMarkup(<OtherRows rows={rows.filter((row) => row !== rows[at])} nowMs={NOW} roomy={false} onOpen={() => undefined} />));
  };

  it('says how many questions wait, and for when', () => {
    expect(line(0, one, print)).toBe('1 more question for Tue 29 Dec');
    expect(line(1, one, two, print)).toBe('2 more questions for today');
    expect(line(1, late, one, booked, print)).toBe('1 more question that is overdue·1 for tomorrow·1 for Tue 29 Dec');
  });

  it('is on rows that are called by their question, or by the card when they have several', () => {
    expect(rowsOfCard(card(one, two, print), NOW).map((row) => cardHeadline(row))).toEqual(['Four things about the poster', 'Print it?']);
  });

  it('never calls a row by a question of another one, which many cards have for a title', () => {
    const rows = rowsOfCard({ ...card(one, two, booked, item('Pack it?', '2026-12-25')), summary: one.ask }, NOW);
    expect(rows.map((row) => cardHeadline(row))).toEqual(['Which colour?', 'Book it?']);
  });
});
