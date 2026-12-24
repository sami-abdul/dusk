import { describe, expect, it } from 'vitest';
import { isAuthFollowUp, isExplicitAuthCompletion, isGeneralFollowUp } from '../collectors/t3.js';
import { validateAndComposeDecisions, type DecisionSelectionInput } from '../services/decisions.js';
import type { InboxCard, NeedsOperatorItem } from '../types.js';

// A Dusk on another computer reads the same thread and has no record of what this one sent. There the words alone
// say whether a question is answered, so whoever changes them here has to know that they are still understood.

const item = (ask: string): NeedsOperatorItem => ({ ask, defaultAction: 'Use two retries', hasDefault: true, reversible: true, deadlinePkt: null });
const sent = (kind: InboxCard['kind'], asks: string[], decisions: DecisionSelectionInput[]): string => {
  const card = { id: 'card', kind, askMessageId: 'ask', items: asks.map(item), metadata: {} } as unknown as InboxCard;
  const composed = validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions }, '');
  if (!composed.ok) throw new Error(composed.error);
  return composed.message;
};

it('takes the default of a question that the agent changed only with all that the person saw of it', () => {
  const card = {
    id: 'card', kind: 'decision', askMessageId: 'ask', items: [{ ...item('How many retries?'), context: 'The registry is slow.' }], metadata: { changedItemIndices: [0] },
  } as unknown as InboxCard;
  const saw = { expectedDefaultAction: 'Use two retries', expectedAsk: 'How many retries?', expectedPriorAnsweredAt: null };
  const answer = (more: Partial<DecisionSelectionInput>) =>
    validateAndComposeDecisions(card, { expectedAskMessageId: 'ask', decisions: [{ index: 0, choice: 'default', ...saw, ...more }] }, '');
  expect(answer({ expectedContext: 'The registry is slow.' })).toMatchObject({ ok: true, message: 'Go with your default: Use two retries' });
  for (const stale of [{}, { expectedContext: '' }]) {
    expect(answer(stale)).toEqual({ ok: false, status: 409, error: 'Question 1 changed meanwhile. Look at it again before you send.' });
  }
});

describe('the words of an answer, read in the thread by another Dusk', () => {
  it('"Not now" leaves the question open', () => {
    const one = sent('decision', ['How many retries?'], [{ index: 0, choice: 'hold' }]);
    expect(one).toBe('Not now. Do not act on this yet.');
    const several = sent('decision', ['How many retries?', 'Which region?'], [{ index: 1, choice: 'hold' }]);
    expect(several).toBe('2. Not now. Do not act on this yet.');
    for (const words of [one, several]) {
      expect(isGeneralFollowUp(words)).toBe(true);
      expect(isAuthFollowUp(words)).toBe(true);
      expect(isExplicitAuthCompletion(words)).toBe(false);
    }
  });

  it('"I did it" closes a sign-in, and one step of several leaves the others open', () => {
    const one = sent('auth_grant', ['Sign in to the registry'], [{ index: 0, choice: 'done' }]);
    expect(one).toBe('I did it.');
    expect(isExplicitAuthCompletion(one)).toBe(true);
    const steps = ['Sign in to the registry', 'Sign in to the bank'];
    const first = sent('auth_grant', steps, [{ index: 0, choice: 'done' }]);
    expect(first).toBe('1. Done.');
    const half = sent('auth_grant', steps, [{ index: 0, choice: 'done' }, { index: 1, choice: 'hold' }]);
    for (const words of [first, half]) expect(isExplicitAuthCompletion(words)).toBe(false);
  });

  it('an answer is one, also when it sounds like a wait or a question', () => {
    const asks = ['How many retries?', 'Which region?'];
    const answers = [
      sent('decision', asks.slice(0, 1), [{ index: 0, choice: 'default' }]),
      sent('decision', asks, [{ index: 0, choice: 'default' }, { index: 1, choice: 'override', overrideText: 'eu-west' }]),
      sent('decision', asks, [{ index: 1, choice: 'override', overrideText: 'Keep it for now' }]),
    ];
    expect(answers).toEqual([
      'Go with your default: Use two retries', '1. Default: Use two retries\n2. Answer: eu-west', '2. Answer: Keep it for now',
    ]);
    for (const words of answers) expect(isGeneralFollowUp(words)).toBe(false);
  });
});
