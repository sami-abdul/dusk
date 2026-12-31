import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { CardStateSnapshot } from '@/lib/api';
import { closedRowHere, closeQuestions, lastMoveAt, moveCards, noticesWithRoom, openAgain, openCardsWith, prioritizeCard, sayAnswered, sayMoved, takeBackLast, takesBackNext } from '@/lib/card-moves';
import { extractCardToastData } from '@/lib/cardToast';
import { change, send, take } from '@/lib/outgoing';
import type { CardStatus, DashboardSnapshot, InboxCard, PreferenceRule } from '@/lib/types';

const card = (id: string, change: Partial<InboxCard> = {}): InboxCard => ({
  id, fingerprint: id, kind: 'decision', workspace: 'northwind', priority: 'normal', basePriority: 'normal', score: 50, status: 'open',
  title: 'Northwind release', summary: `Pick a colour for ${id}`, body: '', recommendedDefault: null, defaultDeadlinePkt: null, dueAt: null,
  askMessageId: `ask-${id}`, reversibleDefault: false, items: [], threadId: `thread-${id}`, threadTitle: 'Release', threadLink: null,
  sourceRef: `t3:${id}`, sender: null, channel: null, buriedTurns: 0, askCreatedAt: '2026-12-20T02:00:00.000Z', snoozedUntil: null,
  resolvedAt: null, resolutionNote: null, appliedRuleIds: [], metadata: {}, updatedAt: '2026-12-20T02:00:00.000Z', ...change,
});
const many = (total: number) => Array.from({ length: total }, (_, i) => card(`c${i}`));

type Asked = { path: string; ids?: string[]; entries?: CardStateSnapshot[] } & Record<string, unknown>;

/** Keeps cards as the server does: one that is not as a request expects it stays as it is. */
function serve(...cards: InboxCard[]) {
  const kept = new Map(cards.map((one) => [one.id, one]));
  /** The newest rule stands first. */
  const rules: PreferenceRule[] = [];
  const workspaces = [{ id: 'northwind', label: 'Northwind' }];
  const asked: Asked[] = [];
  /** What goes wrong with the next requests, in turn: no way out, no way back, an answer that breaks off, or the server's own no. */
  const trouble: ('down' | 'lost' | 'cut' | [status: number, error: string] | null)[] = [];
  const change = (id: string, to: Partial<InboxCard>) => kept.set(id, { ...kept.get(id)!, ...to, updatedAt: new Date().toISOString() });
  const isClosed = ({ status }: InboxCard) => status === 'done' || status === 'hidden';
  /** What the agent of a card asks, by their IDs. It stands in that card while it is open. */
  const askIn = new Map<string, string>();
  const withAsk = (one: InboxCard): InboxCard => {
    const ask = kept.get(askIn.get(one.id) ?? '');
    return ask && !isClosed(ask) ? { ...one, request: { state: 'asks', ask } as InboxCard['request'] } : one;
  };
  /** With only the newest 60 of the closed cards. */
  const snapshot = () => ({
    syncedAt: '2026-12-24T05:00:00.000Z', counts: {}, pushStatus: {}, voiceStatus: {}, workspaces, workstreams: [],
    projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [...rules], recentAudit: [],
    cards: [...[...kept.values()].filter((one) => !isClosed(one) && ![...askIn.values()].includes(one.id)).map(withAsk), ...[...kept.values()].filter(isClosed).slice(-60)],
  });
  const conflict = { status: 409, body: { error: 'This card changed. Refresh before updating it.' } };
  const answer = ({ path, ...body }: Asked): { status?: number; body: object } => {
    const [, , what, id] = path.split('/');
    if (what === 'snapshot') return { body: snapshot() };
    if (what === 'rules') {
      const { matchField, matchValue } = body;
      const same = rules.find((rule) => (id ? rule.id === id : rule.matchField === matchField && rule.matchValue === matchValue));
      if (id && body.active === false) same!.active = false;
      else if (id) rules.splice(rules.indexOf(same!), 1);
      else if (same) same.active = true;
      else rules.unshift({ id: `rule-${rules.length + 1}`, active: true, createdAt: new Date().toISOString(), ...body } as PreferenceRule);
      for (const one of kept.values()) {
        const hidden = rules.some((rule) => rule.active && rule.matchField === 'thread_id' && rule.matchValue === one.threadId);
        if (hidden && one.status === 'open') change(one.id, { status: 'hidden', resolutionNote: 'suppressed_by_rule' });
        else if (!hidden && one.resolutionNote === 'suppressed_by_rule') change(one.id, { status: 'open', resolutionNote: null });
      }
      return { body: { ok: true, rule: same ?? rules[0], snapshot: snapshot() } };
    }
    if (id === 'batch-restore') {
      for (const entry of body.entries ?? []) {
        const now = kept.get(entry.id);
        const { status, snoozedUntil, resolvedAt, resolutionNote } = entry;
        const same = now?.status === entry.expectedStatus &&
          (entry.expectedSnoozedUntil === undefined || now?.snoozedUntil === entry.expectedSnoozedUntil) &&
          (entry.expectedResolutionNote === undefined || now?.resolutionNote === entry.expectedResolutionNote) &&
          (entry.expectedAskMessageId === undefined || now?.askMessageId === entry.expectedAskMessageId);
        if (same) change(entry.id, { status, snoozedUntil, resolvedAt, resolutionNote });
      }
      return { body: { ok: true, snapshot: snapshot() } };
    }
    if (path.endsWith('/close-questions')) {
      if (!kept.has(id)) return conflict;
      const { questions, undo } = body as unknown as { questions: { index: number; revision: string | null }[]; undo?: boolean };
      const state = (kept.get(id)!.metadata.answeredDecisions ?? { askMessageId: `ask-${id}`, items: {}, revisions: {} }) as Record<string, any>;
      if (questions.some(({ index, revision }) => (state.revisions[index] ?? null) !== revision || Boolean(state.items[index]) !== Boolean(undo))) return conflict;
      const at = `2026-12-24T05:00:0${asked.length}.000Z`;
      const items = { ...state.items };
      for (const { index } of questions) {
        if (undo) delete items[index];
        else items[index] = { choice: 'done', text: '', answeredAt: at, closed: {} };
      }
      change(id, { metadata: { answeredDecisions: { ...state, items, revisions: { ...state.revisions, ...Object.fromEntries(questions.map(({ index }) => [index, at])) } } } });
      return { body: { ok: true, snapshot: snapshot() } };
    }
    const moved = { status: body.status as CardStatus, snoozedUntil: (body.snoozedUntil as string) ?? null, resolutionNote: (body.note as string) ?? null };
    if (id === 'batch-status') {
      const expected = body.expectedCardStates as Record<string, { updatedAt: string }>;
      if (body.ids!.some((one) => kept.get(one)!.updatedAt !== expected[one].updatedAt)) return conflict;
      const previousStates = body.ids!.map((one) => {
        const { status, snoozedUntil, resolvedAt, resolutionNote } = kept.get(one)!;
        change(one, moved);
        return { id: one, status, snoozedUntil, resolvedAt, resolutionNote, expectedStatus: moved.status,
          expectedSnoozedUntil: moved.snoozedUntil, expectedResolutionNote: moved.resolutionNote };
      });
      return { body: { ok: true, previousStates, snapshot: snapshot() } };
    }
    if (kept.get(id)!.updatedAt !== body.expectedUpdatedAt) return conflict;
    if (path.endsWith('/priority')) change(id, { priority: body.priority as InboxCard['priority'] });
    else change(id, moved);
    return { body: { ok: true, snapshot: snapshot() } };
  };
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const request: Asked = { path, ...(init?.body ? JSON.parse(String(init.body)) : {}) };
    asked.push(request);
    const wrong = trouble.shift();
    if (wrong === 'down') throw new TypeError('Failed to fetch');
    const { status, body } = Array.isArray(wrong) ? { status: wrong[0], body: { error: wrong[1] } } : answer(request);
    if (wrong === 'lost') throw new TypeError('Failed to fetch');
    const text = JSON.stringify(body);
    return new Response(wrong === 'cut' ? text.slice(0, 40) : text, { status, headers: { 'content-type': 'application/json' } });
  });
  return { card: (id: string) => kept.get(id)!, change, rules, workspaces, asked, askIn, trouble };
}

/** The notices on the screen, the newest first, in the words a person reads. */
const notices = () => toast.toasts().map(({ title, description, action, data }) => {
  const about = extractCardToastData(data);
  return [title, about?.cardTitle, description, about?.offer?.label, action?.label].filter(Boolean).join(' | ');
});
/** Presses what the newest notice offers next. */
const accept = () => extractCardToastData(toast.toasts()[0].data)!.offer!.onPress();
const press = (at = 0) => (toast.toasts()[at].action as unknown as { onAction: () => Promise<void> }).onAction();
/** Presses Z and waits for what comes of it. */
const pressZ = async (inInbox = true) => {
  const taken = takeBackLast(inInbox);
  await vi.advanceTimersByTimeAsync(0);
  return taken;
};

let shown: DashboardSnapshot[] = [];
const show = (snapshot: DashboardSnapshot) => void shown.push(snapshot);
const opened = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 10, 0) });
  toast.dismiss();
  shown = [];
  opened.mockReset();
  openCardsWith(opened);
  noticesWithRoom(3);
});
afterEach(async () => {
  // The next test starts with nothing to undo.
  serve();
  while (notices()[0] !== 'Nothing to undo') await pressZ();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('moving a card and taking it back', () => {
  it('says what happened to which card, and Undo puts it back and opens it', async () => {
    const dusk = serve(card('a'));
    await moveCards([card('a')], 'done', { show });
    expect(dusk.asked).toEqual([{ path: '/api/cards/a/status', status: 'done', note: 'marked_done_in_inbox',
      expectedStatus: 'open', expectedUpdatedAt: '2026-12-20T02:00:00.000Z', expectedAskMessageId: 'ask-a' }]);
    expect(notices()).toEqual(['Closed | Pick a colour for a | Undo']);

    await press();
    expect(dusk.card('a')).toMatchObject({ status: 'open', resolutionNote: null });
    expect(shown.at(-1)?.cards[0].status).toBe('open');
    expect(notices()).toEqual(['Back in Open | Pick a colour for a']);
    expect(opened).toHaveBeenCalledExactlyOnceWith('a');
    // It names no ask: the agent may ask again while the card is away, and it then comes back with that ask.
    expect(dusk.asked[1].entries).toEqual([{ id: 'a', status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
      expectedStatus: 'done', expectedSnoozedUntil: null, expectedResolutionNote: 'marked_done_in_inbox' }]);
  });

  it('adds what the page has to say besides, unless there is trouble to speak of', async () => {
    const dusk = serve(card('a'));
    dusk.trouble.push('down');
    await moveCards([card('a')], 'done', { show, also: 'Something is left.' });
    expect(notices()).toEqual(['Not closed | Pick a colour for a | Dusk does not answer. | Try again']);
    await press();
    expect(notices()).toEqual(['Closed | Pick a colour for a | Something is left. | Undo']);
    await press();
    expect(notices()).toEqual(['Back in Open | Pick a colour for a']);
  });

  it('puts each card back exactly as it was', async () => {
    const later = card('later', { status: 'snoozed', snoozedUntil: '2026-12-26T04:00:00.000Z' });
    const closed = card('closed', { status: 'done', resolvedAt: '2026-12-22T09:30:00.000Z', resolutionNote: 'Use teal.' });
    const dusk = serve(later, closed);
    const was = ({ status, snoozedUntil, resolvedAt, resolutionNote }: InboxCard) => ({ status, snoozedUntil, resolvedAt, resolutionNote });

    await moveCards([later], 'done', { show });
    await moveCards([closed], 'open', { show });
    expect(notices()).toEqual(['Reopened | Pick a colour for closed | Undo', 'Closed | Pick a colour for later | Undo']);
    await press(0);
    await press(1);
    expect(notices()).toEqual(['Back in Closed | Pick a colour for closed', 'Back in Later | Pick a colour for later']);
    expect([was(dusk.card('later')), was(dusk.card('closed'))]).toEqual([was(later), was(closed)]);
  });

  it('says until when a card is snoozed', async () => {
    serve(card('a'), card('b'));
    await moveCards([card('a')], 'snoozed', { show, snoozedUntil: new Date(2026, 11, 24, 15, 30).toISOString() });
    await moveCards([card('b')], 'snoozed', { show, snoozedUntil: new Date(2026, 11, 25, 9, 0).toISOString() });
    expect(notices()).toEqual(['Snoozed until tomorrow at 09:00 | Pick a colour for b | Undo', 'Snoozed until 15:30 | Pick a colour for a | Undo']);
  });

  it('takes a hidden card back also when the page no longer has it', async () => {
    const newer = Array.from({ length: 60 }, (_, i) => card(`hidden-${i}`, { status: 'hidden' }));
    const dusk = serve(card('a'), ...newer);
    await moveCards([card('a')], 'hidden', { show });
    expect(shown.at(-1)?.cards.some((one) => one.id === 'a')).toBe(false);
    await press();
    expect(dusk.card('a').status).toBe('open');
    expect(notices()).toEqual(['Back in Open | Pick a colour for a']);
  });

  it('leaves a card alone that has changed since', async () => {
    const dusk = serve(card('a'));
    await moveCards([card('a')], 'done', { show });
    dusk.change('a', { resolutionNote: 'answered_in_t3' });
    await press();
    expect(dusk.card('a').status).toBe('done');
    expect(notices()).toEqual(['Not taken back | Pick a colour for a | This card has changed since, so it stays as it is.']);
    expect(opened).not.toHaveBeenCalled();
  });

  it('leaves a reopened card in Open once its agent asks something new there', async () => {
    const closed = card('a', { status: 'hidden', resolutionNote: 'hidden_by_operator' });
    const dusk = serve(closed);
    await moveCards([closed], 'open', { show });
    dusk.change('a', { askMessageId: 'newer-ask' });
    await press();
    expect(dusk.card('a').status).toBe('open');
    expect(notices()).toEqual(['Not taken back | Pick a colour for a | This card has changed since, so it stays as it is.']);
  });

  it('says that it is under way when the answer takes a while', async () => {
    serve(card('a'));
    await moveCards([card('a')], 'done', { show });
    const quick = fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      return quick(path, init);
    });
    const undone = press();
    await vi.advanceTimersByTimeAsync(400);
    expect(notices()).toEqual(['Closed | Pick a colour for a | Undo']);
    await vi.advanceTimersByTimeAsync(200);
    expect(notices()).toEqual(['Taking it back… | Pick a colour for a']);
    await vi.advanceTimersByTimeAsync(4_000);
    await undone;
    expect(notices()).toEqual(['Back in Open | Pick a colour for a']);
  });
});

describe('the notice of a hidden card', () => {
  it('offers a rule for its thread, says what that does, and Undo takes the card and the rule back', async () => {
    const dusk = serve(card('a'), card('a2', { threadId: 'thread-a' }), card('b'));
    await moveCards([card('a')], 'hidden', { show });
    expect(dusk.asked).toMatchObject([{ path: '/api/cards/a/status', status: 'hidden', note: 'hidden_by_operator' }]);
    expect(notices()).toEqual(['Hidden | Pick a colour for a | Always hide this thread | Undo']);
    expect(dusk.rules).toEqual([]);

    await accept();
    expect(dusk.asked.at(-1)).toEqual({ path: '/api/rules', ruleType: 'suppress', matchField: 'thread_id', matchValue: 'thread-a', matchName: 'Release', workspace: 'northwind', groupId: 'northwind' });
    expect(['a', 'a2', 'b'].map((id) => dusk.card(id).status)).toEqual(['hidden', 'hidden', 'open']);
    expect(notices()).toEqual(['Hidden from now on | Pick a colour for a | Another card of this thread went to Closed. Later ones will too. The rule is in Settings. | Undo']);

    await pressZ();
    expect(['a', 'a2', 'b'].map((id) => dusk.card(id).status)).toEqual(['open', 'open', 'open']);
    expect(dusk.rules).toEqual([]);
    expect(notices()).toEqual(['Back in Open | Pick a colour for a | The rule is gone.']);
    expect(opened).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('does not count a card of another thread that was hidden by hand in between', async () => {
    serve(card('a'), card('b'));
    await moveCards([card('a')], 'hidden', { show });
    const offer = extractCardToastData(toast.toasts()[0].data)!.offer!;
    await moveCards([card('b')], 'hidden', { show });
    await offer.onPress();
    expect(notices()).toContain('Hidden from now on | Pick a colour for a | Later cards of this thread go to Closed. The rule is in Settings. | Undo');
  });

  it('counts a card that went to Closed with the rule also when the page no longer has it', async () => {
    const newer = Array.from({ length: 60 }, (_, i) => card(`hidden-${i}`, { status: 'hidden' }));
    serve(card('a'), card('a2', { threadId: 'thread-a' }), card('b'), ...newer);
    await moveCards([card('a')], 'hidden', { show });
    await accept();
    expect(shown.at(-1)?.cards.some((one) => one.id === 'a2')).toBe(false);
    expect(notices()[0]).toContain('Another card of this thread went to Closed. Later ones will too.');
  });

  it('keeps a rule that two cards were hidden with until both are back', async () => {
    const dusk = serve(card('a'), card('a2', { threadId: 'thread-a' }));
    await moveCards([dusk.card('a')], 'hidden', { show });
    const offer = extractCardToastData(toast.toasts()[0].data)!.offer!;
    await moveCards([dusk.card('a2')], 'hidden', { show });
    await offer.onPress();
    await extractCardToastData(toast.toasts().find((one) => extractCardToastData(one.data)?.cardId === 'a2')!.data)!.offer!.onPress();
    expect(dusk.rules).toHaveLength(1);

    await pressZ();
    expect([dusk.card('a2').status, dusk.rules.length]).toEqual(['open', 1]);
    expect(notices()).toContain('Back in Open | Pick a colour for a2 | The rule stays, for another card that you hid with it.');
    await pressZ();
    expect([dusk.card('a').status, dusk.rules]).toEqual(['open', []]);
  });

  it('goes by who a card without a thread is from, and names the group where there are several workspaces', async () => {
    const pull = card('a', { kind: 'pr_review', threadId: null, threadTitle: null, sender: 'GitHub' });
    const dusk = serve(pull);
    await moveCards([pull], 'hidden', { show });
    expect(notices()).toEqual(['Hidden | Pick a colour for a | Always hide cards from GitHub | Undo']);
    await pressZ();

    dusk.workspaces.push({ id: 'home', label: 'Home' });
    await moveCards([dusk.card('a')], 'hidden', { show });
    await accept();
    expect(dusk.rules).toMatchObject([{ matchField: 'sender', matchValue: 'GitHub', matchName: 'GitHub', workspace: 'northwind', groupId: 'northwind' }]);
    expect(notices()[0]).toBe('Hidden from now on | Pick a colour for a | Later cards from GitHub in Northwind go to Closed. The rule is in Settings. | Undo');
  });

  it('offers none where no rule would hide more', async () => {
    const plain = { threadId: null, threadTitle: null };
    const cards = [card('sign-in', { kind: 'auth_grant' }), card('alert', { kind: 'connector_alert' }), card('nobody', plain), card('a'), card('b')];
    const dusk = serve(...cards);
    for (const one of cards.slice(0, 3)) await moveCards([one], 'hidden', { show });
    expect(notices()).toEqual(['nobody', 'alert', 'sign-in'].map((id) => `Hidden | Pick a colour for ${id} | Undo`));
    // Two at once, and one that a rule would have hidden, had a person not opened it again.
    await moveCards(cards.slice(3), 'hidden', { show });
    expect(notices()[0]).toBe('2 cards hidden | Undo');
    await pressZ();
    dusk.rules.push({ id: 'old', ruleType: 'suppress', matchField: 'thread_id', matchValue: 'thread-a', priorityOverride: null, reason: '', active: true, createdAt: '' });
    await moveCards([dusk.card('a')], 'hidden', { show });
    expect(notices()[0]).toBe('Hidden | Pick a colour for a | Undo');
  });

  it('turns a rule that was there and off on again, and Undo turns it off without deleting it', async () => {
    const dusk = serve(card('a'));
    dusk.rules.push({ id: 'old', ruleType: 'suppress', matchField: 'thread_id', matchValue: 'thread-a', priorityOverride: null, reason: 'CI does it', active: false, createdAt: '' });
    await moveCards([card('a')], 'hidden', { show });
    await accept();
    expect(dusk.rules).toMatchObject([{ id: 'old', active: true }]);
    await pressZ();
    expect(dusk.card('a').status).toBe('open');
    expect(dusk.rules).toMatchObject([{ id: 'old', active: false, reason: 'CI does it' }]);
    expect(notices()[0]).toBe('Back in Open | Pick a colour for a | The rule is off again.');
  });

  it('says when the rule was not saved, and offers it again', async () => {
    const dusk = serve(card('a'));
    await moveCards([card('a')], 'hidden', { show });
    dusk.trouble.push('down');
    await accept();
    expect(notices()).toEqual(['The rule was not saved | Pick a colour for a | Dusk does not answer. | Always hide this thread | Undo']);
    expect(toast.toasts()[0].type).toBe('error');
    await accept();
    expect(notices()).toEqual(['Hidden from now on | Pick a colour for a | Later cards of this thread go to Closed. The rule is in Settings. | Undo']);
    expect(dusk.rules).toHaveLength(1);
  });

  it('leaves no rule behind when Undo comes before its answer, or instead of it', async () => {
    const dusk = serve(card('a'));
    await moveCards([card('a')], 'hidden', { show });
    void accept();
    await pressZ();
    expect([dusk.card('a').status, dusk.rules]).toEqual(['open', []]);

    await moveCards([dusk.card('a')], 'hidden', { show });
    dusk.trouble.push('lost');
    await accept();
    expect([notices()[0], dusk.rules.length]).toEqual(['The rule was not saved | Pick a colour for a | Dusk does not answer. | Always hide this thread | Undo', 1]);
    dusk.trouble.push(null, 'down');
    await pressZ();
    expect(notices()[0]).toBe('The rule is still there | Pick a colour for a | Dusk does not answer. | Try again');
    await press();
    expect([dusk.card('a').status, dusk.rules]).toEqual(['open', []]);
    expect(notices()[0]).toBe('Back in Open | Pick a colour for a | The rule is gone.');
  });

  it('makes no rule once Undo was pressed', async () => {
    const dusk = serve(card('a'));
    await moveCards([card('a')], 'hidden', { show });
    const late = extractCardToastData(toast.toasts()[0].data)!.offer!;
    const undone = pressZ();
    void late.onPress();
    await undone;
    void late.onPress();
    await vi.advanceTimersByTimeAsync(0);
    expect(dusk.rules).toEqual([]);
    expect(dusk.asked.some((one) => one.path === '/api/rules')).toBe(false);
  });
});

describe('a move that does not go through', () => {
  it('says so in plain words, and Try again moves the card', async () => {
    const dusk = serve(card('a'));
    const onMoved = vi.fn();
    vi.stubGlobal('navigator', { onLine: false });
    dusk.trouble.push('down');
    await moveCards([card('a')], 'done', { show, onMoved });
    expect(notices()).toEqual(['Not closed | Pick a colour for a | This device is offline. | Try again']);
    expect([toast.toasts()[0].type, onMoved.mock.calls.length, await pressZ()]).toEqual(['error', 0, true]);
    expect(notices()[0]).toBe('Nothing to undo');
    await press(1);
    expect(notices()[1]).toBe('Closed | Pick a colour for a | Undo');
    expect(onMoved).toHaveBeenCalledExactlyOnceWith(['a']);
  });

  it('counts when the first try had gone through without an answer', async () => {
    const dusk = serve(card('a'));
    dusk.trouble.push('lost');
    await moveCards([card('a')], 'done', { show });
    expect(notices()).toEqual(['Not closed | Pick a colour for a | Dusk does not answer. | Try again']);
    await press();
    expect(notices()).toEqual(['Closed | Pick a colour for a | Undo']);
    await press();
    expect(dusk.card('a').status).toBe('open');
  });

  it('counts as well when only a part of the answer arrives, and so does Undo', async () => {
    const dusk = serve(card('a'));
    dusk.trouble.push('cut');
    await moveCards([card('a')], 'done', { show });
    expect(notices()).toEqual(['Not closed | Pick a colour for a | The answer of Dusk did not arrive in full. | Try again']);
    await press();
    expect(notices()).toEqual(['Closed | Pick a colour for a | Undo']);
    dusk.trouble.push('cut');
    await press();
    expect(notices()).toEqual(['Not taken back | Pick a colour for a | The answer of Dusk did not arrive in full. | Try again']);
    await press();
    expect([notices(), dusk.card('a').status]).toEqual([['Back in Open | Pick a colour for a'], 'open']);
  });

  it('shows a card as it is now when somebody else was faster', async () => {
    const dusk = serve(card('a'));
    dusk.change('a', { askMessageId: 'newer-ask' });
    await moveCards([card('a')], 'done', { show });
    expect(notices()).toEqual(['This card has just changed | Pick a colour for a | You see it as it is now.']);
    expect(shown.at(-1)?.cards[0].askMessageId).toBe('newer-ask');
    // Answered in T3 meanwhile: closed as well, but not by this press.
    dusk.change('a', { status: 'done', resolutionNote: 'answered_in_t3' });
    await moveCards([card('a')], 'done', { show });
    expect(notices()[0]).toBe('This card has just changed | Pick a colour for a | You see it as it is now.');
  });

  it('says that it cannot look when nothing answers after that', async () => {
    const dusk = serve(card('a'));
    dusk.change('a', { askMessageId: 'newer-ask' });
    dusk.trouble.push(null, 'down');
    await moveCards([card('a')], 'done', { show });
    expect(notices()).toEqual(['Not closed | Pick a colour for a | Dusk does not answer. | Try again']);
    await press();
    expect(notices()).toEqual(['This card has just changed | Pick a colour for a | You see it as it is now.']);
  });

  it('offers no second try once the server said no', async () => {
    const dusk = serve(card('a'));
    dusk.trouble.push([400, 'Sign in to close this card.'], [500, 'The database did not take the change.']);
    await moveCards([card('a')], 'done', { show });
    await moveCards([card('a')], 'hidden', { show });
    expect(notices()).toEqual(['Not hidden | Pick a colour for a | The database did not take the change. | Try again',
      'Not closed | Pick a colour for a | Sign in to close this card.']);
  });
});

describe('several cards', () => {
  it('move and come back together', async () => {
    const cards = [card('a'), card('b', { status: 'snoozed', snoozedUntil: '2026-12-26T04:00:00.000Z' })];
    const dusk = serve(...cards);
    await moveCards(cards, 'done', { show });
    expect(dusk.asked).toMatchObject([{ path: '/api/cards/batch-status', ids: ['a', 'b'], status: 'done', note: 'batch_done_in_inbox' }]);
    expect(notices()).toEqual(['2 cards closed | Undo']);
    await press();
    expect(['a', 'b'].map((id) => dusk.card(id)).map(({ status, snoozedUntil }) => [status, snoozedUntil]))
      .toEqual([['open', null], ['snoozed', '2026-12-26T04:00:00.000Z']]);
    expect(opened).not.toHaveBeenCalled();
  });

  it('are told apart when only some of them moved', async () => {
    const dusk = serve(...many(220));
    const onMoved = vi.fn();
    dusk.trouble.push(null, 'down');
    await moveCards(many(220), 'done', { show, onMoved });
    expect(notices()).toEqual(['200 of 220 cards closed | Dusk does not answer. | Undo']);
    expect(onMoved.mock.calls[0][0]).toHaveLength(200);
  });

  it('come back in parts, and Try again asks only for the rest', async () => {
    const dusk = serve(...many(220));
    await moveCards(many(220), 'done', { show });
    dusk.change('c210', { resolutionNote: 'answered_in_t3' });
    dusk.trouble.push(null, 'down');
    await press();
    expect(notices()).toEqual(['200 of 220 cards back in Open | Dusk does not answer. | Try again']);
    expect(shown.at(-1)?.cards.filter((one) => one.status === 'open')).toHaveLength(200);
    await press();
    expect(dusk.asked.at(-1)?.entries).toHaveLength(20);
    expect(notices()).toEqual(['219 of 220 cards back in Open | The others have changed since, so they stay as they are.']);
  });

  it('count as moved by a first try without an answer, also those that the page no longer has', async () => {
    const dusk = serve(...many(80));
    dusk.trouble.push('lost');
    await moveCards(many(80), 'done', { show });
    expect(notices()).toEqual(['80 cards not closed | Dusk does not answer. | Try again']);
    await press();
    expect(notices()).toEqual(['80 cards closed | Undo']);
    dusk.change('c3', { resolutionNote: 'answered_in_t3' });
    await press();
    expect(notices()).toEqual(['79 of 80 cards back in Open | The others have changed since, so they stay as they are.']);
  });

  it('stay when one of them has just changed', async () => {
    const dusk = serve(card('a'), card('b'));
    dusk.change('b', { askMessageId: 'newer-ask' });
    await moveCards([card('a'), card('b')], 'done', { show });
    expect(notices()).toEqual(['Some of these cards have just changed | You see them as they are now.']);
    expect(dusk.card('a').status).toBe('open');
  });
});

describe('cards that closed by themselves', () => {
  const REPLACED = { status: 'done', resolutionNote: 'asked_again_later', resolvedAt: '2026-12-24T04:00:00.000Z' } as const;
  /** What an entry of Recent activity keeps about a card. */
  const kept = (id: string, before: Partial<CardStateSnapshot> = {}): CardStateSnapshot => ({
    id, status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null, expectedStatus: 'done', expectedResolutionNote: 'asked_again_later', ...before,
  });

  it('come back from Recent activity, and a single one opens', async () => {
    const cards = [card('a', REPLACED), card('b', REPLACED), card('c', REPLACED)];
    const dusk = serve(...cards);
    await openAgain([kept('a')], cards, show);
    expect(dusk.card('a')).toMatchObject({ status: 'open', resolvedAt: null, resolutionNote: null });
    expect(notices()).toEqual(['Back in Open | Pick a colour for a']);
    expect(opened.mock.calls).toEqual([['a']]);

    await openAgain([kept('b'), kept('c')], cards, show);
    expect([dusk.card('b').status, dusk.card('c').status]).toEqual(['open', 'open']);
    expect(notices()[0]).toBe('2 cards back in Open');
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('stay when something else happened to them since', async () => {
    const cards = [card('a', REPLACED), card('b', { ...REPLACED, resolutionNote: 'answered_in_t3' })];
    const dusk = serve(...cards);
    await openAgain([kept('a'), kept('b')], cards, show);
    expect(notices()).toEqual(['1 of 2 cards back in Open | The others have changed since, so they stay as they are.']);
    await openAgain([kept('b')], cards, show);
    expect(notices()[0]).toBe('Not taken back | Pick a colour for b | This card has changed since, so it stays as it is.');
    expect(dusk.card('b').status).toBe('done');
    expect(opened).not.toHaveBeenCalled();
  });

  it('are asked for again when nothing answers', async () => {
    const cards = [card('a', REPLACED)];
    const dusk = serve(...cards);
    dusk.trouble.push('down');
    await openAgain([kept('a')], cards, show);
    expect(notices()).toEqual(['Not taken back | Pick a colour for a | Dusk does not answer. | Try again']);
    await press();
    expect(dusk.card('a').status).toBe('open');
    expect(notices()).toEqual(['Back in Open | Pick a colour for a']);
  });
});

describe('a card that a reply is on its way to', () => {
  it('stays open until that is through, alone and among others', async () => {
    const dusk = serve(card('a'), card('b'), card('c'));
    const reply = send({ cardId: 'a', title: '', machine: 'Studio', ask: 'ask-a', text: 'Teal.', draft: '{}',
      request: { to: 'reply', message: 'Teal.', options: { expectedAskMessageId: 'ask-a' } } });
    await moveCards([card('a')], 'done', { show });
    expect(notices()).toEqual(['Your reply is still on its way | Pick a colour for a | This card stays open until it is through. Remove the reply to put the card away now.']);
    expect(dusk.asked).toEqual([]);

    const moved = vi.fn();
    await moveCards([card('a'), card('b'), card('c')], 'hidden', { show, onMoved: moved });
    expect(dusk.asked.map(({ ids }) => ids)).toEqual([['b', 'c']]);
    expect(moved).toHaveBeenCalledExactlyOnceWith(['b', 'c']);
    expect(notices()[0]).toBe('2 of 3 cards hidden | The rest stays open until your replies are through. | Undo');
    await press();
    expect(notices()[0]).toBe('2 cards back in Open');

    // One that stopped goes out only when the person says so.
    change(reply, (message) => ({ ...message, stopped: true }));
    await moveCards([card('a')], 'done', { show });
    expect(dusk.card('a').status).toBe('done');
    take(reply);
  });
});

describe('a card that the words of the person closed', () => {
  const closed = (id: string, words: string, resolutionNote = words) => ({ card: card(id), now: card(id, { status: 'done', resolvedAt: '2026-12-24T05:00:00.000Z', resolutionNote }), words });

  it('is told with those words, and Undo opens it again', async () => {
    const one = closed('a', 'accept on all');
    const dusk = serve(one.now);
    sayAnswered([one], show);
    expect(notices()).toEqual(['Your answer closed this card | Pick a colour for a | You wrote “accept on all”. | Undo']);
    await press();
    expect(dusk.card('a')).toMatchObject({ status: 'open', resolutionNote: null });
    expect(dusk.asked[0].entries).toEqual([{ id: 'a', status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
      expectedStatus: 'done', expectedSnoozedUntil: null, expectedResolutionNote: 'accept on all' }]);
    expect(opened).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('is told with those words also when the card keeps something else, as one about a sign-in does, and with the first of many', () => {
    sayAnswered([closed('a', 'I am **signed in**', 'operator_confirmed')], show);
    sayAnswered([closed('b', 'ja '.repeat(80))], show);
    sayAnswered([closed('c', 'Move the standup to Tuesday too.')], show);
    expect(notices()).toEqual([
      'Your answer closed this card | Pick a colour for c | You wrote “Move the standup to Tuesday too.” | Undo',
      `Your answer closed this card | Pick a colour for b | You wrote “${'ja '.repeat(46)}j…”. | Undo`,
      'Your answer closed this card | Pick a colour for a | You wrote “I am signed in”. | Undo',
    ]);
  });

  it('says so when something that was not sent is still in it', () => {
    sayAnswered([closed('a', 'accept on all')], show, true);
    expect(notices()).toEqual(['Your answer closed this card | Pick a colour for a | What you had begun to write is still there. | Undo']);
  });

  it('is told as a question when an agent asked it in the card that it works on, and Undo opens it there', async () => {
    const { now, words } = closed('ask', 'the blue one');
    const dusk = serve(card('due'), now);
    dusk.askIn.set('due', 'ask');
    const one = { card: { ...card('ask'), id: 'due' }, now, words };
    sayAnswered([one], show);
    expect(notices()).toEqual(['Your answer settled this question | Pick a colour for ask | You wrote “the blue one”. | Undo']);
    await press();
    expect(dusk.asked[0].entries).toMatchObject([{ id: 'ask', status: 'open', expectedStatus: 'done' }]);
    expect(notices()).toEqual(['Back in Open | Pick a colour for ask']);
    expect(shown.at(-1)?.cards.map(({ id, request }) => [id, request?.ask?.id])).toEqual([['due', 'ask']]);
    expect(opened).toHaveBeenCalledExactlyOnceWith('due');
    sayAnswered([one, closed('b', 'yes')], show);
    expect(notices()[0]).toBe('Your answers settled 2 questions | Undo');
  });

  it('opens the separate card on Undo when a newer ask stands in the due card or the due card is no longer open', async () => {
    const { now, words } = closed('ask-a', 'the blue one');
    const dusk = serve(card('due'), card('ask-b'), now);
    // Newer ask-b now stands in the due card, so reopening ask-a returns ask-a as a separate top-level card.
    dusk.askIn.set('due', 'ask-b');
    sayAnswered([{ card: { ...card('ask-a'), id: 'due' }, now, words }], show);
    await press();
    expect(dusk.card('ask-a').status).toBe('open');
    expect(opened).toHaveBeenCalledExactlyOnceWith('ask-a');
    expect(extractCardToastData(toast.toasts()[0].data)).toMatchObject({ cardId: 'ask-a', cardTitle: 'Pick a colour for ask-a' });

    // Same when the due card itself was closed or snoozed before Undo.
    opened.mockClear();
    const closedDue = card('due-2', { status: 'done', resolvedAt: '2026-12-24T05:00:00.000Z' });
    const ask2 = closed('ask-c', 'yes');
    serve(closedDue, ask2.now);
    sayAnswered([{ card: { ...card('ask-c'), id: 'due-2' }, now: ask2.now, words: ask2.words }], show);
    await press();
    expect(opened).toHaveBeenCalledExactlyOnceWith('ask-c');
  });

  it('uses a neutral notice with Undo when a reading closes a question or card without personal words', async () => {
    const readAsk = card('ask', { status: 'done', resolvedAt: '2026-12-24T05:00:00.000Z', resolutionNote: 'agent_wrote: The branch is merged.' });
    const dusk = serve(card('due'), readAsk);
    dusk.askIn.set('due', 'ask');
    sayAnswered([{ card: { ...card('ask'), id: 'due' }, now: readAsk, words: null }], show);
    expect(notices()).toEqual(['This question closed | Pick a colour for ask | The agent wrote “The branch is merged.” | Undo']);
    await press();
    expect(dusk.card('ask').status).toBe('open');
    expect(opened).toHaveBeenCalledExactlyOnceWith('due');

    const readCard = card('a', { status: 'done', resolvedAt: '2026-12-24T05:00:00.000Z', resolutionNote: 'no_operator_action_needed' });
    serve(readCard);
    sayAnswered([{ card: card('a'), now: readCard, words: null }], show);
    expect(notices()[0]).toBe('This card closed | Pick a colour for a | It needed nothing from you. | Undo');
    sayAnswered([{ card: { ...card('ask'), id: 'due' }, now: readAsk, words: null }, closed('b', 'yes')], show);
    expect(notices()[0]).toBe('2 questions closed | Undo');
  });

  it('comes back with the key Z too, together with others that closed at once', async () => {
    const both = [closed('a', 'yes to both'), closed('b', 'yes to both')];
    const dusk = serve(...both.map(({ now }) => now));
    sayAnswered(both, show);
    expect(notices()).toEqual(['Your answers closed 2 cards | Undo']);
    await pressZ();
    expect([dusk.card('a').status, dusk.card('b').status]).toEqual(['open', 'open']);
  });
});

describe('the key Z', () => {
  it('takes back one move after the other, the last one first, also once its notice is gone', async () => {
    const dusk = serve(card('a'), card('b'));
    await moveCards([card('a')], 'done', { show });
    await moveCards([card('b')], 'hidden', { show });
    const [b, a] = toast.toasts().map((one) => one.id);
    expect([takesBackNext(b), takesBackNext(a)]).toEqual([true, false]);
    toast.dismiss();
    await pressZ();
    expect([dusk.card('b').status, dusk.card('a').status]).toEqual(['open', 'done']);
    expect(takesBackNext(a)).toBe(true);
    await pressZ();
    expect(dusk.card('a').status).toBe('open');
    await pressZ();
    expect(notices()[0]).toBe('Nothing to undo');
  });

  it('knows when the move was made that it would take back', async () => {
    const dusk = serve(card('a'), card('b'));
    expect(lastMoveAt()).toBe(0);
    const first = Date.now();
    await moveCards([card('a')], 'done', { show });
    await vi.advanceTimersByTimeAsync(5_000);
    const second = Date.now();
    await moveCards([card('b')], 'done', { show });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(lastMoveAt()).toBe(second);
    await pressZ();
    expect([dusk.card('b').status, lastMoveAt()]).toEqual(['open', first]);
    await pressZ();
    expect(lastMoveAt()).toBe(0);
  });

  it('works away from the Inbox only while the notice shows', async () => {
    const dusk = serve(card('a'));
    const movedAt = Date.now();
    await moveCards([card('a')], 'done', { show });
    expect(lastMoveAt(false)).toBe(movedAt);
    const id = toast.toasts()[0].id;
    toast.dismiss(id);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([lastMoveAt(false), lastMoveAt(true)]).toEqual([0, movedAt]);
    expect(await pressZ(false)).toBe(false);
    expect(dusk.card('a').status).toBe('done');
    expect(await pressZ()).toBe(true);
    expect(dusk.card('a').status).toBe('open');
  });

  it('right after a move means that one, also while its answer is on the way', async () => {
    const dusk = serve(card('a'), card('b'));
    await moveCards([card('a')], 'done', { show });
    void moveCards([card('b')], 'done', { show });
    await pressZ();
    expect([dusk.card('a').status, dusk.card('b').status]).toEqual(['done', 'open']);
    // Nor does it reach for an earlier one when that move fails.
    dusk.trouble.push('down');
    void moveCards([dusk.card('b')], 'done', { show });
    await pressZ();
    expect(dusk.card('a').status).toBe('done');
    expect(notices()[0]).toBe('Not closed | Pick a colour for b | Dusk does not answer. | Try again');
  });

  it('passes over a move the server refuses to take back', async () => {
    const dusk = serve(card('a'), card('b'));
    await moveCards([card('a')], 'done', { show });
    await moveCards([card('b')], 'done', { show });
    dusk.trouble.push('down', [404, 'No matching cards found to restore']);
    await pressZ();
    expect(notices()[0]).toBe('Not taken back | Pick a colour for b | Dusk does not answer. | Try again');
    await pressZ();
    expect(notices()[0]).toBe('Not taken back | Pick a colour for b | No matching cards found to restore');
    await pressZ();
    expect(dusk.card('a').status).toBe('open');
  });

  it('keeps a move for later when a sign-in is missing', async () => {
    const dusk = serve(card('a'));
    await moveCards([card('a')], 'done', { show });
    dusk.trouble.push([401, 'Sign in again.']);
    await pressZ();
    expect(notices()).toEqual(['Not taken back | Pick a colour for a | Sign in again. | Try again']);
    await pressZ();
    expect(dusk.card('a').status).toBe('open');
  });

  it('sends two quick presses one after the other', async () => {
    const dusk = serve(card('a'), card('b'));
    await moveCards([card('a')], 'done', { show });
    await moveCards([card('b')], 'done', { show });
    takeBackLast(true);
    takeBackLast(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(dusk.asked.slice(2).map((one) => one.entries?.[0].id)).toEqual(['b', 'a']);
    expect([dusk.card('a').status, dusk.card('b').status]).toEqual(['open', 'open']);
  });
});

describe('the notices', () => {
  it('are as many as have room, so no old one comes back when the newer ones leave', async () => {
    serve(...many(4));
    const done = (...cards: number[]) => cards.map((n) => `Closed | Pick a colour for c${n} | Undo`);
    for (const one of many(4)) await moveCards([one], 'done', { show });
    expect(notices()).toEqual(done(3, 2, 1));
    // The window got lower.
    noticesWithRoom(1);
    expect(notices()).toEqual(done(3));
    await pressZ();
    await pressZ();
    expect(notices()).toEqual(['Back in Open | Pick a colour for c2']);
  });

  it('come to the front when they would tell the outcome behind others', async () => {
    const dusk = serve(card('a'));
    noticesWithRoom(1);
    await moveCards([card('a')], 'done', { show });
    toast('Reply sent');
    dusk.trouble.push('down');
    await pressZ();
    expect(notices()).toEqual(['Not taken back | Pick a colour for a | Dusk does not answer. | Try again', 'Reply sent']);
  });

  it('say the new priority and where it is remembered', async () => {
    const dusk = serve(card('a'));
    await prioritizeCard(card('a'), 'high', show);
    expect(dusk.asked).toMatchObject([{ path: '/api/cards/a/priority', priority: 'high', remember: true, expectedStatus: 'open' }]);
    expect(notices()).toEqual(['Priority is now high | Pick a colour for a | Remembered for this thread.']);
    dusk.trouble.push('down');
    await prioritizeCard(dusk.card('a'), 'low', show);
    expect(notices()[0]).toBe('Priority not changed | Pick a colour for a | Dusk does not answer. | Try again');
    await press();
    expect(notices()[0]).toBe('Priority is now low | Pick a colour for a | Remembered for this thread.');
    // Somebody else set the same meanwhile, and only for this card.
    const stale = dusk.card('a');
    vi.setSystemTime(Date.now() + 1_000);
    dusk.change('a', { priority: 'urgent' });
    await prioritizeCard(stale, 'urgent', show);
    expect(notices()[0]).toBe('Priority is now urgent | Pick a colour for a');
  });

  it('name the tracker and the group when a choice holds for later cards of due tasks', async () => {
    const due = card('d', { kind: 'tracker_triage', title: '25 tracker items due (19 overdue)', summary: 'OPS-1: Renew the certificate', threadId: null, sender: 'Plane', workspace: 'work', groupId: 'northwind' });
    const dusk = serve(due);
    await prioritizeCard(due, 'low', show);
    expect(notices()[0]).toBe('Priority is now low | OPS-1: Renew the certificate | Remembered for cards from Plane in Northwind.');
    await moveCards([dusk.card('d')], 'hidden', { show });
    expect(notices()[0]).toBe('Hidden | OPS-1: Renew the certificate | Always hide cards from Plane in Northwind | Undo');
    await accept();
    expect(dusk.asked.at(-1)).toMatchObject({ path: '/api/rules', ruleType: 'suppress', matchField: 'due_tasks', matchValue: 'Plane', workspace: null, groupId: 'northwind' });
    expect(notices()[0]).toBe('Hidden from now on | OPS-1: Renew the certificate | Later cards from Plane in Northwind go to Closed. The rule is in Settings. | Undo');
  });
});

describe('what a person does right after a new priority', () => {
  it('waits for it, and is not taken for a change that somebody else made', async () => {
    const dusk = serve(card('a'));
    void prioritizeCard(card('a'), 'high', show);
    void prioritizeCard(card('a'), 'low', show);
    await moveCards([card('a')], 'done', { show });
    expect(dusk.card('a')).toMatchObject({ priority: 'low', status: 'done' });
    expect(notices()).toEqual(['Closed | Pick a colour for a | Undo',
      ...['low', 'high'].map((priority) => `Priority is now ${priority} | Pick a colour for a | Remembered for this thread.`)]);
    await press();
    expect(dusk.card('a')).toMatchObject({ priority: 'low', status: 'open' });
  });

  it('goes on when the priority does not go through', async () => {
    const dusk = serve(card('a'), card('b'));
    dusk.trouble.push('down');
    void prioritizeCard(card('a'), 'high', show);
    await moveCards([card('a'), card('b')], 'done', { show });
    expect(['a', 'b'].map((id) => dusk.card(id).status)).toEqual(['done', 'done']);
    expect(notices()).toEqual(['2 cards closed | Undo', 'Priority not changed | Pick a colour for a | Dusk does not answer. | Try again']);
  });
});

describe('sayMoved for card-box words', () => {
  it('announces snooze/hide with Undo and Always hide offer, priority, and unchanged fallback', async () => {
    const due = card('d', { kind: 'tracker_triage', title: '2 tracker items due', summary: 'NOR-1: Fix login', threadId: null, sender: 'Linear', workspace: 'work', groupId: 'northwind', status: 'hidden', resolutionNote: 'hidden_by_operator' });
    const dusk = serve(due);
    const page = { workspaces: dusk.workspaces, rules: [], cards: [due] } as unknown as DashboardSnapshot;
    const back: CardStateSnapshot = {
      id: 'd', status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
      expectedStatus: 'hidden', expectedSnoozedUntil: null, expectedResolutionNote: 'hidden_by_operator',
    };

    sayMoved(due, { back, priority: 'high' }, page, show, 'An agent works on the rest.');
    expect(notices()[0]).toBe('Hidden | NOR-1: Fix login | Priority is now high. An agent works on the rest. | Always hide cards from Linear in Northwind | Undo');
    await press();
    expect(dusk.card('d').status).toBe('open');

    sayMoved(due, { back: null, priority: 'urgent' }, page, show, 'The tasks stay as they are in Linear.');
    expect(notices()[0]).toBe('Priority is now urgent | NOR-1: Fix login | The tasks stay as they are in Linear.');

    sayMoved(due, { back: null, priority: null }, page, show);
    expect(notices()[0]).toBe('This card stays here | NOR-1: Fix login | It has changed since, or the time you named is over.');

    // Finding 6: when an agent started on the rest but the card move no longer applied, keep the agent notice.
    sayMoved(due, { back: null, priority: null }, page, show, 'An agent works on the rest, on Laptop in Shop.');
    expect(notices()[0]).toBe('This card stays here | NOR-1: Fix login | It has changed since, or the time you named is over. An agent works on the rest, on Laptop in Shop.');

    // Finding 7: retry after Undo returns an open card while back.expectedStatus is snoozed — no stale Snoozed/Undo toast or Undo step.
    const reopened = card('r1', { kind: 'tracker_triage', title: '2 tracker items due', summary: 'NOR-1: Fix login', threadId: null, status: 'open', snoozedUntil: null });
    const staleBack: CardStateSnapshot = {
      id: 'r1', status: 'open', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
      expectedStatus: 'snoozed', expectedSnoozedUntil: '2026-12-28T09:00:00.000Z', expectedResolutionNote: null,
    };
    const beforeCount = toast.toasts().length;
    sayMoved(reopened, { back: staleBack, priority: null }, page, show);
    expect(toast.toasts().length).toBe(beforeCount);
    expect(takesBackNext(toast.toasts()[0]?.id ?? '')).toBe(false);

    // If an agent also started on the rest during that retry, surface the agent line without a stale Undo action.
    sayMoved(reopened, { back: staleBack, priority: null }, page, show, 'An agent works on the rest, on Laptop in Shop.');
    expect(notices()[0]).toBe('This card stays as you left it | NOR-1: Fix login | An agent works on the rest, on Laptop in Shop.');
  });
});

describe('Close on a row with the questions of one day', () => {
  const items = ['Which colour?', 'Which size?', 'Print it?'].map((ask) => ({ ask, defaultAction: '', reversible: false, deadlinePkt: null })) as unknown as InboxCard['items'];
  const closed = (server: ReturnType<typeof serve>) => Object.keys((server.card('c').metadata.answeredDecisions as { items: object } | undefined)?.items ?? {});

  it('recognises Done only on the row closed here, including the moment the next row opens', async () => {
    const server = serve(card('c', { items }));
    const atShow = vi.fn();
    await closeQuestions(server.card('c'), [1, 2], { show: () => atShow(closedRowHere(server.card('c'), [1, 2])) });
    expect(atShow).toHaveBeenCalledWith(true);
    expect(closedRowHere(server.card('c'), [0])).toBe(false);
    expect(closedRowHere({ ...server.card('c'), askMessageId: 'another' }, [1, 2])).toBe(false);
    takeBackLast(true);
    await vi.waitFor(() => expect(closedRowHere(server.card('c'), [1, 2])).toBe(false));
  });

  it('closes these questions and not the card, and Z opens them again, on their row', async () => {
    const server = serve(card('c', { items }));
    const opened = vi.fn();
    openCardsWith(opened);
    await closeQuestions(server.card('c'), [1, 2], { show, also: 'Your text stays.' });
    expect([server.card('c').status, closed(server)]).toEqual(['open', ['1', '2']]);
    expect(notices()[0]).toMatch(/^2 questions closed \| .*Your text stays\. \| Undo$/);
    takeBackLast(true);
    await vi.waitFor(() => expect(closed(server)).toEqual([]));
    await vi.waitFor(() => expect(notices()[0]).toMatch(/^Open again/));
    expect(opened).toHaveBeenCalledWith('c', 1);
  });

  it('knows that it went through although the answer got lost, and closes nothing that changed meanwhile', async () => {
    const server = serve(card('c', { items }));
    const seen = server.card('c');
    server.trouble.push('lost');
    await closeQuestions(seen, [1], { show });
    expect(notices()[0]).toMatch(/^Question not closed .*Try again$/);
    await press();
    expect(notices()[0]).toMatch(/^Question closed .*Undo$/);
    await closeQuestions(seen, [1, 2], { show });
    expect([notices()[0], closed(server)]).toEqual([expect.stringMatching(/^This card has just changed/), ['1']]);
  });

  it('waits for what the person wrote there, and not for what they wrote on another row', async () => {
    const server = serve(card('c', { items }));
    const message = (questions: number[]) => send({ cardId: 'c', title: 'c', machine: null, ask: 'x', text: 'Red', draft: '{}', questions, request: { to: 'reply', message: 'Red', options: { expectedAskMessageId: null } } });
    const [here, there] = [message([1]), message([0])];
    await closeQuestions(server.card('c'), [1], { show });
    expect([notices()[0], closed(server)]).toEqual([expect.stringMatching(/^Your reply is still on its way/), []]);
    take(here);
    await closeQuestions(server.card('c'), [1], { show });
    expect(closed(server)).toEqual(['1']);
    take(there);
  });
});
