import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { REPLY_MAX_CHARS, type DashboardSnapshot, type FlowAnswer, type FlowQuestion, type InboxCard } from '@dusk/shared';
import {
  LEGEND_WORDS, LONG_TEXT, STATE_MEANS, answerStands, forWords, hasGivenUp, isPoint, isWholeAsk, keyOf, linkWords, namedIn, numberOf, onTheWay, placeOf, questionOf,
  threadOf, titleOf, wholeOf, wordsOf, type Entry, type PlacedList, type Point,
} from '@dusk/shared/flow';
import { plainWords } from '@dusk/shared/markdown';
import { ArrowLeft, ArrowUpRight, CornerDownRight, GitPullRequest, X } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { PromptComposer, type ComposerReply, type PromptComposerHandle } from '@/components/composer/PromptComposer';
import { Recommended, RowButton } from '@/components/decision/RowButton';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useSettled } from '@/hooks/useSettled';
import { fullMoment } from '@/lib/comms-words';
import { useWordsToCome } from '@/lib/dictation';
import { readCardDraft } from '@/lib/draft-store';
import { draftNote, flowCardId, flowDraftKey, sendAnswer, takeBack, useDraftNote, writeNote } from '@/lib/flow-sending';
import { isTypingTarget } from '@/lib/key-scope';
import { toast } from '@/components/liquid-glass/glass-toast';
import { cn } from '@/lib/utils';
import { StepRail } from './FlowParts';
import './flow.css';

export interface FlowCardOwn {
  snapshot: DashboardSnapshot;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** False while a window lies over the page. */
  keysEnabled: boolean;
}

const nothing = () => undefined;

/** What is typed for a question, in every window, and how it goes out. */
function useFlowReply(key: string, send: (answer?: string) => boolean): ComposerReply {
  const note = useDraftNote(key);
  return {
    place: flowCardId(key), note, setNote: (words) => writeNote(key, words), hasNote: note.trim() !== '', open: true, maxChars: REPLY_MAX_CHARS, submit: () => send(),
    files: [], uploads: {}, setFiles: nothing, addFiles: nothing, retryUpload: nothing, askChangedLine: null, lane: null, setLane: nothing, history: [],
  };
}

/** The reply field belongs to a card. This one stands for the question, and no list shows it. */
const cardOf = (entry: Entry): InboxCard => ({
  id: flowCardId(keyOf(entry)), fingerprint: flowCardId(keyOf(entry)), kind: 'decision', status: 'open', title: titleOf(entry), summary: titleOf(entry), body: '', items: [],
  workspace: 'flow', threadId: null, threadTitle: null, threadLink: null, metadata: {}, priority: 'normal', basePriority: 'normal', score: 0, recommendedDefault: null,
  defaultDeadlinePkt: null, reversibleDefault: false, sourceRef: null, sender: null, channel: null, buriedTurns: 0, askMessageId: null, askCreatedAt: '', snoozedUntil: null,
  resolvedAt: null, resolutionNote: null, appliedRuleIds: [], updatedAt: '',
});

/** The entry of an open card. One can leave the list while somebody types for it. Its card stays then with the list it was in, and says so. */
export function useKept(key: string | null, found: Entry | undefined, list: PlacedList): { entry: Entry; list: PlacedList; isGone: boolean } | null {
  const before = useRef<{ key: string; entry: Entry; list: PlacedList } | null>(null);
  useEffect(() => { before.current = key !== null && found ? { key, entry: found, list } : key === null ? null : before.current; }, [key, found, list]);
  if (found) return { entry: found, list, isGone: false };
  const last = before.current;
  return key !== null && last?.key === key && draftNote(readCardDraft(flowDraftKey(keyOf(last.entry)))) ? { ...last, isGone: true } : null;
}

/** How many days ago, by the calendar. An answer that does not stand any more is a day old at least. */
export function daysAgo(at: string, nowMs: number): string {
  const midnight = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(nowMs) - midnight(Date.parse(at))) / 86_400_000);
  return days <= 1 ? 'yesterday' : `${days} days ago`;
}

/** What the person answered: the pressed answer and their own words. */
const Given = ({ answer, words }: Pick<FlowAnswer, 'answer' | 'words'>) => (
  <>
    {answer !== undefined && <p className="flow-given">{answer}</p>}
    {words && <p className="flow-given-words">“{words.trim()}”</p>}
  </>
);

/** A question in its box: what it asks, what more it says, what the agent suggests, and what can be done with it. */
function Question({ entry, asks, list, roomy, children }: { entry: Entry; asks: FlowQuestion; list: PlacedList; roomy: boolean; children?: ReactNode }) {
  const { asks: ask, rest } = wordsOf(entry, asks);
  const more = namedIn(rest, entry, list).text;
  return (
    <section data-flow-question className="flow-question" data-roomy={roomy || undefined}>
      <h3>{ask}</h3>
      {more && <p>{more}</p>}
      {asks.advice && <p>The agent suggests: {asks.advice}</p>}
      {children}
    </section>
  );
}

/** The card of an entry: its question with the answers, what is wrong, where it stands, and who gets what the person writes. */
export function FlowCard({ entry, list, answer, nowMs, own, phone, back = 'Back to Flow', within = false, isGone = false, takesFocus = false, onClose, onAnswered, answerOf }: {
  entry: Entry;
  list: PlacedList;
  /** The newest answer to it. */
  answer: FlowAnswer | undefined;
  nowMs: number;
  own: FlowCardOwn;
  phone: boolean;
  back?: string;
  /** It lies on the card of a question that names it. */
  within?: boolean;
  /** The list does not have it any more, and something is typed for it. */
  isGone?: boolean;
  /** The keyboard goes on here. */
  takesFocus?: boolean;
  onClose: () => void;
  onAnswered: () => void;
  answerOf: (entry: Entry) => FlowAnswer | undefined;
}) {
  const key = keyOf(entry);
  const asks = questionOf(entry, list);
  const thread = threadOf(entry, list);
  const named = useMemo(() => (asks ? namedIn(asks.question, entry, list).groups : []), [asks, entry, list]);
  const by = list.from ?? 'The program';
  const card = useMemo(() => cardOf(entry), [entry]);
  const composer = useRef<PromptComposerHandle>(null);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (takesFocus) head.current?.focus({ preventScroll: true }); }, [takesFocus]);

  /** One of the points that the question names. It lies over this card, which stays as it is, with what was typed. */
  const [seenId, setSeen] = useState<string | null>(null);
  const seen = useKept(seenId, seenId === null ? undefined : list.entries.get(seenId), list);
  const pressed = useRef<HTMLElement | null>(null);
  const goBack = () => { setSeen(null); requestAnimationFrame(() => pressed.current?.focus({ preventScroll: true })); };
  useEffect(() => {
    if (!within || seen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isTypingTarget(event.target) || document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [within, seen, onClose]);

  // On a phone the back gesture leads to the question first, and not past it to the list
  useBackLayer(BACK.about, phone && within, onClose);

  const stands = Boolean(answer && answerStands(answer, nowMs));
  const isOpen = !stands && thread !== null && !isGone;
  // The next question opens in the place of this one, often with the same buttons
  const settled = useSettled(isOpen);
  const speaks = useWordsToCome(card.id);
  const send = (label?: string): boolean => {
    if (!settled()) return false;
    if (speaks) {
      toast.warning('Your words are still being written down', { description: 'Nothing was sent. Answer again in a moment.' });
      return true;
    }
    // As it stands in the box now. The last letter may not be drawn yet
    const words = draftNote(readCardDraft(flowDraftKey(key))).trim();
    if (words.length > REPLY_MAX_CHARS) {
      toast.warning('Message is too long', { description: `Shorten your message to ${REPLY_MAX_CHARS.toLocaleString()} characters or fewer (currently ${words.length.toLocaleString()}).` });
      return false;
    }
    if (label === undefined && !words) return false;
    const reason = entry.why?.reason;
    sendAnswer({ ...(entry.ask ? { ask: entry.ask.id } : { entry: entry.id, ...(reason && { reason }) }), ...(label !== undefined && { answer: label }), ...(words && { words }) });
    onAnswered();
    return true;
  };
  const reply = useFlowReply(key, send);

  const product = isPoint(entry) ? list.products.find(({ id }) => id === entry.product) : undefined;
  const isStuck = isPoint(entry) && entry.state === 'stuck';
  /** What the list says of it. A reason without words of its own says no more than the state, unless it is stuck. */
  const says = entry.why?.text ?? (entry.why?.reason && (!isPoint(entry) || isStuck) ? `${entry.why.reason.replace(/\.$/, '')}.` : null);
  const saysHead = !isPoint(entry) || isStuck ? 'What is wrong' : !says ? 'Its work' : entry.state === 'waiting' ? 'Why it waits' : `What ${list.from ?? 'the program'} says`;
  /** Where it stands, in words. Nothing where nobody knows more than the list says. */
  const standsWords = (): string => {
    if (isWholeAsk(entry)) return '';
    const time = entry.since && forWords(entry.since, nowMs);
    if (!isPoint(entry)) return [hasGivenUp(entry) && `${by} gave up on it.`, time && `Nothing has moved for ${time}.`].filter(Boolean).join(' ');
    const moved = time ? ` for ${time}` : '';
    if (entry.state === 'stuck') return entry.step && product ? `Stuck${moved} ${onTheWay(product.steps, entry.step)}.` : `Stuck${moved}. Its step is not known.`;
    const means = entry.state === 'waiting' && entry.ask && !stands ? 'It waits for your answer.' : STATE_MEANS[entry.state];
    return `${LEGEND_WORDS[entry.state]}. ${means}${time ? ` It last moved ${time} ago.` : ''}`;
  };
  const where = standsWords();

  return (
    <div data-flow-card={entry.id} className="relative flex min-h-0 flex-1 flex-col">
      <div inert={seen !== null} className="isolate flex min-h-0 flex-1 flex-col [container-type:inline-size]">
        <header data-card-header className={cn('flow-card-head', phone && 'gap-0.5! pl-1! pt-[max(6px,var(--edge-top,env(safe-area-inset-top)))]')}>
          {(phone || within) && <Button type="button" size="icon-compact" variant="ghost" aria-label={back} className="shrink-0" onClick={onClose}><ArrowLeft /></Button>}
          <div className="min-w-0 flex-1">
            <h2 ref={head} tabIndex={-1} data-long={entry.title.length > LONG_TEXT || undefined}>{isWholeAsk(entry) ? wholeOf(entry, list) : plainWords(entry.title)}</h2>
            <p><span>{placeOf(entry, list)}</span>{numberOf(entry) && <span className="flow-number">{numberOf(entry)}</span>}</p>
          </div>
          {!phone && !within && <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" className="shrink-0" onClick={onClose}><X /></Button>}
        </header>

        <div role="region" aria-label="The question and what is known of it" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-3 pb-4">
          <div className="mx-auto w-full max-w-[820px]">
            {isGone && <p role="status" className="flow-notice">This is not in the list any more, so nothing can be sent. What you typed is below.</p>}
            {answer?.state === 'back' && !isGone && (
              <div role="status" className="flow-notice" data-bad="">
                <b>Your answer did not get through.</b> {answer.why}
                <Given {...answer} />
              </div>
            )}
            {answer && !stands && answer.state !== 'back' && !isGone && (
              <div className="flow-notice" title={fullMoment(answer.at)}>
                <b>You answered this {daysAgo(answer.at, nowMs)}.</b> It is still in the list.
                <Given {...answer} />
              </div>
            )}
            {asks && (
              <Question entry={entry} asks={asks} list={list} roomy={phone}>
                {isOpen && (
                  <>
                    <p>Nothing happens until you answer.</p>
                    <div className={cn('mt-2.5 flex flex-wrap items-center', phone ? 'gap-2' : 'gap-1.5')}>
                      {[...asks.answers].sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended))).map(({ label, recommended }) => (
                        <RowButton key={label} roomy={phone} wraps variant={recommended ? 'primary' : 'tertiary'} data-flow-answer={label} onClick={() => send(label)}>
                          {label}{recommended && <Recommended />}
                        </RowButton>
                      ))}
                      <RowButton roomy={phone} variant={asks.answers.length > 0 ? 'ghost' : 'tertiary'} data-flow-own-words onClick={() => composer.current?.focus()}>
                        {asks.answers.length > 0 ? 'Something else' : 'Answer'}
                      </RowButton>
                    </div>
                  </>
                )}
              </Question>
            )}
            {answer && stands && (
              <section data-flow-answered className="flow-answer">
                <h3>{asks ? 'Your answer' : 'You wrote'}</h3>
                <Given {...answer} />
                <p title={fullMoment(answer.at)}>
                  {answer.state === 'sent' ? 'Sent' : 'On its way'}{thread && ` to the thread “${thread.name}”`}.
                  {answer.state === 'waiting' && <Button type="button" size="compact" variant="ghost" className="ml-1" onClick={() => void takeBack(answer.id)}>Undo</Button>}
                </p>
              </section>
            )}
            <div className="flow-about" data-first={(!asks && !(answer && stands)) || undefined}>
              {named.map(({ words, points }) => (
                <section key={words}>
                  <h3>{words || (points.length === 1 ? 'The point it names' : 'The points it names')}</h3>
                  <ul className="flow-named">
                    {points.map((point: Point) => (
                      <li key={point.id}>
                        <button type="button" className="focus-ring-on-top" onClick={(event) => { pressed.current = event.currentTarget; setSeen(point.id); }}>
                          <i data-state={point.state} aria-hidden /><b>{plainWords(point.title.slice(0, 400))}</b><span>{LEGEND_WORDS[point.state]} · {point.id}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {(says || entry.link || isStuck) && (
                <section>
                  <h3>{saysHead}</h3>
                  {says ? <p>{says}</p> : isStuck && <p>The list gives no reason.</p>}
                  {entry.link && (
                    <a href={entry.link} target="_blank" rel="noopener noreferrer"><GitPullRequest className="size-3.5" strokeWidth={1.8} aria-hidden />{linkWords(entry.link)}<ArrowUpRight className="size-3.5" strokeWidth={1.8} aria-hidden /></a>
                  )}
                </section>
              )}
              {where && (
                <section>
                  <h3>Where it stands</h3>
                  <p title={entry.since && fullMoment(entry.since)}>{where}</p>
                  {isPoint(entry) && product && entry.step && product.steps.length > 1 && <StepRail steps={product.steps} at={entry.step} stuck={isStuck} />}
                </section>
              )}
              {entry.title.length > LONG_TEXT && !isWholeAsk(entry) && (
                <section>
                  <h3>In full</h3>
                  <p className="flow-full">{plainWords(entry.title)}</p>
                </section>
              )}
              {isGone && <section><h3>What you typed</h3><p className="flow-full">{reply.note}</p></section>}
            </div>
          </div>
        </div>

        {isOpen && (
          <div data-flow-dock className="flex max-h-[62%] shrink-0 flex-col overflow-y-auto overscroll-contain border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2 pb-[max(8px,env(safe-area-inset-bottom))]">
            <div className="mx-auto w-full max-w-[820px]">
              <PromptComposer
                ref={composer}
                card={card}
                reply={reply}
                wordsOnly
                snapshot={own.snapshot}
                onSnapshot={own.onSnapshot}
                keysEnabled={own.keysEnabled && !seen}
                placeholder={asks ? 'Add a note, or answer in your own words' : 'Write to the thread'}
                label={asks ? 'Your answer' : 'What you write'}
              />
              <p className="flow-to"><CornerDownRight className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />{asks ? 'Your answer' : 'What you write'} goes to the thread “{thread.name}”.</p>
            </div>
          </div>
        )}
        {!thread && asks && !isGone && <p className="flow-nowhere">An answer has nowhere to go. The list names no thread for it.</p>}
      </div>
      {seen && (
        <div className="absolute inset-0 z-10 flex flex-col bg-[var(--surface)]">
          <FlowCard key={seen.entry.id} {...seen} answer={answerOf(seen.entry)} answerOf={answerOf} nowMs={nowMs} own={own} phone={phone} within takesFocus back="Back to the question" onClose={goBack} onAnswered={goBack} />
        </div>
      )}
    </div>
  );
}
