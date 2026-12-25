import type { ApprovalAnswer } from '@dusk/shared/t3-approvals';
import { answersFor, answersMark, type T3Drafts, type ToldAnswer } from '@dusk/shared/t3-asks';
import type { RequestNow, T3HostAdapter } from './adapter.js';
import { approvalAnswerMark, approvalTriedMark, howApprovalEnded, isAskedAgain, type KeptApproval } from './approvals.js';
import { NOT_PENDING, REWORDED } from './asks.js';
import { whyClosed } from './linked-cards.js';
import { asksTheSame, choicesFor, choseTheSame, howItEnded, told, type KeptQuestion } from './questions.js';
import type { Chosen, TriedAnswer, TriedAnswers } from './tried-answers.js';
import { HostError, UnknownOutcome, type RequestAnswer, type StreamEvent } from './types.js';

/** What a person reads when an earlier answer may have arrived and they send another one. */
export const ANOTHER_ON_ITS_WAY = 'Another answer to this may have arrived already. Only that one can be sent again.';
/** What a person reads when T3 did not say what became of an answer. */
export const NO_WORD = 'T3 did not answer, so it is not known whether your answer arrived.';
/** What a person reads when T3 took their answer before and waits for one to the same words again. */
const ASKED_AGAIN = 'T3 took this answer before and now asks the same again. Send it once more to answer that.';
/** What a person reads when what their page shows is over, and the agent asks for the very same once more. */
const ASKED_ONCE_MORE = 'This was answered or withdrawn meanwhile, and the agent asks for the same again. Read it again, then answer.';
/** What a person reads when T3 takes no answer to a question that still waits. */
export const notTaken = (machine: string) => `T3 on ${machine} did not take this answer. Open the thread in T3 and answer there.`;

/** What it takes to answer what T3 asks on a card over the link to its machine. */
export interface AnswerWay {
  adapter: Pick<T3HostAdapter, 'request' | 'respond'>;
  machine: string;
  /** T3's own ID of the thread, and the one its card has. */
  threadId: string;
  cardThreadId: string;
  tried: TriedAnswers;
  /** Tells the inbox what T3 said meanwhile. */
  news(event: StreamEvent): void;
}

/** How a person answers one kind of request. */
interface Kind<Got> {
  /** T3's ID of the request, of the entry with its words, and of any sibling action entry. */
  requestId: string;
  itemId: string | null;
  siblingId?: string | null;
  /**
   * What goes out to what T3 asks just now, with what the agent then got, or null when that is not what the card shows.
   * `mark` names the words, and `name` the answer.
   */
  compose(now: RequestNow): { answer: RequestAnswer; mark: string; chosen: Chosen; name: string; got: Got } | null;
  /**
   * What became of a request that is over. `got`: it ended with `earlier`, which set out from here, and the person chose the
   * same now. Else `note` says how it ended.
   */
  over(now: RequestNow, earlier: TriedAnswer | null): { got: Got } | { note: string };
  /** Whether a pending request is still the very asking being answered, and not a newer one under the same ID. */
  waitsOnSame(now: RequestNow): boolean;
}

/**
 * Sends an answer, and returns what the agent got. It goes out only while T3 says just now that it waits for an answer to
 * the very words the card shows. It fails with an `UnknownOutcome` when the answer may have arrived, and from then on only
 * the same answer can go out, under the ID that T3 takes once. After any other error nothing went out.
 */
async function answerRequest<Got>(way: AnswerWay, kind: Kind<Got>): Promise<Got> {
  const { adapter, machine, threadId, cardThreadId, tried, news } = way;
  const { requestId, itemId, siblingId = null } = kind;
  const earlier = tried.get(cardThreadId, requestId);
  let sent = null as { got: Got } | null;
  let isNew = false;
  let isOut = false;

  /** The request is over: with an answer that set out from here, or else in a way that keeps this one back. */
  const over = (now: RequestNow | null, ours = earlier): { got: Got } => {
    const end = now ? kind.over(now, ours) : { note: NOT_PENDING };
    if ('got' in end) return end;
    // It is news for the card too, which the person looks at next.
    if (now) news({ type: 'runtime-request.updated', threadId, request: now });
    throw new HostError(whyClosed(end.note, machine), 409);
  };
  try {
    await adapter.respond(threadId, requestId, itemId, (now) => {
      if (now?.status !== 'pending') {
        sent = over(now);
        return null;
      }
      if (now.responseCapability?.type === 'not_resumable') throw new HostError("The agent's session has ended, so it takes no answer any more.", 409);
      const going = kind.compose(now);
      if (!going) {
        if (now.item) news('version' in now.item ? { type: 'approval.updated', threadId, item: now.item } : { type: 'question.updated', threadId, item: now.item });
        if (now.sibling) news({ type: 'approval-sibling.updated', threadId, item: now.sibling });
        throw new HostError(whyClosed(REWORDED, machine), 409);
      }
      const noted = tried.note(cardThreadId, { requestId, mark: going.mark }, going.chosen, going.name);
      if (!noted) throw new HostError(ANOTHER_ON_ITS_WAY, 409);
      isNew = noted.isNew;
      isOut = true;
      sent = { got: going.got };
      return { commandId: noted.commandId, answer: going.answer };
    }, siblingId);
    // T3 says yes to an ID that it took before too, and does nothing then. Only its own record tells whether it still waits.
    if (isOut && !isNew) {
      const now = await adapter.request(threadId, requestId, itemId, siblingId).catch(() => { throw new UnknownOutcome(NO_WORD, 503); });
      if (now?.status === 'pending') {
        tried.settle(cardThreadId, requestId);
        if (kind.waitsOnSame(now)) throw new HostError(ASKED_AGAIN, 409);
      } else {
        sent = over(now);
      }
    }
  } catch (error) {
    if (error instanceof UnknownOutcome) throw error;
    if (!isOut || !(error instanceof HostError) || error.status !== 502) {
      if (isNew) tried.forget(cardThreadId, requestId);
      throw error;
    }
    const now = await adapter.request(threadId, requestId, itemId, siblingId).catch(() => undefined);
    const stillWaiting = now?.status === 'pending' && kind.waitsOnSame(now);
    // A T3 that stops breaks off what it was doing without a reason, and may have taken the answer before that.
    const isBrokenOff = error.said === undefined && !stillWaiting;
    if (isBrokenOff && (now === undefined || now?.status === 'pending')) throw new UnknownOutcome(NO_WORD, 503);
    const ours = isBrokenOff ? tried.get(cardThreadId, requestId) : earlier;
    if (isBrokenOff) tried.settle(cardThreadId, requestId);
    // T3 takes an ID once, so when it refuses this one, no earlier try with it arrived either.
    else tried.forget(cardThreadId, requestId);
    if (now === undefined || now?.status === 'pending') throw new HostError(notTaken(machine), 409);
    sent = over(now, ours);
  }
  return sent!.got;
}

/** Sends what a person chose in a question's form. `byReader`: the history reader of this computer filed the card. */
export function answerQuestion(way: AnswerWay, question: KeptQuestion, byReader: boolean, chosen: T3Drafts): Promise<ToldAnswer[]> {
  const wordsOf = ({ item }: RequestNow) => {
    const asked = item && 'questions' in item ? item.questions : null;
    return asked && asksTheSame(question, asked, byReader) ? asked : null;
  };
  return answerRequest<ToldAnswer[]>(way, {
    requestId: question.requestId, itemId: question.itemId,
    compose(now) {
      const questions = wordsOf(now);
      if (!questions) return null;
      const answers = answersFor(questions, choicesFor(question.questions, questions, chosen));
      if (!answers) throw new HostError('A question still needs an answer.', 400);
      return { answer: { answers }, mark: question.mark, chosen, name: answersMark(answers), got: told(questions, answers, question.questions) };
    },
    over(now, earlier) {
      if (now.answers && earlier && answersMark(now.answers) === earlier.answers) {
        const words = wordsOf(now);
        // Another page may have sent that one, and the person chose something else here. Then theirs did not go out.
        if (choseTheSame(question, earlier, chosen, words ?? undefined)) {
          // The reader hides more than can be told apart in other words than those of its card.
          return { got: words ? told(words, now.answers, question.questions) : byReader ? [] : told(question.questions, now.answers) };
        }
      }
      return { note: howItEnded(now, earlier) };
    },
    waitsOnSame: (now) => wordsOf(now) !== null,
  });
}

/** Names the `approval_request` entry alone, which stays fixed after resolution even when the sibling entry gains a diff or output. */
export const requestVersionOf = ({ item }: Pick<RequestNow, 'item'>): string | null => (item && 'version' in item ? item.version : null);

/** Names the combined words of an approval and its sibling entry, matching `CardApproval.version`. */
export const versionOf = ({ cardVersion, item }: Pick<RequestNow, 'cardVersion' | 'item'>): string | null =>
  cardVersion ?? requestVersionOf({ item });

/** Sends what a person said to an approval, and returns the note that its card closes with. `mark` names what their page showed. */
export function answerApproval(way: AnswerWay, { requestId, itemId, siblingId = null }: Pick<KeptApproval, 'requestId' | 'itemId' | 'siblingId'>, mark: string,
  answer: ApprovalAnswer): Promise<string> {
  const name = approvalAnswerMark(answer);
  return answerRequest<string>(way, {
    requestId, itemId, siblingId,
    compose(now) {
      const { approval } = now;
      const requestVersion = requestVersionOf(now);
      const cardVersion = versionOf(now);
      if (approval && isAskedAgain(mark, approval.mark)) throw new HostError(ASKED_ONCE_MORE, 409);
      if (approval?.mark !== mark || requestVersion === null || cardVersion === null) return null;
      if (!approval.choices.some(({ decision }) => decision === answer.decision) || (answer.feedback && !approval.takesReason)) {
        throw new HostError('T3 does not offer this answer.', 400);
      }
      const triedMark = approvalTriedMark(requestVersion, cardVersion, approval.mark);
      const got = howApprovalEnded({ status: 'resolved', createdAt: now.createdAt, ...answer }, { mark: triedMark, answers: name }, requestVersion);
      return { answer, mark: triedMark, chosen: answer, name, got };
    },
    over(now, earlier) {
      const note = howApprovalEnded(now, earlier, requestVersionOf(now));
      // Another page may have sent what T3 has, and the person chose something else here.
      return note.endsWith('_in_dusk') && earlier?.answers === name ? { got: note } : { note };
    },
    waitsOnSame: (now) => now.approval?.mark === mark,
  });
}
