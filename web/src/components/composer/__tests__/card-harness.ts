import { vi } from 'vitest';
import type { InboxCard } from '@/lib/types';

// The web suite runs under Node with no DOM. The hooks run on a React root with no host
// children, the way the onboarding harness does it, and the browser's storage is a plain map that
// outlives a "reload" (vi.resetModules), as the browser's does. A second `loadPage` after
// `vi.resetModules` is a second window, which hears of a change by a `storage` event.

export const t3Id = (name: string, length = 388) => {
  let id = `native-item:msg_${name}%3Atext%3A0`;
  while (id.length < length) id += '%3Ap'.slice(0, length - id.length);
  return id;
};

function storage(told: (key: string) => void = () => {}) {
  const entries = new Map<string, string>();
  return {
    entries,
    get length() {
      return entries.size;
    },
    key: (i: number) => [...entries.keys()][i] ?? null,
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => { entries.set(k, v); told(k); },
    removeItem: (k: string) => { entries.delete(k); told(k); },
  };
}

/** What the tests see of the browser: what every window has, and what this one keeps for itself. */
export function installSessionStorage() {
  const events = new EventTarget();
  const sessionStorage = storage();
  const localStorage = storage((key) => events.dispatchEvent(Object.assign(new Event('storage'), { key })));
  vi.stubGlobal('window', {
    HTMLIFrameElement: class {},
    sessionStorage,
    localStorage,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    setTimeout,
    clearTimeout,
  });
  return { shared: localStorage.entries, own: sessionStorage.entries };
}

export function card(id: string, askMessageId: string, items: InboxCard['items'] = []): InboxCard {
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
    items,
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
    metadata: {},
  } as unknown as InboxCard;
}

/** Loads React and the hooks fresh, as a page load does, and mounts the Inbox's detail pane. */
export async function loadPage({ lanes = false } = {}) {
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { useCardReply } = await import('@/components/composer/useCardReply');
  const { useAnswersOnTheirWay, useOutbox } = await import('@/components/composer/useOutbox');
  const { useDecisionDraft } = await import('@/components/decision/useDecisionDraft');
  const { change, outgoing } = await import('@/lib/outgoing');
  type Reply = ReturnType<typeof useCardReply>;
  type Decision = ReturnType<typeof useDecisionDraft>;
  const seen: { reply?: Reply; decision?: Decision; edit?: (id: string) => void } = {};
  function Detail({ c }: { c: InboxCard }) {
    const decision = useDecisionDraft(useAnswersOnTheirWay(c));
    const { send, edit } = useOutbox(c, decision);
    const reply = useCardReply({ card: c, decision, send, lanes });
    Object.assign(seen, { reply, decision, edit: (id: string) => edit(id, reply) });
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
  return { React, seen, show, close, outgoing, change };
}
