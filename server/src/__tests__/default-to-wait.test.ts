import { describe, expect, it } from 'vitest';
import { evaluateT3ThreadAsks, isAuthFollowUp, isExplicitAuthCompletion, isGeneralFollowUp, parseClosingBlock } from '../collectors/t3.js';
import { agreesToWait } from '../services/decision-policy.js';
import { extractValidAnsweredDecisions, validateAndComposeDecisions, type DecisionSelectionInput } from '../services/decisions.js';
import type { InboxCard } from '../types.js';

// The person approves a default to wait like every other default. The agent then knows that it can leave the matter so.

const cardOf = (closing: string, kind: InboxCard['kind'] = 'decision') => ({
  id: 'card', kind, askMessageId: 'ask', items: parseClosingBlock(`NEEDS YOU\n${closing}`)!.items, metadata: {},
}) as unknown as InboxCard;
const send = (card: InboxCard, decisions: DecisionSelectionInput[]) => validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions }, '');
const agree = (index: number, words: string): DecisionSelectionInput => ({ index, choice: 'default', expectedDefaultAction: words });

const SHOP = cardOf([
  'Needs operator: Which banner goes up?', 'Default: the winter one',
  'Needs operator: Which three texts go live? Reply "accept A, B and C", or "no" to any one.', 'Default: wait, because a text on the page is seen at once.',
  'Needs operator: Change the price rule? Reply "change it" or "no change".', 'Default: no change',
  'Needs operator: Which day for the photos?', 'Default: Monday',
  'Needs operator: Who writes the newsletter?', 'Default: wait until Friday, then I ask Dana',
].join('\n'));

describe('the default of a question, also when it is to wait', () => {
  it('is taken for each of several questions, and answers it', () => {
    const answer = send(SHOP, [
      agree(0, 'the winter one'), agree(1, 'wait, because a text on the page is seen at once.'), agree(2, 'no change'), agree(3, 'Monday'),
      agree(4, 'wait until Friday, then I ask Dana'),
    ]);
    expect(answer).toMatchObject({ ok: true, allResolved: true });
    expect(answer.ok && answer.message.split('\n')).toEqual([
      '1. Default: the winter one',
      'Item 2: your default is fine: wait, because a text on the page is seen at once. Leave it so and ask again only when something changes.',
      'Item 3: your default is fine: no change. Leave it so and ask again only when something changes.',
      '4. Default: Monday',
      '5. Default: wait until Friday, then I ask Dana',
    ]);
    const one = send(SHOP, [agree(1, 'wait, because a text on the page is seen at once.')]);
    expect(one).toMatchObject({ ok: true, allResolved: false, nextAnsweredDecisions: { items: { 1: { choice: 'default' } } } });
  });

  it('is refused when the agent changed it since, and when there is none', () => {
    for (const words of ['wait', '', undefined]) {
      expect(send(SHOP, [{ index: 1, choice: 'default', expectedDefaultAction: words }])).toMatchObject({ ok: false, status: 409 });
    }
    expect(send(cardOf('Needs operator: Which banner goes up?'), [agree(0, '')])).toMatchObject({ ok: false, status: 400 });
    for (const bare of ['none', 'None.', 'nothing']) {
      const noDefault = cardOf(`Needs operator: What should the newsletter announce?\nDefault: ${bare}`);
      expect(noDefault.items[0].defaultNote).toBeUndefined();
      expect(send(noDefault, [agree(0, bare)])).toMatchObject({ ok: false, status: 400 });
      // Cached items written before this change carried defaultNote: "none"; the server still refuses approving them.
      const cached = { ...noDefault, items: [{ ...noDefault.items[0], defaultNote: bare }] };
      expect(send(cached, [agree(0, bare)])).toMatchObject({ ok: false, status: 400 });
    }
  });

  it('answers a sign-in without saying that it was done, and what happens later by itself keeps its extra step', () => {
    const [waits, later] = ['none, I wait for you', 'wait until 18:00, then I use the old token']
      .map((line) => cardOf(`Needs operator: Sign in to the package registry again.\nDefault: ${line}`, 'auth_grant'));
    const answer = send(waits, [agree(0, 'none, I wait for you')]);
    expect(answer).toMatchObject({ ok: true, allResolved: true, message: 'Your default is fine: none, I wait for you. Leave it so and ask again only when something changes.' });
    expect(send(later, [agree(0, 'wait until 18:00, then I use the old token')])).toMatchObject({ ok: false, status: 400 });
    const plan = (expectedDefaultAction: string): DecisionSelectionInput => ({ index: 0, choice: 'approve', awaitOperator: true, expectedDefaultAction });
    // An older page says nothing about the default. This one says which words it showed.
    for (const shown of ['', 'wait until 18:00, then I use the old token']) {
      expect(send(later, [plan(shown)])).toMatchObject({ ok: true, allResolved: false, message: 'I approve the plan. Wait for me to complete this step.' });
    }
    expect(send(later, [plan('wait until Friday')])).toMatchObject({ ok: false, status: 409 });
  });

  it('counts only for the words that the person agreed with', () => {
    const answer = send(SHOP, [agree(1, 'wait, because a text on the page is seen at once.'), agree(3, 'Monday')]);
    if (!answer.ok) throw new Error(answer.error);
    const answered = (defaultNote: string | null) => Object.keys(extractValidAnsweredDecisions({
      ...SHOP, metadata: { answeredDecisions: answer.nextAnsweredDecisions }, items: SHOP.items.map((item, i) => (i === 1 ? { ...item, defaultNote } : item)),
    }));
    expect(answered('wait, because a text on the page is seen at once.')).toEqual(['1', '3']);
    for (const words of ['wait until 18:00, then I put them live', null]) expect(answered(words)).toEqual(['3']);
  });

  it('goes out in the words of the agent when it does something later, and leaves the yes to the question as it is', () => {
    const words = 'wait until Friday, then I send the email to Dana';
    const card = cardOf(`Needs operator: Merge pull request 214?\nDefault: ${words}`);
    expect(send(card, [agree(0, words)])).toMatchObject({ ok: true, allResolved: true, message: `Go with your default: ${words}` });
    expect(send(card, [{ index: 0, choice: 'approve', expectedDefaultAction: '' }]))
      .toMatchObject({ ok: true, allResolved: true, message: 'Approved. Please proceed.' });
  });

  it('is an answer for another Dusk that reads the thread, whatever the agent wrote in it', () => {
    for (const words of ['wait', 'Wait for your answer.', 'leave it open', 'wait, the sign-in is done only by you']) {
      const one = cardOf(`Needs operator: Merge pull request 214?\nDefault: ${words}`);
      const second = cardOf(`Needs operator: Which banner goes up?\nDefault: the winter one\nNeeds operator: Merge pull request 214?\nDefault: ${words}`);
      for (const answer of [send(one, [agree(0, words)]), send(second, [agree(1, words)])]) {
        if (!answer.ok) throw new Error(answer.error);
        expect([isGeneralFollowUp(answer.message), isAuthFollowUp(answer.message), isExplicitAuthCompletion(answer.message)], answer.message).toEqual([false, false, false]);
      }
    }
    // What the person adds is theirs, also when the reader has put all of it on one line.
    for (const answer of ['Go with your default: use the small plan', agreesToWait('wait', null)]) {
      for (const between of ['\n\n', ' ']) expect(isGeneralFollowUp(`${answer}${between}Can you clarify the price first?`)).toBe(true);
    }
  });

  it('answers its question for another Dusk that reads the thread, and no other one, like every answer', () => {
    const [venue, menu] = ['Which venue for Friday, the mill or the barn?', 'Which menu for the dinner, fish or pasta?'];
    const block = (state: string, ask: string) => `${state}\nNeeds operator: ${ask}\nDefault: none`;
    const openAfter = (words: string) => {
      const texts = [
        ['assistant', block('NEEDS YOU', venue)], ['assistant', block('NEEDS YOU', menu)], ['user', `[Re: ${venue}]\n\n${words}`], ['assistant', block('DONE', 'none')],
      ];
      return evaluateT3ThreadAsks({
        threadId: 'th', dispatches: new Map(),
        messages: texts.map(([role, text], i) => ({ message_id: `m${i}`, role, created_by: role, created_at: `2026-12-24T0${i}:00:00.000Z`, text, run_id: null })),
      }).unresolvedAsks.map(({ messageId }) => messageId);
    };
    expect(openAfter('The mill.')).toEqual(['m1']);
    for (const words of ['leave it open', 'keep this open', 'wait', 'wait, because I never merge without approval', "none, I don't mark it as done"]) expect(openAfter(agreesToWait(words, null)), words).toEqual(['m1']);
  });
});
