import { describe, expect, it } from 'vitest';
import { closingCard, readClosingAsk } from '../collectors/closing-card.js';
import { parseClosingBlock } from '../collectors/t3.js';

const AT = '2026-12-21T10:00:00.000Z';

/** The card that a message gives when it ends the thread "Welcome page". */
function card(text: string, threadId = 'thread-1') {
  const block = parseClosingBlock(text, AT);
  if (!block) throw new Error('This text has no closing lines');
  return closingCard(readClosingAsk(threadId, 'Welcome page', text, block), {
    threadId, threadTitle: 'Welcome page', threadLink: null, workspace: 'studio', text,
    messageId: 'message-1', createdAt: AT, buriedTurns: 0,
  });
}

describe('The card of an agent\'s closing lines', () => {
  it('heads the card with the ask and offers its default', () => {
    const made = card('Both layouts are ready.\n\nNEEDS YOU\nNeeds operator: Pick layout A or B\nDefault: use layout A');
    expect(made).toMatchObject({
      kind: 'decision', priority: 'normal', status: 'open', title: 'Welcome page: Pick layout A or B',
      summary: 'Pick layout A or B', recommendedDefault: 'use layout A', reversibleDefault: true,
      threadId: 'thread-1', askMessageId: 'message-1', askCreatedAt: AT,
    });
    expect(made.items).toMatchObject([{ itemNumber: 1, ask: 'Pick layout A or B', defaultAction: 'use layout A' }]);
  });

  it('numbers several asks and joins their defaults', () => {
    const made = card('NEEDS YOU\nNeeds operator: 1. Pick a colour 2. Pick a font\nDefault: 1. blue 2. the current font');
    expect(made.items.map((item) => [item.itemNumber, item.ask])).toEqual([[1, 'Pick a colour'], [2, 'Pick a font']]);
    expect(made.recommendedDefault).toBe('1. blue | 2. the current font');
    expect(made.reversibleDefault).toBe(true);
  });

  it('lets a sensitive second ask decide the kind, and never offers that one with one tap', () => {
    const made = card('NEEDS YOU\nNeeds operator: 1. Pick a colour 2. Sign in to the cloud console\nDefault: 1. blue 2. blue');
    expect(made).toMatchObject({ kind: 'auth_grant', priority: 'urgent', reversibleDefault: false });
    expect(made.items.map((item) => item.reversible)).toEqual([true, false]);
  });

  it('calls a failed run by its name', () => {
    expect(card('FAILED\nNeeds operator: Check the build\nDefault: retry')).toMatchObject({ kind: 'failed_run', priority: 'high' });
  });

  it('never offers a sign-in or a message with one tap when the run failed', () => {
    for (const ask of ['Sign in to the cloud console', 'Send the draft to the client']) {
      expect(card(`FAILED\nNeeds operator: ${ask}\nDefault: try again`)).toMatchObject({
        kind: 'failed_run', reversibleDefault: false, items: [{ ask, reversible: false }],
      });
    }
    expect(card('FAILED\nNeeds operator: Check the build\nDefault: try again')).toMatchObject({ reversibleDefault: true, items: [{ reversible: true }] });
    // Nor when the message to somebody is a draft that stands above the closing lines.
    const draft = '**Draft for Alex, WhatsApp**\n\nThe build is late, sorry.\n\nFAILED\nNeeds operator: Pick version A or B\nDefault: use version A';
    expect(card(draft)).toMatchObject({ kind: 'failed_run', reversibleDefault: false, items: [{ reversible: false }] });
  });

  it('gives the same words the same fingerprint in one thread only', () => {
    const text = 'NEEDS YOU\nNeeds operator: Pick layout A or B\nDefault: use layout A';
    expect(card(text + '\n').fingerprint).toBe(card('Other words first.\n\n' + text).fingerprint);
    expect(card(text, 'thread-2').fingerprint).not.toBe(card(text).fingerprint);
  });

  it('tells long asks apart that begin with the same words', () => {
    const ask = (end: string) => `NEEDS YOU\nNeeds operator: ${'Pick one of the layouts for the welcome page '.repeat(5)}${end}\nDefault: none`;
    expect(card(ask('A')).fingerprint).not.toBe(card(ask('B')).fingerprint);
  });
});

describe('Closing lines with the words below them', () => {
  /** Each ask with its default, or with the words that say that there is none. */
  const asks = (lines: string, state = 'NEEDS YOU') => {
    const { items, ...block } = parseClosingBlock(`The welcome page is ready.\n\n${state}\n${lines}`, AT)!;
    return { ...block, items: items.map(({ ask, defaultAction, defaultNote }) => `${ask} | ${defaultAction || defaultNote}`) };
  };

  it.each([
    ['one text', 'Needs operator:\nApprove the new price\nand the headline.\nDefault: the old ones stay', ['Approve the new price and the headline. | the old ones stay']],
    ['a list, with one default for all of it', 'Needs operator:\n- Approve the new price\n- Say which headline you like\nDefault: all stays as it is',
      ['Approve the new price | all stays as it is', 'Say which headline you like | all stays as it is']],
    ['two lists', 'Needs operator:\n1. Approve the new price\n2. Say which headline you like\nDefault:\n1. the old price\n2. the first one',
      ['Approve the new price | the old price', 'Say which headline you like | the first one']],
    ['a list with a default for each on one line', 'Needs operator:\n- Approve the new price\n- Say which headline you like\nDefault: (1) the old price (2) the first one',
      ['Approve the new price | the old price', 'Say which headline you like | the first one']],
    ['bold', '**Needs operator:**\n- [ ] Approve the new price\n\n**Default:**\nthe old price', ['Approve the new price | the old price']],
    ['whole lines in bold', '**Needs operator: approve the new price**\n**Default: none**', ['approve the new price | none']],
    ['headings', '### Needs operator:\n\nApprove the new price\n\n### Default:\n\nnone', ['Approve the new price | none']],
    ['a list in a list', '- Needs operator:\n  - Approve the new price\n- Default: none', ['Approve the new price | none']],
    ['blank lines between the points', 'Needs operator:\n\n- Approve the new price\n\n  It counts from Monday.\n\n- Say which headline you like\n\nDefault: none',
      ['Approve the new price It counts from Monday. | none', 'Say which headline you like | none']],
    ['a choice below a point', 'Needs operator:\n1. Pick a headline:\n   - Red\n   - Blue\n2. Approve the new price\nDefault: none',
      ['Pick a headline: - Red - Blue | none', 'Approve the new price | none']],
    ['a point that needs nothing', 'Needs operator:\n- none right now\n- Approve the new price\nDefault: none', ['Approve the new price | none']],
  ])('ask what stands there: %s', (_how, lines, items) => {
    for (const state of ['NEEDS YOU', 'DONE']) expect(asks(lines, state), state).toMatchObject({ hadExplicitAskLine: true, items });
  });

  it('end an ask at a blank line, and what follows is none', () => {
    expect(asks('Needs operator:\nApprove the new price.\n\nThe tests are tidy as well.\nDefault: none').items).toEqual(['Approve the new price. | none']);
    expect(asks('Needs operator:\n- Approve the new price\n\nWhat I did:\n- tidied the tests').items).toEqual(['Approve the new price | undefined']);
  });

  it('need nothing when they say so there', () => {
    for (const lines of ['Needs operator:\nnone\nDefault: none', '**Needs operator:**\n- None.\n**Default:**\n- none', 'Needs operator:\n\nnothing right now\n\nDefault: none']) {
      expect(asks(lines), lines).toMatchObject({ hadExplicitAskLine: true, items: [] });
    }
  });

  it('say nothing of what is needed when nothing stands there', () => {
    for (const lines of ['Needs operator:\nDefault: none', '**Needs operator:**\n**Default:** none', 'Needs operator:']) expect(asks(lines), lines).toMatchObject({ hadExplicitAskLine: false, items: [] });
  });

  it('ask something when a question or a request stands behind "none"', () => {
    for (const ask of ['Nothing now. Which of the two headlines do you prefer?', 'None. Tell me which colour you want.', 'None. Please say what the price is.']) {
      expect(asks(`Needs operator: ${ask}\nDefault: none`).items, ask).toEqual([`${ask} | none`]);
    }
    for (const none of ['None. I tell you when it is live.', 'Nothing for now, all checks are green.']) expect(asks(`Needs operator: ${none}\nDefault: none`).items, none).toEqual([]);
  });
});
