import { afterEach, describe, expect, it, vi } from 'vitest';
import { card, installSessionStorage, loadPage, t3Id } from './card-harness';

const askA = t3Id('ask-a');
const askB = t3Id('ask-b');
const items = [{ ask: 'Red or blue for the banner?', defaultAction: 'Blue', hasDefault: true, reversible: true, deadlinePkt: null }];
const cardA = () => card('card-1', askA, items);
const cardB = () => card('card-1', askB, items);
const other = () => card('card-2', t3Id('ask-other'));

type Page = Awaited<ReturnType<typeof loadPage>>;
const act = (page: Page, fn: () => unknown) => page.React.act(async () => void (await fn()));
const write = (page: Page, text: string) => act(page, () => page.seen.reply!.setNote(text));
const send = (page: Page) => act(page, () => page.seen.reply!.submit());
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
    await act(page, () => page.seen.decision!.setChoice(0, 'default'));
    await act(page, () => page.seen.reply!.setLane('max'));
    const { getStagedCardAttachments } = await import('@/lib/draft-store');
    expect(getStagedCardAttachments('card-1')?.group).toBe('ws-alpha');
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
});

describe('the text of a box', () => {
  /** Two windows of one browser on the same card. */
  async function twoWindows() {
    const kept = installSessionStorage();
    const first = await loadPage();
    vi.resetModules();
    const second = await loadPage();
    await first.show(cardA());
    await second.show(cardA());
    const both = () => [first, second].map(({ seen }) => seen.reply!.note);
    /** Both windows hear what one of them does. */
    const inBoth = (fn: () => unknown) => act(first, () => act(second, fn));
    return { ...kept, first, second, both, inBoth, close: async () => { await first.close(); await second.close(); } };
  }

  it('is the same in every window, and leaves all of them when one sends it', async () => {
    const { first, second, both, inBoth, close } = await twoWindows();
    await inBoth(() => first.seen.reply!.setNote('Blue, and make it'));
    await inBoth(() => second.seen.reply!.setNote(`${second.seen.reply!.note} bold.`));
    await inBoth(() => second.seen.decision!.setChoice(0, 'default'));
    expect(both()).toEqual(['Blue, and make it bold.', 'Blue, and make it bold.']);
    expect(first.seen.decision!.draft.rows[0].choice).toBe('default');
    await inBoth(() => first.seen.reply!.submit());
    expect(both()).toEqual(['', '']);
    expect([first, second].map((page) => page.outgoing().length)).toEqual([1, 1]);
    expect(first.outgoing()[0].group).toBe('ws-alpha');
    await inBoth(() => second.seen.reply!.submit());
    expect(second.outgoing()).toHaveLength(1);
    await close();
  });

  it('is not written over by a window that still knows an earlier ask', async () => {
    const { shared, first, second, both, inBoth, close } = await twoWindows();
    await act(first, () => first.show(cardB()));
    await inBoth(() => first.seen.decision!.setChoice(0, 'default'));
    await inBoth(() => first.seen.reply!.setNote('Blue, and make it bold.'));
    const written = shared.get('ci.draft.card-1');
    expect(both()).toEqual(['Blue, and make it bold.', 'Blue, and make it bold.']);
    expect([first, second].map(({ seen }) => seen.reply!.askChangedLine)).toEqual([null, 'text']);
    await second.show({ ...cardA(), title: 'Alpha: pick a colour' });
    expect(shared.get('ci.draft.card-1')).toBe(written);
    await second.show(cardB());
    expect([second.seen.reply!.askChangedLine, second.seen.decision!.draft.rows[0].choice]).toEqual([null, 'default']);
    await close();
  });

  it('is there again after its window was closed', async () => {
    const { own } = installSessionStorage();
    const first = await loadPage();
    await first.show(cardA());
    await write(first, 'Blue, and make it bold.');
    await first.close();
    own.clear();
    vi.resetModules();
    const page = await loadPage();
    await page.show(cardA());
    expect(page.seen.reply!.note).toBe('Blue, and make it bold.');
    await page.close();
  });

  it('can begin with a blank', async () => {
    installSessionStorage();
    const page = await loadPage();
    await page.show(cardA());
    await write(page, '\n');
    expect([page.seen.reply!.note, page.seen.decision!.dirty]).toEqual(['\n', false]);
    await write(page, '');
    expect(page.seen.reply!.note).toBe('');
    await page.close();
  });

  it('that an earlier version kept for one window shows there until something else stands in the box', async () => {
    const { shared, own } = installSessionStorage();
    const typed = (note: string) => JSON.stringify({ askMessageId: askA, note, rows: {}, reopened: [] });
    own.set('ci.draft.card-1', typed('Blue.'));
    own.set('ci.draft.card-2', typed('Large.'));
    shared.set('ci.draft.card-2', typed('Small.'));
    const page = await loadPage();
    await page.show(cardA());
    expect(page.seen.reply!.note).toBe('Blue.');
    await write(page, 'Blue, and bold.');
    expect([own.has('ci.draft.card-1'), JSON.parse(shared.get('ci.draft.card-1')!).note]).toEqual([false, 'Blue, and bold.']);
    await page.show({ ...other(), askMessageId: askA });
    expect(page.seen.reply!.note).toBe('Small.');
    await send(page);
    expect(page.seen.reply!.note).toBe('Large.');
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
    await act(page, () => appendVoiceTranscriptToStoredCardDraft('card-1', askMessageId, words, question));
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
        await act(page, () => page.seen.decision!.setChoice(0, 'default'));
      }
      await arrive(page, askA, 'Blue, and make it bold.');
      expect(page.seen.reply!.note).toBe(both);
      expect(page.seen.reply!.askChangedLine).toBe('text');
      expect(page.seen.decision!.draft.rows['0']?.choice).toBe(typed ? 'default' : undefined);
      await page.close();
    });

  it.each([
    ['open', ''], ['open', 'Which size?'], ['closed', ''], ['closed', 'Which size?'],
  ])('are marked when a linked machine\'s ask has other words by then, with the card %s and %j in it', async (at, typed) => {
    installSessionStorage();
    const page = await loadPage();
    const { wordsAsked } = await import('@/components/decision/useDecisionDraft');
    const linked = (body: string) => ({ ...cardA(), body, metadata: { environment: { environmentName: 'Studio' } } }) as ReturnType<typeof card>;
    const [before, now] = [linked('Red or blue?'), linked('Red, blue or green?')];
    await page.show(before);
    await page.show(at === 'open' ? now : other());
    if (typed) {
      await page.show(now);
      await act(page, () => page.seen.reply!.setNote(typed));
      if (at === 'closed') await page.show(other());
    }
    await arrive(page, askA, 'Blue.', wordsAsked(before));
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
