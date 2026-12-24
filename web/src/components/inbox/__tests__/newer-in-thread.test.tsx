import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CardDetail } from '@/components/inbox/CardDetail';
import { newerInThread } from '@/components/inbox/NewerInThread';
import { stubWindow } from '@/components/onboarding/__tests__/harness';
import { FluidProvider } from '@/lib/fluid-provider';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const question = (id: string, hour: number, change: Partial<InboxCard> = {}) => ({
  id, fingerprint: id, kind: 'decision', workspace: 'work', priority: 'normal', status: 'open', title: `Labels: ${id}`, summary: id, body: id,
  dueAt: null, askMessageId: `ask-${id}`, items: [], threadId: 'labels', threadTitle: 'Labels', threadLink: null, sender: 'Labels',
  askCreatedAt: `2026-12-20T${String(hour).padStart(2, '0')}:00:00.000Z`, updatedAt: '2026-12-20T09:00:00.000Z', snoozedUntil: null,
  resolvedAt: null, resolutionNote: null, metadata: {}, ...change,
}) as unknown as InboxCard;
const first = question('Which paper?', 2);
const second = question('Which size?', 3);

beforeEach(() => stubWindow());
afterEach(() => vi.unstubAllGlobals());

describe('a newer question in the thread of the open card', () => {
  it('is the newest one that waits and came after it, also for a card that is closed', () => {
    const newest = question('Which colour?', 5);
    const others = [question('Answered', 6, { status: 'done' }), question('Snoozed', 7, { status: 'snoozed' }), question('Elsewhere', 8, { threadId: 'other' })];
    const cards = [first, second, newest, ...others];
    expect(newerInThread(cards, first)).toBe(newest);
    expect(newerInThread(cards, { ...first, status: 'done' })).toBe(newest);
    expect(newerInThread(cards, newest)).toBeNull();
    // Mail has no thread, and one without a thread is not in the thread of another.
    const mail = question('A mail', 1, { threadId: null });
    expect(newerInThread([mail, question('Another mail', 2, { threadId: null })], mail)).toBeNull();
  });

  it('stands over the conversation in its own words, with the way there', () => {
    const snapshot = (cards: InboxCard[]) => ({
      cards, workspaces: [], workstreams: [], trackers: [], subscriptions: [], voiceStatus: { available: false, model: 'none' },
    }) as unknown as DashboardSnapshot;
    const page = (cards: InboxCard[]) => renderToStaticMarkup(
      <FluidProvider>
        <CardDetail card={first} snapshot={snapshot(cards)} nowMs={Date.parse('2026-12-20T09:00:00.000Z')}
          workspaceLabel={null} threadCount={cards.length} threadFilterActive={false} onToggleThreadFilter={vi.fn()} keysEnabled={false}
          onSnapshot={vi.fn()} onOpenHealth={vi.fn()} onOpenCard={vi.fn()} />
      </FluidProvider>
    );
    expect(page([first])).not.toContain('data-newer-in-thread');
    const html = page([first, second]);
    const strip = html.slice(html.indexOf('data-newer-in-thread'), html.indexOf('data-card-body'));
    expect(strip.slice(strip.indexOf('>') + 1).replace(/<[^>]+>/g, '')).toMatch(/^Newer in this thread: “Which size\?”Open it/);
  });
});
