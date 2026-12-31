import { useCallback, useState, type ReactNode } from 'react';
import type { FlowState, InboxCard } from '@dusk/shared';
import { LONG_TEXT, answerKey, answerStands, askedIn, keyOf, placeList, type Entry, type OnFlowCard } from '@dusk/shared/flow';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { DayField, NotNowMenu, useDayField } from '@/components/decision/NotNow';
import type { AsksUntil } from '@/components/decision/DecisionRow';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { cardSource } from '@/lib/card-kinds';
import { moveCards } from '@/lib/card-moves';
import { closedAt } from '@/lib/closed-reason';
import { fullMoment, plannedWords } from '@/lib/comms-words';
import { useFlowAnswers } from '@/lib/flow-sending';
import { cn } from '@/lib/utils';
import { FlowCard, InFull, useKept, type FlowCardOwn } from './FlowCard';
import { useFlowList } from './useFlowList';
import './flow.css';

interface FlowAskProps {
  card: InboxCard & { metadata: OnFlowCard };
  /** Missing for a moment after a start of the server. */
  state: FlowState | undefined;
  nowMs: number;
  phone: boolean;
  own: FlowCardOwn;
  onBack: () => void;
}

const BACK_TO = 'Back to Needs you';
const nothing = () => undefined;
const NO_LIST = placeList({ made: '', threads: [], products: [], points: [], questions: [], groups: [], changes: [] });

/** A question of the list as its card in Needs you: the same card as on the page of Flow, found by the ID of its question. */
export function FlowAsk({ state, ...props }: FlowAskProps) {
  return (
    <div data-card-detail data-flow-ask={props.card.metadata.flowAsk} data-card-id={props.card.id} className="flex min-h-0 flex-1 flex-col">
      {state ? <Listed {...props} state={state} /> : <Stored {...props} />}
    </div>
  );
}

function Listed({ state, ...props }: FlowAskProps & { state: FlowState }) {
  const { card, nowMs, phone, own, onBack } = props;
  const { shown, ...newest } = useFlowList(state.rev);
  const { failed, loading, again } = newest;
  const answers = useFlowAnswers(state);
  const answerOf = useCallback((entry: Entry) => answers.get(keyOf(entry)), [answers]);
  const key = answerKey({ ask: card.metadata.flowAsk });
  const list = shown?.list;
  const kept = useKept(key, list?.asks.get(card.metadata.flowAsk), list ?? NO_LIST);
  const answer = answers.get(key);
  const isOpen = card.status === 'open' || card.status === 'snoozed';
  // What is closed shows what was answered. The list has that only as long as the answer stands. Somebody who writes keeps the card,
  // also in the moment in which the question is closed already and the list without it is still on its way
  if (list && kept && (isOpen || kept.held || kept.has || (answer && answerStands(answer, nowMs)))) {
    return (
      <FlowCard {...kept} newest={list} reading={newest} answer={answer} answerOf={answerOf} nowMs={nowMs} own={own} phone={phone} back={BACK_TO} inList onClose={onBack} onAnswered={nothing}
        above={card.status === 'snoozed' && <PutOff card={card} nowMs={nowMs} own={own} />}
        notNow={card.status === 'open' && <NotNow card={card} phone={phone} own={own} />} />
    );
  }
  return (
    <Stored {...props}>
      {isOpen && (failed !== null ? (
        <div role="alert" className="flow-notice flow-held">
          <p><b>The list could not be read.</b> {failed}</p>
          <Button type="button" size="compact" variant="secondary" loading={loading} onClick={again}>Try again</Button>
        </div>
      ) : <p role="status" className="flow-notice">{shown?.rev === state.rev ? 'This is not in the list any more.' : 'Reading the list'}</p>)}
    </Stored>
  );
}

/** What the server keeps of a question, for as long as the list is not there or does not have it. */
function Stored({ card, nowMs, phone, onBack, children }: Omit<FlowAskProps, 'state' | 'own'> & { children?: ReactNode }) {
  const { asks, rest } = askedIn(card.body || card.summary);
  const place = cardSource(card);
  const { title } = card;
  const [answer, ...words] = (card.status === 'done' && card.resolutionNote?.split('\n')) || [];
  return (
    <div data-flow-stored className="flex min-h-0 flex-1 flex-col">
      <header data-card-header className={cn('flow-card-head', phone && 'gap-0.5! pl-1! pt-[max(6px,var(--edge-top,env(safe-area-inset-top)))]')}>
        <Button type="button" size="icon-compact" variant="ghost" aria-label={BACK_TO} className={cn('shrink-0', !phone && 'lg:hidden')} onClick={onBack}><ArrowLeft /></Button>
        <div className="min-w-0 flex-1">
          <h2 data-long={title.length > LONG_TEXT || undefined}>{title}</h2>
          {place !== title && <p>{place}</p>}
        </div>
      </header>
      <div role="region" aria-label="The question" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-3 pb-4">
        <div className="mx-auto w-full max-w-[820px]">
          {card.status === 'snoozed' && <p className="flow-notice">{putOff(card, nowMs)}</p>}
          {children}
          <section data-flow-question className="flow-question" data-roomy={phone || undefined}>
            <h3>{asks}</h3>
            {rest && <p>{rest}</p>}
          </section>
          {answer && (
            <section data-flow-answered className="flow-answer">
              <h3>Your answer</h3>
              <p className="flow-given">{answer}</p>
              {words.length > 0 && <p className="flow-given-words">{words.join('\n')}</p>}
              <p>{fullMoment(closedAt(card))}</p>
            </section>
          )}
          {title.length > LONG_TEXT && <div className="flow-about"><InFull text={title} /></div>}
        </div>
      </div>
    </div>
  );
}

/** Moves the card, with a notice that takes it back. */
function useMove({ card, own }: Pick<FlowAskProps, 'card' | 'own'>) {
  const { busyAction, runAction } = useActionFeedback();
  return {
    moving: busyAction('status'),
    move: (to: 'open' | 'snoozed', snoozedUntil?: string) => void runAction('status', to, () => moveCards([card], to, { show: own.onSnapshot, snoozedUntil })),
  };
}

const putOff = (card: InboxCard, nowMs: number) => `You put this off until ${plannedWords(card.snoozedUntil, nowMs)}.`;

function PutOff({ card, nowMs, own }: Pick<FlowAskProps, 'card' | 'nowMs' | 'own'>) {
  const { moving, move } = useMove({ card, own });
  return (
    <div data-flow-put-off className="flow-notice flow-held">
      <p>{putOff(card, nowMs)}</p>
      <Button type="button" size="compact" variant="secondary" loading={moving !== null} onClick={() => move('open')}>Bring it back now</Button>
    </div>
  );
}

/** "Not now" as on other cards. Nobody can tell the program behind the list to wait, so the card itself goes away until that day. */
function NotNow({ card, phone, own }: Pick<FlowAskProps, 'card' | 'phone' | 'own'>) {
  const { moving, move } = useMove({ card, own });
  const [asks, setAsks] = useState<AsksUntil | null>(null);
  const { field, wants, onButtonFocus } = useDayField();
  const until = (day: string | null) => { if (day) move('snoozed', new Date(`${day}T09:00`).toISOString()); };
  return (
    <>
      <NotNowMenu
        until={undefined}
        open={asks === 'menu'}
        onOpenChange={(open) => setAsks((now) => (open ? 'menu' : now === 'menu' ? null : now))}
        buttonRef={null}
        roomy={phone}
        loading={moving !== null}
        disabled={moving !== null}
        does="It waits in Later until 09:00 on that day. The agent hears nothing of it."
        needsDay
        onPick={until}
        onOtherDay={() => { wants(); setAsks('day'); }}
        onTakeBack={nothing}
        onFocus={onButtonFocus}
      />
      {asks === 'day' && <div className="w-full"><DayField roomy={phone} disabled={moving !== null} day={null} inputRef={field} onPick={until} onBack={() => setAsks(null)} /></div>}
    </>
  );
}
