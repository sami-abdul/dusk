import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboxCard } from '@/lib/types';

// The web suite runs under Node with no DOM. The hooks run on a React root with no host
// children, the way the onboarding harness does it, and session storage is a plain map that
// outlives a "reload" (vi.resetModules), as the browser's does.

const t3Id = (name: string, length = 388) => {
  let id = `native-item:msg_${name}%3Atext%3A0`;
  while (id.length < length) id += '%3Ap'.slice(0, length - id.length);
  return id;
};

const askA = t3Id('ask-a');
const askB = t3Id('ask-b');
const requestId = `req-${t3Id('first-try', 120)}`;
const text = 'Make the summary shorter.';

function installSessionStorage() {
  const entries = new Map<string, string>();
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {},
    sessionStorage: {
      get length() {
        return entries.size;
      },
      key: (i: number) => [...entries.keys()][i] ?? null,
      getItem: (k: string) => entries.get(k) ?? null,
      setItem: (k: string, v: string) => void entries.set(k, v),
      removeItem: (k: string) => void entries.delete(k),
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  });
  return entries;
}

function card(id: string, askMessageId: string): InboxCard {
  return {
    id,
    fingerprint: `fp-${id}`,
    kind: 'decision',
    workspace: 'ws-alpha',
    priority: 'normal',
    basePriority: 'normal',
    score: 50,
    status: 'open',
    title: 'Alpha: pick a banner colour',
    summary: 'Pick red or blue for the synthetic banner.',
    body: 'NEEDS YOU',
    recommendedDefault: null,
    defaultDeadlinePkt: null,
    dueAt: null,
    askMessageId,
    reversibleDefault: false,
    items: [],
    threadId: `th-${id}`,
    threadTitle: 'Alpha',
    threadLink: `t3-thread://v2/local/th-${id}`,
    sourceRef: `t3:th-${id}`,
    sender: 'Alpha',
    channel: 'T3 Thread',
    buriedTurns: 0,
    askCreatedAt: '2026-12-20T02:00:00.000Z',
    snoozedUntil: null,
    resolvedAt: null,
    resolutionNote: null,
    appliedRuleIds: [],
  } as unknown as InboxCard;
}

/** A first reply to card-1 under ask A that T3 did not confirm, as the hook stores it. */
function seedUnconfirmed(entries: Map<string, string>) {
  entries.set(
    'ci.unconfirmed.card-1',
    JSON.stringify({
      selections: [],
      note: text,
      lane: null,
      attachments: [],
      expectedAskMessageId: askA,
      clientRequestId: requestId,
      startedAt: Date.parse('2026-12-20T02:05:00.000Z'),
      outgoing: text,
      needle: text,
      preSendMessageIds: [],
      checked: 'missing',
    })
  );
}

/** Loads React and the hooks fresh, as a page load does, and mounts the Inbox's detail pane. */
async function loadPage() {
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { useCardReply } = await import('@/components/composer/useCardReply');
  const { useDecisionDraft } = await import('@/components/decision/useDecisionDraft');
  const { api, ApiError } = await import('@/lib/api');
  type Reply = ReturnType<typeof useCardReply>;
  type Decision = ReturnType<typeof useDecisionDraft>;
  const seen: { reply?: Reply; decision?: Decision } = {};
  function Detail({ c }: { c: InboxCard }) {
    const decision = useDecisionDraft(c);
    const reply = useCardReply({ card: c, decision, onSnapshot: () => {} });
    seen.reply = reply;
    seen.decision = decision;
    return null;
  }
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: new EventTarget(),
    addEventListener() {},
  } as unknown as HTMLElement);
  // CardDetail is keyed by card ID, so another card is a fresh mount of the hooks.
  const show = (c: InboxCard) =>
    React.act(async () => root.render(React.createElement(Detail, { key: c.id, c })));
  const close = () => React.act(async () => root.unmount());
  return { React, api, ApiError, seen, show, close };
}

/** Retry the reply on card-1, get the question, press Go back. */
async function retryThenGoBack(page: Awaited<ReturnType<typeof loadPage>>) {
  vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
  const question = new page.ApiError('Something happened in this thread after this draft.', 409);
  question.laterActivity = { reason: 'user', messageId: t3Id('later'), excerpt: 'Any news?', at: null };
  vi.spyOn(page.api, 'replyCard').mockRejectedValue(question);
  vi.spyOn(page.api, 'getSnapshot').mockResolvedValue({ cards: [] } as never);
  await page.React.act(async () => {
    await page.seen.reply!.retryUnconfirmed();
  });
  expect(page.seen.reply!.laterAsk?.activity.messageId).toBe(t3Id('later'));
  await page.React.act(async () => page.seen.reply!.dismissLaterAsk());
  expect(page.seen.reply!.laterAsk).toBeNull();
  expect(page.seen.reply!.unconfirmed?.clientRequestId).toBe(requestId);
  expect(page.seen.decision!.draft.note).toBe('');
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('Go back on a retried reply, kept on the reply itself', () => {
  it('puts the text back when the newer ask arrives after another card was opened', async () => {
    const entries = installSessionStorage();
    seedUnconfirmed(entries);
    const page = await loadPage();
    await page.show(card('card-1', askA));
    await retryThenGoBack(page);

    await page.show(card('card-2', t3Id('ask-other')));
    await page.show(card('card-1', askA));
    expect(page.seen.reply!.unconfirmed?.clientRequestId).toBe(requestId);

    await page.show(card('card-1', askB));
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.decision!.draft.note).toBe(text);
    // That change of ask was its one survival: the text is not marked to carry again.
    expect(page.seen.decision!.draft.carryNote).toBeUndefined();
    await page.close();
  });

  it('puts the text back when the newer ask arrives after a reload', async () => {
    const entries = installSessionStorage();
    seedUnconfirmed(entries);
    const first = await loadPage();
    await first.show(card('card-1', askA));
    await retryThenGoBack(first);
    await first.close();

    vi.resetModules();
    const page = await loadPage();
    await page.show(card('card-1', askA));
    expect(page.seen.reply!.unconfirmed?.clientRequestId).toBe(requestId);

    await page.show(card('card-1', askB));
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.decision!.draft.note).toBe(text);
    expect(page.seen.decision!.draft.carryNote).toBeUndefined();
    await page.close();
  });
});
