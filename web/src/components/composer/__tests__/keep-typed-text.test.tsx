import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboxCard } from '@/lib/types';
import { card, installSessionStorage, loadPage, t3Id } from './card-harness';

const askA = t3Id('ask-a');
const askB = t3Id('ask-b');
const items = [{ ask: 'Red or blue for the banner?', defaultAction: 'Blue', reversible: true, deadlinePkt: null }];
const cardA = () => card('card-1', askA, items);
const cardB = () => card('card-1', askB, items);
const other = () => card('card-2', t3Id('ask-other'));

type Page = Awaited<ReturnType<typeof loadPage>>;
const act = (page: Page, fn: () => unknown) => page.React.act(async () => void (await fn()));
const write = (page: Page, text: string) => act(page, () => page.seen.reply!.setNote(text));
const send = (page: Page) => act(page, () => page.seen.reply!.submit());
/** A card that shows a question T3 itself holds back the agent for. */
const withQuestion = (shown: InboxCard, questionsHash: string): InboxCard =>
  ({ ...shown, metadata: { t3RuntimeRequest: { kind: 'user_input_request', questionsHash } } }) as InboxCard;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('typed text survives a newer ask', () => {
  it('keeps text and lane, and clears answers, which were for the earlier questions', async () => {
    installSessionStorage();
    const page = await loadPage({ lanes: true });
    await page.show(cardA());
    await act(page, () => page.seen.decision!.setChoice(0, 'approve'));
    await act(page, () => page.seen.reply!.setLane('max'));
    await write(page, 'Blue, and make it bold.');
    expect(page.seen.reply!.askChangedLine).toBeNull();

    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    expect(page.seen.reply!.askChangedLine).toBe('text');
    expect(page.seen.decision!.draft.rows).toEqual({});
    expect(page.seen.reply!.lane).toBe('max');
    await page.close();
  });

  it('keeps text typed after a reply that is still on its way', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await write(page, 'First reply.');
    await send(page);
    await write(page, 'A second thought.');
    await page.show(cardB());
    expect(page.outgoing().map(({ text }) => text)).toEqual(['First reply.']);
    expect(page.seen.reply!.note).toBe('A second thought.');
    expect(page.seen.reply!.askChangedLine).toBe('text');
    await page.close();
  });

  it('keeps text when the ask changed while another card was open', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await write(page, 'Blue, and make it bold.');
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
    await write(first, 'Blue, and make it bold.');
    await first.close();

    vi.resetModules();
    const page = await loadPage();
    await page.show(cardB());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    expect(page.seen.reply!.askChangedLine).toBe('text');
    await page.close();
  });


  it('leaves a reply that may have arrived where it is when the agent asks something newer, also after a reload', async () => {
    installSessionStorage();
    const first = await loadPage();
    await first.show(cardA());
    await write(first, 'Make the summary shorter.');
    await send(first);
    first.change(first.outgoing()[0].id, (message) => ({ ...message, stopped: true, mayHaveArrived: true }));
    await first.show(cardB());
    await write(first, 'Something newer.');
    await first.close();

    vi.resetModules();
    const page = await loadPage();
    await page.show(cardB());
    expect(page.outgoing()).toMatchObject([{ text: 'Make the summary shorter.', stopped: true, mayHaveArrived: true }]);
    expect([page.seen.reply!.note, page.seen.reply!.askChangedLine]).toEqual(['Something newer.', null]);
    await act(page, () => page.seen.edit!(page.outgoing()[0].id));
    expect([page.seen.reply!.note, page.seen.reply!.askChangedLine]).toEqual(['Make the summary shorter.\n\nSomething newer.', 'reply']);
    await page.close();
  });

  it('sends a reply that was edited for the question T3 asks now, and not for the one before', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(withQuestion(cardA(), 'questions-1'));
    await write(page, 'Make the summary shorter.');
    await send(page);
    const hashes = () => page.outgoing().map(({ request }) => (request.to === 'reply' ? request.options.expectedQuestionsHash : null));
    expect(hashes()).toEqual(['questions-1']);
    await page.show(withQuestion(cardA(), 'questions-2'));
    await act(page, () => page.seen.edit!(page.outgoing()[0].id));
    expect([page.seen.reply!.note, page.seen.reply!.nativeQuestionChanged]).toEqual(['Make the summary shorter.', false]);
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_600);
    await send(page);
    expect(hashes()).toEqual(['questions-2']);
    await page.close();
  });

  it('leaves another open copy and the stored draft alone when one copy sends', async () => {
    const entries = installSessionStorage();
    const first = await loadPage();
    await first.show(cardA());
    await write(first, 'Yes');
    const second = await loadPage();
    await second.show(cardA());
    expect(second.seen.reply!.note).toBe('Yes');
    await send(first);
    await write(first, 'No, red after all.');
    expect(first.seen.reply!.note).toBe('No, red after all.');
    expect(second.seen.reply!.note).toBe('Yes');
    expect(JSON.parse(entries.get('ci.draft.card-1')!).note).toBe('No, red after all.');
    await first.close();
    await second.close();
  });

  it('checks kept text against the question shown with the newer ask', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await write(page, 'Blue, and make it bold.');
    await page.show(withQuestion(cardB(), 'questions-1'));
    expect(page.seen.reply!.askChangedLine).toBe('text');
    expect(page.seen.reply!.nativeQuestionChanged).toBe(false);
    await page.show(withQuestion(cardB(), 'questions-2'));
    expect(page.seen.reply!.nativeQuestionChanged).toBe(true);
    await page.close();
  });

  it('still blocks a question that arrived after the text was kept, when the card opens again', async () => {
    installSessionStorage();
    const page = await loadPage();
    const asked = withQuestion(cardB(), 'questions-1');
    await page.show(cardA());
    await write(page, 'Blue, and make it bold.');
    await page.show(cardB());
    await page.show(asked);
    expect(page.seen.reply!.nativeQuestionChanged).toBe(true);
    await page.show(other());
    await page.show(asked);
    expect(page.seen.reply!.nativeQuestionChanged).toBe(true);
    await page.close();
  });
});

describe('the line that says the ask changed', () => {
  async function keptText() {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await write(page, 'Blue, and make it bold.');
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
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await write(page, 'Make the summary shorter.');
    await send(page);
    const [{ id }] = page.outgoing();
    page.change(id, (message) => ({ ...message, stopped: true, mayHaveArrived: true }));
    await page.show(cardB());
    await act(page, () => page.seen.edit!(id));
    expect(page.seen.reply!.askChangedLine).toBe('reply');
    await write(page, 'Make the summary much shorter.');
    expect(page.seen.reply!.askChangedLine).toBeNull();
    await page.close();
  });

  it('goes when the person edits the text', async () => {
    const page = await keptText();
    await write(page, 'Red, and make it bold.');
    expect(page.seen.reply!.askChangedLine).toBeNull();
    expect(page.seen.reply!.note).toBe('Red, and make it bold.');
    await page.close();
  });

  it('goes when the person clears the text', async () => {
    const page = await keptText();
    await write(page, '');
    expect(page.seen.reply!.askChangedLine).toBeNull();
    await page.close();
  });

  it('goes when the person sends the text, which goes to the newer ask as shown', async () => {
    const page = await keptText();
    // The newer ask came in the moment before the press, so that one was for the ask before it.
    await send(page);
    expect(page.outgoing()).toEqual([]);
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1_600);
    await send(page);
    expect(page.outgoing()).toMatchObject([{ request: { message: 'Blue, and make it bold.', options: { expectedAskMessageId: askB } } }]);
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
