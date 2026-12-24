import type { SignInAnswer, SignInField } from '@dusk/shared/t3-sign-ins';
import type { T3HostAdapter } from './adapter.js';
import { NO_WORD, notTaken } from './answer-question.js';
import { NOT_PENDING } from './asks.js';
import { whyClosed } from './linked-cards.js';
import { signInEnd } from './questions.js';
import { HostError, NoLongerAsked, UnknownOutcome, type SignIn, type StreamEvent } from './types.js';

/** What a person reads when T3 asks for something else by now than their page shows. */
export const ASKS_ANEW = 'T3 changed what it asks for. Read it again, then answer.';

/** What it takes to answer the sign-in of a card over the link to its machine. */
export interface SignInWay {
  adapter: Pick<T3HostAdapter, 'signIn' | 'answerSignIn'>;
  machine: string;
  threadId: string;
  /** T3's ID of the request, and the mark of the words that the person read. */
  id: string;
  mark: string;
  /** Tells the inbox what T3 said meanwhile. */
  news(event: StreamEvent): void;
}

/** What T3 gets of an answer, as its own page sends it: without blanks around a value or fields left empty. Null when one that it needs is empty. */
function toSend(fields: readonly SignInField[], given: SignInAnswer): SignInAnswer | null {
  if (given.type === 'decline') return given;
  const isOne = fields.length === 1 && fields[0].name === null;
  if ('secret' in given) {
    const secret = given.secret.trim();
    return isOne && secret ? { type: 'save', secret } : null;
  }
  const asked = new Set(fields.map(({ name }) => name));
  const values = new Map(Object.entries(given.values).map(([name, value]) => [name, value.trim()] as const).filter(([, value]) => value));
  const isEnough = values.size > 0 && fields.every(({ name, isOptional }) => isOptional || values.has(name!));
  return isEnough && !isOne && [...values.keys()].every((name) => asked.has(name)) ? { type: 'save', values: Object.fromEntries(values) } : null;
}

/**
 * Hands T3 what a person gives for a sign-in. It goes out only while T3 says just now that it waits for the very request
 * that their page showed. Nothing here keeps what they typed, sends it a second time or repeats it in an error. It fails
 * with an `UnknownOutcome` when it may have arrived, and with `NoLongerAsked` when T3 waits for something else by now or for
 * nothing, or its agent has stopped. After any other error T3 did not take it and still waits for it.
 */
export async function answerSignIn({ adapter, machine, threadId, id, mark, news }: SignInWay, given: SignInAnswer): Promise<void> {
  /** Whether T3 waits for the very thing that the card showed. */
  const waits = (now: SignIn | null): now is SignIn => now?.state === 'pending' && now.form?.mark === mark;
  /** The card goes by it, which the person looks at next. */
  const tell = (now: SignIn | null) => news(now ? { type: 'sign-in.updated', threadId, item: now } : { type: 'sign-in.gone', threadId, id });
  /** It does not wait for that any more. */
  const over = (now: SignIn | null) => {
    tell(now);
    return new NoLongerAsked(now?.state === 'pending' ? ASKS_ANEW : whyClosed(now ? signInEnd(now.state) : NOT_PENDING, machine), 409);
  };
  let isOut = false;
  try {
    await adapter.answerSignIn(threadId, id, (now) => {
      if (now === undefined) throw new HostError(notTaken(machine), 409);
      if (!waits(now)) throw over(now);
      const answer = toSend(now.words.fields, given);
      if (!answer) throw new HostError('A field that T3 needs is still empty.', 400);
      isOut = true;
      return answer;
    });
  } catch (error) {
    if (!isOut || !(error instanceof HostError) || error instanceof UnknownOutcome || error.status !== 502) throw error;
    // T3 said no. How the request stands now says more than its reason, but for one.
    const now = await adapter.signIn(threadId, id).catch(() => undefined);
    // A T3 that stops breaks off what it was doing without a reason, and may have taken the answer before. When it says that
    // it has one like it, that can be this one or somebody else's.
    if (error.said === undefined && (now === undefined || now?.state === (given.type === 'save' ? 'saved' : 'declined'))) {
      if (now) tell(now);
      throw new UnknownOutcome(NO_WORD, 503);
    }
    if (now !== undefined && !waits(now)) throw over(now);
    if (error.said === 'agent_stopped') throw new NoLongerAsked('The agent that asked has stopped, so it takes no answer any more.', 409);
    throw new HostError(notTaken(machine), 409);
  }
}
