import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardDetail } from '@/components/inbox/CardDetail';
import { find } from '@/components/comms/__tests__/harness';
import { PhoneCardHead, ThreadRows } from '@/components/inbox/PhoneCardHead';
import { waitsBelow } from '@/components/inbox/WaitsBelow';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import { pages, t3State } from '@/lib/__tests__/t3-state';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const question = (ask: string) => ({ ask, defaultAction: 'Use the first one', hasDefault: true, reversible: true, deadlinePkt: null });

const card = (patch: Partial<InboxCard> = {}): InboxCard =>
  ({
    id: 'card-1', fingerprint: 'fp-1', kind: 'decision', workspace: 'ws-alpha', priority: 'normal', basePriority: 'normal',
    score: 50, status: 'open', title: 'Move the checkout to the new payment provider', summary: 'Pick a provider, a day and a price.',
    body: 'NEEDS YOU\nNeeds operator: pick a provider, a day and a price.', recommendedDefault: null, defaultDeadlinePkt: null,
    dueAt: null, askMessageId: 'ask-1', reversibleDefault: false, items: ['Which provider?', 'Which day?', 'Which price?'].map(question),
    threadId: 'th-1', threadTitle: 'Move the checkout to the new payment provider', threadLink: 't3-thread://v2/local/th-1',
    sourceRef: 't3:th-1', sender: 'Move the checkout to the new payment provider', channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: '2026-12-20T02:00:00.000Z',
    snoozedUntil: null, resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {},
    updatedAt: '2026-12-20T02:00:00.000Z', ...patch,
  }) as unknown as InboxCard;

const snapshot = (cards: InboxCard[]) =>
  ({
    syncedAt: '2026-12-20T03:00:00.000Z', hostName: 'synthetic-host', tailscaleUrl: 'https://synthetic.example.invalid',
    workspaces: [{ id: 'ws-alpha', label: 'Alpha' }],
    counts: { needsYou: 1, urgent: 0, buried: 0, brokenHealth: 0, healthIssues: 0, pendingDrafts: 0, dueTrackerMe: 0, waitingOnOthers: 0 },
    cards, workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
    pushStatus: { enabled: false, subscriptionCount: 0, vapidPublicKey: null, quietHoursPkt: { start: 23, end: 8 } },
    voiceStatus: { available: false, model: 'none' },
  }) as unknown as DashboardSnapshot;

const screen = (phone: boolean, hostname = '127.0.0.1') => {
  const entries = new Map<string, string>();
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {},
    location: { hostname },
    innerHeight: 844,
    matchMedia: (query: string) => ({ matches: phone && query === PHONE_QUERY, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    sessionStorage: { getItem: (k: string) => entries.get(k) ?? null, setItem: (k: string, v: string) => void entries.set(k, v), removeItem: (k: string) => void entries.delete(k), key: () => null, length: 0 },
  });
};

const html = (c: InboxCard, extra: Record<string, unknown> = {}, t3 = t3State()) =>
  renderToStaticMarkup(
    <T3State.Provider value={t3}><FluidProvider>
      {(
        <CardDetail card={c} snapshot={snapshot([c])} nowMs={Date.parse('2026-12-20T03:00:00.000Z')} workspaceLabel="Alpha"
          threadCount={3} threadFilterActive={false} onToggleThreadFilter={vi.fn()} keysEnabled={false} onSnapshot={vi.fn()}
          onOpenHealth={vi.fn()} onBack={vi.fn()} {...extra} />
      ) as ReactNode}
    </FluidProvider></T3State.Provider>
  );

const nudges = {
  match: () => ({ connectorId: 'github', mentionLabel: 'GitHub', ctaLabel: 'Connect GitHub (read-only)', accessSummary: 'read-only' as const, chipLabel: '' }),
  dismiss: vi.fn(async () => undefined),
  busyId: null,
};

const draft = card({
  kind: 'outbound_draft', items: [], channel: 'WhatsApp', sender: 'Dana Reyes',
  metadata: { draftBody: 'Hi Dana, Thursday at 15:00 works.', draftContact: 'Dana Reyes', draftChannel: 'WhatsApp' },
});

afterEach(() => vi.unstubAllGlobals());

describe('a card on a phone', () => {
  it('puts the decisions in the conversation, after the question, and keeps the reply field in the dock', () => {
    screen(true);
    const page = html(card());
    const dock = page.indexOf('data-detail-dock');
    expect(page.indexOf('data-chat-variant="ask"')).toBeLessThan(page.indexOf('data-decision-panel'));
    expect(page.indexOf('data-decision-panel')).toBeLessThan(dock);
    expect(page.indexOf('data-prompt-composer')).toBeGreaterThan(dock);
    // Nothing to fold away: in the conversation the list takes no room from it
    expect(page).not.toContain('data-decision-fold');
    expect(page).not.toMatch(/data-decision-rows[^>]*overflow-y-auto/);
  });

  it('has one row of head: back, the whole title, Close in words, and More', () => {
    screen(true);
    const page = html(card());
    const head = page.slice(page.indexOf('<header'), page.indexOf('</header>'));
    expect(head).toContain('aria-label="Back to Needs you"');
    expect(head).toMatch(/data-action="done"[^>]*>.*Close/s);
    expect(head).toContain('aria-label="More"');
    expect(head).toMatch(/line-clamp-2[^>]*>Move the checkout to the new payment provider</);
    expect(head).not.toContain('data-action="snooze"');
    expect(head).not.toContain('data-action="priority"');
    expect(head).not.toContain('flex-wrap');
  });

  it('leaves Close out once the card is closed', () => {
    screen(true);
    const page = html(card({ status: 'done' }));
    expect(page).not.toContain('data-action="done"');
    expect(page).toContain('aria-label="More"');
    expect(page).toContain('data-reopen-bar');
  });

  it('has a word to the maintenance agent behind More, also once the card is closed', () => {
    const told: string[] = [];
    const head = PhoneCardHead({
      title: 'Checkout', meta: '2 hours ago', headline: 'Pick a provider', level: 'normal', open: false, priority: 'normal', busy: false, finishing: false, threadLink: null,
      thread: null, more: true, onMore: (open) => told.push(open ? 'opened' : 'closed'), moreRef: { current: null }, onTell: () => told.push('told'),
    });
    (find(head, (props) => props['data-tell-agent'] !== undefined)!.onClick as () => void)();
    // The sheet closes first, so that it does not lie over the chat
    expect(told).toEqual(['closed', 'told']);
  });

  it('puts the bar of a message to a person and a tool suggestion in the conversation', () => {
    screen(true);
    const page = html(draft, { connectorNudges: nudges, onOpenConnectors: vi.fn() });
    const dock = page.indexOf('data-detail-dock');
    expect(page.indexOf('data-draft-confirm')).toBeGreaterThan(page.indexOf('data-chat-variant="draft"'));
    expect(page.indexOf('data-draft-confirm')).toBeLessThan(dock);
    expect(page.indexOf('data-connector-nudge="github"')).toBeLessThan(dock);
    expect(page.match(/<button[^>]*data-copy-draft[^>]*>/)?.[0]).toContain('h-11');
    // An iPhone zooms the page for a field under 16px
    expect(page.match(/<textarea[^>]*data-draft-editor[^>]*>/)?.[0]).toContain('pointer-coarse:text-[16px]');
  });
});

describe('a card on a computer', () => {
  it('keeps the decisions, the draft bar and the suggestion in the dock, and the four actions in the head', () => {
    screen(false);
    const page = html(card(), { connectorNudges: nudges, onOpenConnectors: vi.fn() });
    const dock = page.indexOf('data-detail-dock');
    for (const mark of ['data-decision-panel', 'data-connector-nudge="github"', 'data-prompt-composer']) expect(page.indexOf(mark)).toBeGreaterThan(dock);
    expect(page).toContain('data-decision-fold');
    for (const action of ['done', 'snooze', 'priority', 'hide']) expect(page).toContain(`data-action="${action}"`);
    expect(page).not.toContain('aria-label="More"');
    const other = html(draft);
    expect(other.indexOf('data-draft-confirm')).toBeGreaterThan(other.indexOf('data-detail-dock'));
  });
});

describe('the way from a card to its thread', () => {
  const context = (page: string) => page.match(/data-card-context.*?<\/p>/s)?.[0].replace(/<[^>]*>/g, '');

  it('leads to T3\'s own page in a tab of its own, so the page with the card stays', () => {
    screen(false);
    const page = html(card());
    const link = page.match(/<a [^>]*aria-label="Open in T3"[^>]*>/)?.[0];
    for (const part of ['href="http://127.0.0.1:3773/threads/laptop/th-1"', 'target="_blank"', 'rel="noopener noreferrer"']) expect(link).toContain(part);
    expect(page).not.toContain('In T3 on');
  });

  it('names T3\'s app and T3 in the browser on a phone or a tablet that reaches both', () => {
    screen(false, 'laptop.example.ts.net');
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', maxTouchPoints: 5 });
    const page = html(card());
    expect(page.match(/<a [^>]*aria-label="Open in T3&#x27;s app"[^>]*>/)?.[0]).toContain('href="https://app.t3.codes/threads/laptop/th-1"');
    expect(page.match(/<a [^>]*aria-label="Open T3 in the browser"[^>]*>/)?.[0]).toContain('href="https://laptop.example.ts.net/threads/laptop/th-1"');
    const rows = (inBrowser: { href: string } | null) => renderToStaticMarkup(<ThreadRows link={{ href: '#app' }} inBrowser={inBrowser} onPick={vi.fn()} />).replace(/<svg.*?<\/svg>/g, '');
    expect(rows(null)).toMatch(/^<a href="#app"[^>]*>Open in T3<\/a>$/);
    expect(rows({ href: '#browser' })).toMatch(/^<a href="#app"[^>]*>Open in T3&#x27;s app<\/a><a href="#browser"[^>]*>Open T3 in the browser<\/a>$/);
  });

  it('is not there when nothing would open the thread, and the card says where it is', () => {
    const away = t3State({ machines: { laptop: pages(), studio: pages() } });
    for (const phone of [false, true]) {
      screen(phone);
      expect(html(card(), {}, away)).not.toContain('Open in T3');
      expect(context(html(card(), {}, away))).toContain('In T3 on this computer');
      expect(context(html(card({ threadLink: 't3-thread://v2/studio/th-1' }), {}, away))).toContain('In T3 on Studio');
      const linked = { ...card({ threadLink: 't3-thread://v2/studio/th-1' }), environmentName: 'Studio' };
      expect(context(html(linked, {}, away))?.match(/Studio/g)).toHaveLength(1);
      expect(context(html(linked))).toContain('Question · Alpha · Studio');
      expect(context(html(card({ threadLink: null }), {}, away))).not.toContain('In T3');
    }
  });
});

describe('what the label at the foot says', () => {
  it('counts the open questions, names a draft, and stays away when nothing waits', () => {
    expect(waitsBelow({ decisions: 4, draft: false })).toBe('4 questions');
    expect(waitsBelow({ decisions: 1, draft: false })).toBe('1 question');
    expect(waitsBelow({ decisions: 4, draft: false, reading: true })).toBe('Reading your answer');
    expect(waitsBelow({ decisions: 0, draft: true })).toBe('Copy and confirm');
    expect(waitsBelow({ decisions: 0, draft: false })).toBeNull();
  });
});
