import { useContext } from 'react';
import { ExternalLink } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import type { CardQuestion, T3Drafts } from '@dusk/shared/t3-asks';
import type { CardSignIn } from '@dusk/shared/t3-sign-ins';
import { InTheBrowser } from '@/components/inbox/InTheBrowser';
import { QuestionForm, ToldAnswers } from '@/components/inbox/QuestionForm';
import { Button } from '@/components/ui/button';
import { answerT3 } from '@/lib/answer-t3';
import { api } from '@/lib/api';
import { answerDraftKey } from '@/lib/draft-store';
import { onDuskComputer } from '@/lib/dusk-computer';
import type { Source } from '@/lib/environments-api';
import { T3State, threadWords, useOpenInT3 } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const CONNECTIONS = '?view=settings&tab=connections';
/** The machine that a card comes from over its link. None for a card that this computer reads by itself. */
export const sourceOf = (card: Pick<InboxCard, 'metadata'>) => card.metadata.environment as Source | undefined;

/** The question of T3 that a card shows, or null for any other card. */
export function questionOf(card: Pick<InboxCard, 'metadata'>): CardQuestion | null {
  const question = card.metadata.t3Question as CardQuestion | undefined;
  return question && Array.isArray(question.questions) ? question : null;
}

/** Whether T3 itself waits on the person here. It takes an answer to what it asks, and no message. */
export const asksInT3 = (card: Pick<InboxCard, 'metadata'>): boolean =>
  Boolean(card.metadata.t3Question || card.metadata.t3RuntimeRequest || sourceOf(card)?.request);

/** What cannot be reached on the way to the T3 that asks on a card, or null. A T3 that is in no connection may run all the same. */
export function useOutOfReach(card: InboxCard, online: boolean): string | null {
  const own = useContext(T3State)?.machines.find(({ thisDevice }) => thisDevice);
  const source = sourceOf(card);
  if (!online) return BRAND.name;
  if (source) return (card as Partial<Source>).stale ? source.environmentName : null;
  return !own || own.state === 'connected' || own.state === 'read_only' ? null : 'T3';
}

/**
 * The card of a question that T3 waits on: its form while it is open, and then what was answered. `askId`: the ID that
 * the server knows the question by, when it stands in the card that its agent works on.
 */
export function T3Question({ card, askId = card.id, question, online, onSnapshot }: {
  card: InboxCard; askId?: string; question: CardQuestion; online: boolean; onSnapshot(snapshot: DashboardSnapshot): void;
}) {
  const away = useOutOfReach(card, online);
  if (card.status !== 'open') return <ToldAnswers told={question.told ?? []} />;
  const source = sourceOf(card);
  const send = (answers: T3Drafts) => answerT3(card, api.answerCard(askId, question, answers),
    source ? `Answer sent to ${source.environmentName}` : 'Answer sent', onSnapshot);
  return <QuestionForm question={question} draftKey={answerDraftKey({ ...card, id: askId }, question.requestId)}
    waits={!source?.readOnly} onSend={send}
    blocked={source?.readOnly ? <p data-read-only>{source.environmentName} can be read, but not answered from here.{' '}
      <a className="text-brand-ink" href={CONNECTIONS}>Allow answers in Connections</a></p>
      : away ? `${away} cannot be reached right now. What you choose is kept, and you can send it once it is back.` : null} />;
}

/**
 * Stands in place of the reply box where there is no form for what T3 asks. `why`: what keeps it from this card, and `act`
 * what to do in T3 then. `kept`: why T3 takes no answer from here at all, on `machine` or, without a name, on the computer
 * this app runs on.
 */
export function AnswerInT3({ why, act = 'Answer it', kept, machine = null, threadLink }: {
  why: string | null; act?: string; kept?: CardSignIn['kept']; machine?: string | null; threadLink: string | null;
}) {
  const { link, inBrowser, place } = useOpenInT3()(threadLink);
  const there = `answer it in ${place ?? 'T3'}.`;
  const here = onDuskComputer() ? 'this computer' : `the computer that runs ${BRAND.name}`;
  return <div data-answer-in-t3 className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm text-ink">
    {kept === 'read_only' ? <p data-read-only>{machine ?? `T3 on ${here}`} can be read, but not answered from here.{' '}
      <a className="text-brand-ink" href={CONNECTIONS}>Allow answers in Connections</a>, or {there}</p>
      : kept ? <p><a className="text-brand-ink" href={CONNECTIONS}>Connect {machine ?? here} in Connections</a> to answer it here, or {there}</p>
      : <p>{why ? `${why} ${act} in ${place ?? 'T3'}.` : `Answer this one in ${place ?? 'T3'}.`}</p>}
    {link && <Button asChild variant="secondary" trailingIcon={ExternalLink}>
      <a {...link}>{threadWords(inBrowser)}</a>
    </Button>}
    <InTheBrowser link={inBrowser} />
  </div>;
}
