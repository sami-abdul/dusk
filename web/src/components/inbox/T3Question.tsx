import { useEffect } from 'react';
import { ExternalLink } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import type { CardQuestion, T3Drafts, ToldAnswer } from '@dusk/shared/t3-asks';
import { InTheBrowser } from '@/components/inbox/InTheBrowser';
import { QuestionForm, ToldAnswers } from '@/components/inbox/QuestionForm';
import { Button } from '@/components/ui/button';
import { ApiError, api, replyFailure } from '@/lib/api';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { clearScopedDraft, scopedDraftKey } from '@/lib/draft-store';
import type { Source } from '@/lib/environments-api';
import { threadWords, useOpenInT3 } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const sourceOf = (card: Pick<InboxCard, 'metadata'>) => card.metadata.environment as Source | undefined;

/** The question of T3 that a card shows, or null for any other card. */
export function questionOf(card: Pick<InboxCard, 'metadata'>): CardQuestion | null {
  const question = card.metadata.t3Question as CardQuestion | undefined;
  return question && Array.isArray(question.questions) ? question : null;
}

/** Whether T3 itself waits on the person here. It takes an answer to what it asks, and no message. */
export const asksInT3 = (card: Pick<InboxCard, 'metadata'>): boolean =>
  Boolean(card.metadata.t3Question || card.metadata.t3RuntimeRequest || sourceOf(card)?.request);

/** Notes of a question that takes no answer any more. */
const OVER = ['answered_in_t3', 't3_request_cancelled', 't3_request_expired'];

/** What was answered, maybe elsewhere. What was typed here for a question that is over stays in this browser no longer. */
function Ended({ told, note, draftKey }: { told: readonly ToldAnswer[]; note: string | null; draftKey: string }) {
  const isOver = told.length > 0 || OVER.includes(note ?? '');
  useEffect(() => { if (isOver) clearScopedDraft(draftKey); }, [isOver, draftKey]);
  return <ToldAnswers told={told} />;
}

/** The card of a question that T3 waits on: its form while it is open, and then what was answered. */
export function T3Question({ card, question, online, onSnapshot }: {
  card: InboxCard; question: CardQuestion; online: boolean; onSnapshot(snapshot: DashboardSnapshot): void;
}) {
  const draftKey = scopedDraftKey(`${card.workspace}::${card.id}`, 't3-user-input', question.requestId);
  if (card.status !== 'open') return <Ended told={question.told ?? []} note={card.resolutionNote} draftKey={draftKey} />;
  const source = sourceOf(card);
  const away = !online ? BRAND.name : (card as Partial<Source>).stale && source ? source.environmentName : null;
  const send = async (answers: T3Drafts) => {
    try {
      const { snapshot } = await api.answerCard(card.id, question, answers);
      // The answered card closes and the next one opens, so the page says it where it stays.
      cardToast.success(source ? `Answer sent to ${source.environmentName}` : 'Answer sent', cardToastRef(card));
      onSnapshot(snapshot);
    } catch (error) {
      // The card is no longer what the person answered, or it says on every page that an answer may have arrived.
      if ((error instanceof ApiError && error.status === 409) || replyFailure(error).mayHaveArrived) void api.getSnapshot().then(onSnapshot, () => undefined);
      throw error;
    }
  };
  return <QuestionForm question={question} draftKey={draftKey}
    waits={!source?.readOnly} onSend={send}
    blocked={source?.readOnly ? <p data-read-only>{source.environmentName} can be read, but not answered from here.{' '}
      <a className="text-brand-ink" href="?view=settings&tab=connections">Allow answers in Connections</a></p>
      : away ? `${away} cannot be reached right now. What you choose is kept, and you can send it once it is back.` : null} />;
}

/** Stands in place of the reply box where there is no form for what T3 asks. `why`: what keeps it from this card. */
export function AnswerInT3({ why, threadLink }: { why: string | null; threadLink: string | null }) {
  const { link, inBrowser, place } = useOpenInT3()(threadLink);
  return <div data-answer-in-t3 className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm text-ink">
    <p>{why ? `${why} Answer it in ${place ?? 'T3'}.` : `Answer this one in ${place ?? 'T3'}.`}</p>
    {link && <Button asChild variant="secondary" trailingIcon={ExternalLink}>
      <a {...link}>{threadWords(inBrowser)}</a>
    </Button>}
    <InTheBrowser link={inBrowser} />
  </div>;
}
