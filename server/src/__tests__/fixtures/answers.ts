import type { AnswerQuestion, AnswerReading, ReadAnswer } from '../../answers/question.js';
import { personToday } from '../../person-time.js';
import type { InboxCard } from '../../types.js';

/** The date where the person is, so many days from now. */
export const dayIn = (days: number) => personToday(new Date(Date.now() + days * 86_400_000));
const isTuesday = (days: number) => new Date(`${dayIn(days)}T12:00:00Z`).getUTCDay() === 2;
/** A Tuesday to come that is not tomorrow, and a later day: words that name a Tuesday have to mean one. */
export const [TUESDAY, LAST] = [0, 2].map((more) => dayIn([2, 3, 4, 5, 6, 7, 8].find(isTuesday)! + more));

/** A plan that answers when the test says so. */
export function plan() {
  const asked: { question: AnswerQuestion; signal: AbortSignal; answer: (reading: AnswerReading | null) => void }[] = [];
  const readAnswer: ReadAnswer = (question, signal) => new Promise((answer) => { asked.push({ question, signal, answer }); });
  /**
   * Answers the newest question, or the one `at` this place: these items are settled by these words, `again` are open again, `moved`
   * stand under another day, and the rest is not settled.
   */
  const says = (settled: Record<number, string>, { rest = 'no' as 'no' | 'unsure', again = [] as number[], asksBack = false, at = -1,
    moved = {} as Record<number, { words: string; day: string; time?: string }> } = {}) => {
    const { question, answer } = asked.at(at)!;
    answer({ asksBack: asksBack || again.length > 0, items: question.items.map(({ number, settledBy }) => (number in settled ? { number, settled: 'yes', words: settled[number] }
      : number in moved ? { number, settled: 'moved', time: '', ...moved[number] }
      : { number, settled: again.includes(number) ? 'open_again' : settledBy === null ? rest : 'unsure', words: '' })) });
  };
  return { asked, readAnswer, says };
}

export const item = (ask: string, defaultAction = '') =>
  ({ ask, defaultAction, hasDefault: Boolean(defaultAction), reversible: true, deadlinePkt: null });
export const THREE = [item('Accept A, B and C'), item('Send it to Dana Reyes?', 'I keep it.'), item('Sign in to the shop once')];
const NEEDS = 'Ready.\n\nNEEDS YOU\n1. Accept A, B and C\n2. Send it to Dana Reyes?\n3. Sign in to the shop once';

/** The card that a reader of T3 files for an ask with three items. */
export const askCard = (over: Partial<InboxCard>): never => ({
  fingerprint: 'ask-' + over.askMessageId, kind: 'auth_grant', workspace: 'general', priority: 'normal', basePriority: 'normal', score: 50,
  status: 'open', title: 'The contract', summary: 'Accept A, B and C', body: NEEDS, recommendedDefault: null, defaultDeadlinePkt: null,
  reversibleDefault: false, items: THREE, threadId: 'thread-1', threadTitle: 'The contract', threadLink: null, sourceRef: 't3:thread-1', sender: null,
  channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: '2026-12-01T09:02:00.000Z', snoozedUntil: null, resolvedAt: null, resolutionNote: null,
  appliedRuleIds: [], metadata: {}, ...over,
}) as never;
