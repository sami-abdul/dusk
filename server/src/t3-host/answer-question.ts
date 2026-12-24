import { answersFor, answersMark, type T3Drafts, type ToldAnswer } from '@dusk/shared/t3-asks';
import type { QuestionNow, T3HostAdapter } from './adapter.js';
import { NOT_PENDING, REWORDED } from './asks.js';
import { whyClosed } from './linked-cards.js';
import { asksTheSame, choicesFor, choseTheSame, howItEnded, told, type KeptQuestion } from './questions.js';
import type { TriedAnswers } from './tried-answers.js';
import { HostError, UnknownOutcome, type StreamEvent } from './types.js';

/** What a person reads when an earlier answer may have arrived and they send another one. */
export const ANOTHER_ON_ITS_WAY = 'Another answer to this may have arrived already. Only that one can be sent again.';
/** What a person reads when T3 did not say what became of an answer. */
export const NO_WORD = 'T3 did not answer, so it is not known whether your answer arrived.';
/** What a person reads when T3 took their answer before and waits for one to the same words again. */
const ASKED_AGAIN = 'T3 took this answer before and now asks the same again. Send it once more to answer that.';
/** What a person reads when T3 takes no answer to a question that still waits. */
export const notTaken = (machine: string) => `T3 on ${machine} did not take this answer. Open the thread in T3 and answer there.`;

/** What it takes to answer the question of a card over the link to its machine. */
export interface QuestionWay {
  adapter: Pick<T3HostAdapter, 'question' | 'respond'>;
  machine: string;
  /** T3's own ID of the thread, and the one its card has. */
  threadId: string;
  cardThreadId: string;
  question: KeptQuestion;
  /** Whether the history reader of this computer filed the card. */
  byReader: boolean;
  tried: TriedAnswers;
  /** Tells the inbox what T3 said meanwhile. */
  news(event: StreamEvent): void;
}

/**
 * Sends what a person chose, and returns what the agent got. It goes out only while T3 says just now that it waits for an
 * answer to the very question the card shows. It fails with an `UnknownOutcome` when the answer may have arrived, and
 * from then on only the same answer can go out, under the ID that T3 takes once. After any other error nothing went out.
 */
export async function answerQuestion(way: QuestionWay, chosen: T3Drafts): Promise<ToldAnswer[]> {
  const { adapter, machine, threadId, cardThreadId, question, byReader, tried, news } = way;
  const { requestId, itemId } = question;
  const earlier = tried.get(cardThreadId, requestId);
  let got: ToldAnswer[] = [];
  let isNew = false;
  let isOut = false;

  /** The request is over: with the answer that set out from here before, or else in a way that keeps this one back. */
  const over = (now: QuestionNow | null): ToldAnswer[] => {
    if (now?.answers && earlier && answersMark(now.answers) === earlier.answers) {
      const asked = now.item?.questions;
      const words = asked && asksTheSame(question, asked, byReader) ? asked : null;
      // Another page may have sent that one, and the person chose something else here. Then theirs did not go out.
      if (choseTheSame(question, earlier, chosen, words ?? undefined)) {
        // The reader hides more than can be told apart in other words than those of its card.
        return words ? told(words, now.answers, question.questions) : byReader ? [] : told(question.questions, now.answers);
      }
    }
    // It is news for the card too, which the person looks at next.
    if (now) news({ type: 'runtime-request.updated', threadId, request: now });
    throw new HostError(whyClosed(now ? howItEnded(now, earlier) : NOT_PENDING, machine), 409);
  };
  try {
    await adapter.respond(threadId, requestId, itemId, (now) => {
      if (now?.status !== 'pending') {
        got = over(now);
        return null;
      }
      if (now.responseCapability?.type === 'not_resumable') throw new HostError("The agent's session has ended, so it takes no answer any more.", 409);
      const questions = now.item?.questions;
      if (!questions || !asksTheSame(question, questions, byReader)) {
        if (now.item) news({ type: 'question.updated', threadId, item: now.item });
        throw new HostError(whyClosed(REWORDED, machine), 409);
      }
      const answers = answersFor(questions, choicesFor(question.questions, questions, chosen));
      if (!answers) throw new HostError('A question still needs an answer.', 400);
      const noted = tried.note(cardThreadId, question, chosen, answersMark(answers));
      if (!noted) throw new HostError(ANOTHER_ON_ITS_WAY, 409);
      isNew = noted.isNew;
      isOut = true;
      got = told(questions, answers, question.questions);
      return { commandId: noted.commandId, answers };
    });
    // T3 says yes to an ID that it took before too, and does nothing then. Only its own record tells whether it still waits.
    if (isOut && !isNew) {
      const now = await adapter.question(threadId, requestId, itemId).catch(() => { throw new UnknownOutcome(NO_WORD, 503); });
      if (now?.status === 'pending') {
        tried.settle(cardThreadId, requestId);
        throw new HostError(ASKED_AGAIN, 409);
      }
      got = over(now);
    }
  } catch (error) {
    if (error instanceof UnknownOutcome) throw error;
    // T3 takes an ID once, so when it refuses this one, no earlier try with it arrived either.
    const isRefused = isOut && error instanceof HostError && error.status === 502;
    if (isNew || isRefused) tried.forget(cardThreadId, requestId);
    if (!isRefused) throw error;
    const now = await adapter.question(threadId, requestId, itemId).catch(() => undefined);
    if (now === undefined || now?.status === 'pending') throw new HostError(notTaken(machine), 409);
    got = over(now);
  }
  return got;
}
