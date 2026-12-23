import { afterEach, describe, expect, it, vi } from 'vitest';
import { card, installSessionStorage, loadPage, t3Id } from './card-harness';

const askA = t3Id('ask-a');
const askB = t3Id('ask-b');
const items = [{ ask: 'Red or blue for the banner?', defaultAction: 'Blue', reversible: true, deadlinePkt: null }];
const cardA = () => card('card-1', askA, items);
const cardB = () => card('card-1', askB, items);
const other = () => card('card-2', t3Id('ask-other'));

type Page = Awaited<ReturnType<typeof loadPage>>;
const act = (page: Page, fn: () => unknown) => page.React.act(async () => void (await fn()));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('typed text survives a newer ask', () => {
  it('keeps text typed with no question involved, and still clears answers and lane', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await act(page, () => page.seen.decision!.setChoice(0, 'approve'));
    await act(page, () => page.seen.reply!.setLane('max'));
    await act(page, () => page.seen.reply!.setNote('Blue, and make it bold.'));
    expect(page.seen.reply!.textFromEarlierAsk).toBe(false);

    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    expect(page.seen.decision!.draft.rows).toEqual({});
    expect(page.seen.reply!.lane).toBeNull();
    await page.close();
  });

  it('keeps text typed while the first reply was in flight', async () => {
    installSessionStorage();
    const page = await loadPage();
    let land!: (value: unknown) => void;
    const reply = vi.spyOn(page.api, 'replyCard').mockReturnValue(new Promise((resolve) => (land = resolve)) as never);
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('First reply.'));
    let sent!: Promise<boolean>;
    await act(page, () => {
      sent = page.seen.reply!.submit();
    });
    await act(page, () => page.seen.reply!.setNote('A second thought.'));
    await page.show(cardB());
    await act(page, async () => {
      land({ snapshot: { cards: [] }, keptOpen: false });
      await sent;
    });
    expect(reply).toHaveBeenCalledTimes(1);
    expect(page.seen.reply!.note).toBe('A second thought.');
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    await page.close();
  });

  it('keeps text when the ask changed while another card was open', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('Blue, and make it bold.'));
    await page.show(other());
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    await page.close();
  });

  it('keeps text when the ask changed during a reload', async () => {
    installSessionStorage();
    const first = await loadPage();
    await first.show(cardA());
    await act(first, () => first.seen.reply!.setNote('Blue, and make it bold.'));
    await first.close();

    vi.resetModules();
    const page = await loadPage();
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    await page.close();
  });

  const keptReply = {
    selections: [],
    note: 'Make the summary shorter.',
    lane: null,
    attachments: [],
    expectedAskMessageId: askA,
    clientRequestId: `req-${t3Id('first-try', 120)}`,
    startedAt: Date.parse('2026-12-20T02:05:00.000Z'),
    outgoing: 'Make the summary shorter.',
    needle: 'Make the summary shorter.',
    preSendMessageIds: [],
    checked: 'missing',
    wentBack: true,
  };

  it('puts back a reply kept by Go back whose ask changed while the card was closed, and sends nothing', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    const page = await loadPage();
    const reply = vi.spyOn(page.api, 'replyCard');
    const read = vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
    await page.show(cardB());
    expect(read).toHaveBeenCalledTimes(1);
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    expect(reply).not.toHaveBeenCalled();
    await page.close();
  });

  it('does not put back a kept reply whose first attempt reached the thread late', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    const page = await loadPage();
    vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({
      messages: [
        {
          id: t3Id('landed'),
          role: 'user',
          createdBy: 'user',
          text: 'Make the summary shorter.',
          createdAt: '2026-12-20T02:06:00.000Z',
          dispatchedCardId: 'card-1',
          dispatchedRequestId: keptReply.clientRequestId,
        },
      ],
    } as never);
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('');
    await page.close();
  });

  it('puts back a kept reply on the next open when the thread could not be read', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    const page = await loadPage();
    const read = vi.spyOn(page.api, 'getThreadMessages').mockRejectedValueOnce(new Error('offline'));
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('');
    read.mockResolvedValue({ messages: [] } as never);
    await page.show(other());
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    await page.close();
  });

  it('keeps a kept reply stored when the card closes during the thread read', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    const page = await loadPage();
    let answer!: (value: unknown) => void;
    const read = vi.spyOn(page.api, 'getThreadMessages').mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never);
    await page.show(cardB());
    await page.show(other());
    await act(page, () => answer({ messages: [] }));
    read.mockResolvedValue({ messages: [] } as never);
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    await page.close();
  });

  it('keeps a kept reply stored through a reload during the thread read', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    const first = await loadPage();
    vi.spyOn(first.api, 'getThreadMessages').mockReturnValue(new Promise(() => {}) as never);
    await first.show(cardB());
    await first.close();

    vi.resetModules();
    const page = await loadPage();
    vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    await page.close();
  });

  it('waits for an empty composer before putting a kept reply back', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    entries.set('ci.draft.card-1', JSON.stringify({ askMessageId: askB, rows: {}, reopened: [], note: 'Typed under the newer ask.' }));
    const page = await loadPage();
    vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Typed under the newer ask.');
    await act(page, () => page.seen.reply!.setNote(''));
    await page.show(other());
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    await page.close();
  });

  it('does not bring back a reply sent while its card was closed', async () => {
    installSessionStorage();
    const page = await loadPage();
    let land!: (value: unknown) => void;
    vi.spyOn(page.api, 'replyCard').mockReturnValue(new Promise((resolve) => (land = resolve)) as never);
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('First reply.'));
    let sent!: Promise<boolean>;
    await act(page, () => {
      sent = page.seen.reply!.submit();
    });
    await page.show(other());
    await act(page, async () => {
      land({ snapshot: { cards: [] }, keptOpen: false });
      await sent;
    });
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('');
    await page.close();
  });

  const landedCopy = {
    id: t3Id('landed'),
    role: 'user',
    createdBy: 'user',
    text: 'Make the summary shorter.',
    createdAt: '2026-12-20T02:06:00.000Z',
    dispatchedCardId: 'card-1',
    dispatchedRequestId: keptReply.clientRequestId,
  };
  const timedOut = { ...keptReply, wentBack: undefined, checked: 'not_yet' };

  it('takes a timed-out reply out of the composer at a newer ask when the thread shows it landed', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(timedOut));
    entries.set('ci.draft.card-1', JSON.stringify({ askMessageId: askA, rows: {}, reopened: [], note: 'Make the summary shorter.' }));
    const page = await loadPage();
    vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [landedCopy] } as never);
    await page.show(cardA());
    expect(page.seen.reply!.unconfirmed?.clientRequestId).toBe(keptReply.clientRequestId);
    await page.show(cardB());
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.reply!.note).toBe('');
    await page.close();
  });

  it('keeps a timed-out reply in the composer at a newer ask when the thread shows it did not land', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(timedOut));
    entries.set('ci.draft.card-1', JSON.stringify({ askMessageId: askA, rows: {}, reopened: [], note: 'Make the summary shorter.' }));
    const page = await loadPage();
    vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
    await page.show(cardA());
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    await page.close();
  });

  it('clears a sent reply from a copy of the card opened while it was in flight', async () => {
    installSessionStorage();
    const page = await loadPage();
    let land!: (value: unknown) => void;
    vi.spyOn(page.api, 'replyCard').mockReturnValue(new Promise((resolve) => (land = resolve)) as never);
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('First reply.'));
    let sent!: Promise<boolean>;
    await act(page, () => {
      sent = page.seen.reply!.submit();
    });
    await page.show(other());
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('First reply.');
    await act(page, async () => {
      land({ snapshot: { cards: [] }, keptOpen: false });
      await sent;
    });
    expect(page.seen.reply!.note).toBe('');
    await page.close();
  });

  it('looks at a kept reply when the card opens, not on every update', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    entries.set('ci.draft.card-1', JSON.stringify({ askMessageId: askB, rows: {}, reopened: [], note: 'Typed under the newer ask.' }));
    const page = await loadPage();
    const read = vi.spyOn(page.api, 'getThreadMessages').mockResolvedValue({ messages: [] } as never);
    await page.show(cardB());
    await act(page, () => page.seen.reply!.setNote(''));
    await page.show({ ...cardB(), summary: 'The same ask, a newer snapshot.' });
    expect(page.seen.reply!.note).toBe('');
    expect(read).not.toHaveBeenCalled();
    await page.show(other());
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    await page.close();
  });

  it('puts a kept reply back when the card opens again while an earlier read is still out', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(keptReply));
    const page = await loadPage();
    const read = vi.spyOn(page.api, 'getThreadMessages').mockReturnValueOnce(new Promise(() => {}) as never);
    await page.show(cardB());
    await page.show(other());
    read.mockResolvedValue({ messages: [] } as never);
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    await page.close();
  });

  it('clears a reply that went through after the ask moved, and keeps what was typed after it', async () => {
    installSessionStorage();
    const page = await loadPage();
    let land!: (value: unknown) => void;
    vi.spyOn(page.api, 'replyCard').mockReturnValue(new Promise((resolve) => (land = resolve)) as never);
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('First reply.'));
    let sent!: Promise<boolean>;
    await act(page, () => {
      sent = page.seen.reply!.submit();
    });
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('First reply.');
    await act(page, async () => {
      land({ snapshot: { cards: [] }, keptOpen: false });
      await sent;
    });
    expect(page.seen.reply!.note).toBe('');
    await page.close();
  });

  it('checks kept text against the question shown with the newer ask', async () => {
    installSessionStorage();
    const page = await loadPage();
    const withQuestion = (hash: string) => ({
      ...cardB(),
      metadata: { t3RuntimeRequest: { kind: 'user_input_request', questionsHash: hash } },
    });
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('Blue, and make it bold.'));
    await page.show(withQuestion('questions-1'));
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    expect(page.seen.reply!.nativeQuestionChanged).toBe(false);
    await page.show(withQuestion('questions-2'));
    expect(page.seen.reply!.nativeQuestionChanged).toBe(true);
    await page.close();
  });

  it('still blocks a question that arrived after the text was kept, when the card opens again', async () => {
    installSessionStorage();
    const page = await loadPage();
    const withQuestion = { ...cardB(), metadata: { t3RuntimeRequest: { kind: 'user_input_request', questionsHash: 'questions-1' } } };
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('Blue, and make it bold.'));
    await page.show(cardB());
    await page.show(withQuestion);
    expect(page.seen.reply!.nativeQuestionChanged).toBe(true);
    await page.show(other());
    await page.show(withQuestion);
    expect(page.seen.reply!.nativeQuestionChanged).toBe(true);
    await page.close();
  });
});

describe('the line that says the ask changed', () => {
  async function keptText() {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('Blue, and make it bold.'));
    await page.show(cardB());
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    return page;
  }

  it('stays when text is added to it by something other than the person editing', async () => {
    const page = await keptText();
    await act(page, () => page.seen.reply!.setNote('Blue, and make it bold.\nThe answer.', { keepAskChanged: true }));
    expect(page.seen.reply!.textFromEarlierAsk).toBe(true);
    await page.close();
  });

  it('goes when the person edits the text', async () => {
    const page = await keptText();
    await act(page, () => page.seen.reply!.setNote('Red, and make it bold.'));
    expect(page.seen.reply!.textFromEarlierAsk).toBe(false);
    expect(page.seen.reply!.note).toBe('Red, and make it bold.');
    await page.close();
  });

  it('goes when the person clears the text', async () => {
    const page = await keptText();
    await act(page, () => page.seen.reply!.setNote(''));
    expect(page.seen.reply!.textFromEarlierAsk).toBe(false);
    await page.close();
  });

  it('goes when the person sends the text, which goes to the newer ask as shown', async () => {
    const page = await keptText();
    const reply = vi.spyOn(page.api, 'replyCard').mockResolvedValue({ snapshot: { cards: [] }, keptOpen: false } as never);
    await act(page, () => page.seen.reply!.submit());
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][1]).toBe('Blue, and make it bold.');
    expect(reply.mock.calls[0][2]).toMatchObject({ expectedAskMessageId: askB });
    expect(page.seen.reply!.note).toBe('');
    expect(page.seen.reply!.textFromEarlierAsk).toBe(false);
    await page.close();
  });
});
