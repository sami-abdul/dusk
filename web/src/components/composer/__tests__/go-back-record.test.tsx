import { afterEach, describe, expect, it, vi } from 'vitest';
import { card, installSessionStorage, loadPage, t3Id } from './card-harness';

const askA = t3Id('ask-a');
const askB = t3Id('ask-b');
const requestId = `req-${t3Id('first-try', 120)}`;
const text = 'Make the summary shorter.';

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
    // The text was written for the older ask, so the composer says so.
    expect(page.seen.decision!.draft.askChanged).toBe('reply');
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
    vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
    await page.show(card('card-1', askA));
    expect(page.seen.reply!.unconfirmed?.clientRequestId).toBe(requestId);

    await page.show(card('card-1', askB));
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.decision!.draft.note).toBe(text);
    expect(page.seen.decision!.draft.askChanged).toBe('reply');
    await page.close();
  });
});
