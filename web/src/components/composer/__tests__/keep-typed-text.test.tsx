import { afterEach, describe, expect, it, vi } from 'vitest';
import { card, installSessionStorage, loadPage, t3Id } from './card-harness';

const askA = t3Id('ask-a');
const askB = t3Id('ask-b');
const items = [{ ask: 'Red or blue for the banner?', defaultAction: 'Blue', reversible: true, deadlinePkt: null }];
const cardA = () => card('card-1', askA, items);
const cardB = () => card('card-1', askB, items);
const other = () => card('card-2', t3Id('ask-other'));

const timedOut = {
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
};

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
    expect(page.seen.reply!.askChangedLine).toBeNull();

    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    expect(page.seen.reply!.askChangedLine).toBe('text');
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
    expect(page.seen.reply!.askChangedLine).toBe('text');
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
    expect(page.seen.reply!.askChangedLine).toBe('text');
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
    expect(page.seen.reply!.askChangedLine).toBe('text');
    await page.close();
  });


  it('puts an unconfirmed reply dropped while the card was closed into the empty composer, with the stronger line', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(timedOut));
    const page = await loadPage();
    const read = vi.spyOn(page.api, 'getThreadMessages');
    const reply = vi.spyOn(page.api, 'replyCard');
    await page.show(cardB());
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    expect(page.seen.reply!.askChangedLine).toBe('reply');
    expect(read).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    await page.close();
  });

  it('marks an unconfirmed reply whose text is still in the composer when a newer ask arrives', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(timedOut));
    entries.set('ci.draft.card-1', JSON.stringify({ askMessageId: askA, rows: {}, reopened: [], note: 'Make the summary shorter.' }));
    const page = await loadPage();
    await page.show(cardA());
    expect(page.seen.reply!.unconfirmed?.clientRequestId).toBe(timedOut.clientRequestId);
    await page.show(cardB());
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    expect(page.seen.reply!.askChangedLine).toBe('reply');
    await page.close();
  });

  it('leaves newer text alone, with the normal line, when an unconfirmed reply is dropped', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(timedOut));
    entries.set('ci.draft.card-1', JSON.stringify({ askMessageId: askA, rows: {}, reopened: [], note: 'Something newer.' }));
    const page = await loadPage();
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Something newer.');
    expect(page.seen.reply!.askChangedLine).toBe('text');
    await page.close();
  });

  it('puts the text back with the stronger line when only the question changed', async () => {
    const withQuestion = (hash: string) => ({
      ...cardA(),
      metadata: { t3RuntimeRequest: { kind: 'user_input_request', questionsHash: hash } },
    });
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify({ ...timedOut, expectedQuestionsHash: 'questions-1' }));
    const page = await loadPage();
    await page.show(withQuestion('questions-1'));
    expect(page.seen.reply!.unconfirmed).not.toBeNull();
    await page.show(withQuestion('questions-2'));
    expect(page.seen.reply!.unconfirmed).toBeNull();
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    expect(page.seen.reply!.askChangedLine).toBe('reply');
    // The text was written for the earlier question, so the question notice still blocks the send.
    expect(page.seen.reply!.nativeQuestionChanged).toBe(true);
    await page.close();
  });

  const queued = {
    kind: 'reply' as const,
    text: 'Make the summary shorter.',
    outgoingText: 'Make the summary shorter.',
    expectedAskMessageId: askA,
    markDone: false,
    lane: null,
    attachments: [],
    clientRequestId: `req-${t3Id('queued', 120)}`,
  };

  it('keeps a queued reply that timed out after the ask moved, without a record that would bring it back', async () => {
    const entries = installSessionStorage();
    const page = await loadPage();
    await page.show(cardB());
    await act(page, () => page.seen.reply!.recordUnconfirmedFromQueue(queued, Date.parse('2026-12-20T02:05:00.000Z')));
    expect(page.seen.reply!.note).toBe('Make the summary shorter.');
    expect(page.seen.reply!.askChangedLine).toBe('reply');
    expect(entries.has('ci.unconfirmed.card-1')).toBe(false);
    await act(page, () => page.seen.reply!.setNote(''));
    await page.show(other());
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('');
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

  it('keeps text that starts the same once edited, when the first reply is confirmed after the ask moved', async () => {
    installSessionStorage();
    const page = await loadPage();
    let land!: (value: unknown) => void;
    vi.spyOn(page.api, 'replyCard').mockReturnValue(new Promise((resolve) => (land = resolve)) as never);
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('Yes'));
    let sent!: Promise<boolean>;
    await act(page, () => {
      sent = page.seen.reply!.submit();
    });
    await page.show(cardB());
    await act(page, () => page.seen.reply!.setNote('Yes '));
    await act(page, async () => {
      land({ snapshot: { cards: [] }, keptOpen: false });
      await sent;
    });
    expect(page.seen.reply!.note).toBe('Yes ');
    await page.close();
  });

  it('leaves another open copy and the stored draft alone when one copy sends', async () => {
    const entries = installSessionStorage();
    const first = await loadPage();
    let land!: (value: unknown) => void;
    vi.spyOn(first.api, 'replyCard').mockReturnValue(new Promise((resolve) => (land = resolve)) as never);
    await first.show(cardA());
    await act(first, () => first.seen.reply!.setNote('Yes'));
    const second = await loadPage();
    await second.show(cardA());
    expect(second.seen.reply!.note).toBe('Yes');
    let sent!: Promise<boolean>;
    await act(first, () => {
      sent = first.seen.reply!.submit();
    });
    await first.show(cardB());
    await act(first, () => first.seen.reply!.setNote('No, red after all.'));
    await act(first, async () => {
      land({ snapshot: { cards: [] }, keptOpen: false });
      await sent;
    });
    expect(first.seen.reply!.note).toBe('No, red after all.');
    expect(second.seen.reply!.note).toBe('Yes');
    expect(JSON.parse(entries.get('ci.draft.card-1')!).note).toBe('No, red after all.');
    await first.close();
    await second.close();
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
    expect(page.seen.reply!.askChangedLine).toBe('text');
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
    expect(page.seen.reply!.askChangedLine).toBe('text');
    return page;
  }

  it('stays when text is added to it by something other than the person editing', async () => {
    const page = await keptText();
    await act(page, () => page.seen.reply!.setNote('Blue, and make it bold.\nThe answer.', { keepAskChanged: true }));
    expect(page.seen.reply!.askChangedLine).toBe('text');
    await page.close();
  });

  it('goes for the stronger line too when the person edits the text', async () => {
    const entries = installSessionStorage();
    entries.set('ci.unconfirmed.card-1', JSON.stringify(timedOut));
    const page = await loadPage();
    await page.show(cardB());
    expect(page.seen.reply!.askChangedLine).toBe('reply');
    await act(page, () => page.seen.reply!.setNote('Make the summary much shorter.'));
    expect(page.seen.reply!.askChangedLine).toBeNull();
    await page.close();
  });

  it('goes when the person edits the text', async () => {
    const page = await keptText();
    await act(page, () => page.seen.reply!.setNote('Red, and make it bold.'));
    expect(page.seen.reply!.askChangedLine).toBeNull();
    expect(page.seen.reply!.note).toBe('Red, and make it bold.');
    await page.close();
  });

  it('goes when the person clears the text', async () => {
    const page = await keptText();
    await act(page, () => page.seen.reply!.setNote(''));
    expect(page.seen.reply!.askChangedLine).toBeNull();
    await page.close();
  });

  it('goes when the person sends the text, which goes to the newer ask as shown', async () => {
    const page = await keptText();
    const reply = vi.spyOn(page.api, 'replyCard').mockResolvedValue({ snapshot: { cards: [] }, keptOpen: false } as never);
    // The newer ask came in the moment before the press, so that one was for the ask before it.
    await act(page, () => page.seen.reply!.submit());
    expect(reply).not.toHaveBeenCalled();
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_600);
    await act(page, () => page.seen.reply!.submit());
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0][1]).toBe('Blue, and make it bold.');
    expect(reply.mock.calls[0][2]).toMatchObject({ expectedAskMessageId: askB });
    expect(page.seen.reply!.note).toBe('');
    expect(page.seen.reply!.askChangedLine).toBeNull();
    await page.close();
  });
});

describe('dictated words that come after the person left the card or the agent asked again', () => {
  const arrive = async (page: Page, askMessageId: string, words: string, question?: string | null) => {
    const { appendVoiceTranscriptToStoredCardDraft } = await import('@/lib/draft-store');
    await act(page, () => appendVoiceTranscriptToStoredCardDraft('card-1', askMessageId, words, undefined, question));
  };

  it('join the text of the card that is open again, and the next letter does not write over them', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await act(page, () => page.seen.reply!.setNote('Blue,'));
    await page.show(other());
    await page.show(cardA());
    await arrive(page, askA, 'and make it bold');
    expect(page.seen.reply!.note).toBe('Blue, and make it bold');
    expect(page.seen.reply!.askChangedLine).toBeNull();
    await act(page, () => page.seen.reply!.setNote(`${page.seen.reply!.note}.`));
    await page.show(other());
    await page.show(cardA());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    await page.close();
  });

  it.each([['', 'Blue, and make it bold.'], ['Which size?', 'Which size? Blue, and make it bold.']])(
    'stay with the newer ask beside %j, marked, and leave its choices alone', async (typed, both) => {
      installSessionStorage();
      const page = await loadPage();
      await page.show(cardB());
      if (typed) {
        await act(page, () => page.seen.reply!.setNote(typed));
        await act(page, () => page.seen.decision!.setChoice(0, 'approve'));
      }
      await arrive(page, askA, 'Blue, and make it bold.');
      expect(page.seen.reply!.note).toBe(both);
      expect(page.seen.reply!.askChangedLine).toBe('text');
      expect(page.seen.decision!.draft.rows['0']?.choice).toBe(typed ? 'approve' : undefined);
      await page.close();
    });

  it.each([
    ['open', ''], ['open', 'Which size?'], ['closed', ''], ['closed', 'Which size?'],
  ])('are marked when a linked machine\'s ask has other words by then, with the card %s and %j in it', async (at, typed) => {
    installSessionStorage();
    const page = await loadPage();
    const { questionOf } = await import('@/components/decision/useDecisionDraft');
    const linked = (body: string) => ({ ...cardA(), body, metadata: { environment: { environmentName: 'Studio' } } }) as ReturnType<typeof card>;
    const [before, now] = [linked('Red or blue?'), linked('Red, blue or green?')];
    await page.show(before);
    await page.show(at === 'open' ? now : other());
    if (typed) {
      await page.show(now);
      await act(page, () => page.seen.reply!.setNote(typed));
      if (at === 'closed') await page.show(other());
    }
    await arrive(page, askA, 'Blue.', questionOf(before));
    if (at === 'closed') await page.show(now);
    expect(page.seen.reply!.note).toBe([typed, 'Blue.'].filter(Boolean).join(' '));
    expect(page.seen.reply!.askChangedLine).toBe('text');
    await page.close();
  });

  it('of another card change nothing in the open one', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(other());
    await arrive(page, askA, 'Blue, and make it bold.');
    expect(page.seen.reply!.note).toBe('');
    await page.show(cardA());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    await page.close();
  });
});
