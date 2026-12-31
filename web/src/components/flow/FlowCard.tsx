import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { REPLY_MAX_CHARS, type DashboardSnapshot, type FlowAnswer, type FlowQuestion, type InboxCard } from '@dusk/shared';
import {
  LEGEND_WORDS, LONG_TEXT, STATE_MEANS, answerKey, answerStands, asRead, forWords, hasGivenUp, isPoint, isWholeAsk, keyOf, linkWords, namedIn, numberOf, onTheWay, placeOf, questionOf,
  threadOf, titleOf, wholeOf, wordsOf, type Entry, type PlacedList, type Point,
} from '@dusk/shared/flow';
import { ArrowLeft, ArrowUpRight, CornerDownRight, GitPullRequest, X } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { PromptComposer, type ComposerReply, type PromptComposerHandle } from '@/components/composer/PromptComposer';
import { Recommended, RowButton } from '@/components/decision/RowButton';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useSettled } from '@/hooks/useSettled';
import { fullMoment, startOf } from '@/lib/comms-words';
import { useWordsToCome } from '@/lib/dictation';
import { fieldOf, flowCardId, forget, moveNote, noteNow, placeOfField, sendAnswer, takeBack, useDraftNote, useIsTyped, useNotesOn, watchBox, writeNote } from '@/lib/flow-sending';
import { isTypingTarget } from '@/lib/key-scope';
import { toast } from '@/components/liquid-glass/glass-toast';
import { cn } from '@/lib/utils';
import { StepRail } from './FlowParts';
import type { Newest } from './useFlowList';
import './flow.css';

export interface FlowCardOwn {
  snapshot: DashboardSnapshot;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** False while a window lies over the page. */
  keysEnabled: boolean;
}

const nothing = () => undefined;

/** Where words for an entry are typed: the field of the question that stands there. */
export const fieldAt = ({ id, ask, why }: Entry): string => fieldOf(ask ? { ask: ask.id } : { entry: id, reason: why?.reason });

/** What is typed for a question, in every window, and how it goes out. */
function useFlowReply(field: string, entry: string, send: (answer?: string) => boolean): ComposerReply {
  const note = useDraftNote(field);
  return {
    place: flowCardId(field), note, setNote: (words) => writeNote(field, words, entry), hasNote: note.trim() !== '', open: true, maxChars: REPLY_MAX_CHARS, submit: () => send(),
    files: [], uploads: {}, setFiles: nothing, addFiles: nothing, retryUpload: nothing, askChangedLine: null, lane: null, setLane: nothing, history: [],
  };
}

/** The reply field belongs to a card. This one stands for the question, and no list shows it. */
const cardOf = (entry: Entry): InboxCard => ({
  id: flowCardId(fieldAt(entry)), fingerprint: flowCardId(fieldAt(entry)), kind: 'decision', status: 'open', title: titleOf(entry), summary: titleOf(entry), body: '', items: [],
  workspace: 'flow', threadId: null, threadTitle: null, threadLink: null, metadata: {}, priority: 'normal', basePriority: 'normal', score: 0, recommendedDefault: null,
  defaultDeadlinePkt: null, reversibleDefault: false, sourceRef: null, sender: null, channel: null, buriedTurns: 0, askMessageId: null, askCreatedAt: '', snoozedUntil: null,
  resolvedAt: null, resolutionNote: null, appliedRuleIds: [], updatedAt: '',
});

/** A list that temporarily names nobody does not change what the person read. Keep the last recipient for comparison. */
function isAsRead(entry: Entry, list: PlacedList, named: string | undefined, now: Entry, newest: PlacedList): boolean {
  const next = threadOf(now, newest)?.name;
  return fieldAt(entry) === fieldAt(now) && asRead(questionOf(entry, list), named ?? next) === asRead(questionOf(now, newest), next ?? named);
}

export interface Kept {
  entry: Entry;
  list: PlacedList;
  /** Something is typed for it, and the newest list asks something else there or does not have it any more. */
  held: 'changed' | 'gone' | null;
  /** Something is typed or spoken for it. */
  has?: boolean;
  /** Shows what the newest list has there, with the words in its field. */
  showNow: () => void;
}

/** The entry of an open card. While something is typed or spoken for it, its question stays as it was read, whatever a new list brings. */
export function useKept(key: string | null, found: Entry | undefined, list: PlacedList): Kept | null {
  const before = useRef<{ key: string; entry: Entry; list: PlacedList; isGone: boolean; named: string | undefined } | null>(null);
  const [, draw] = useState(0);
  const last = key !== null && before.current?.key === key ? before.current : null;
  const at = last?.entry ?? found;
  const place = at ? fieldAt(at) : null;
  const typed = useIsTyped(place);
  const speaks = useWordsToCome(place === null ? '' : flowCardId(place));
  const has = typed || speaks;
  const held = !last ? null : !found ? (has || last.isGone ? 'gone' : null) : has && !isAsRead(last.entry, last.list, last.named, found, list) ? 'changed' : null;
  const shown = held ? last : found ? { entry: found, list } : null;
  useEffect(() => {
    before.current = key !== null && shown ? { key, entry: shown.entry, list: shown.list, isGone: held === 'gone', named: threadOf(shown.entry, shown.list)?.name ?? last?.named } : null;
  });
  if (key === null || !shown) return null;
  const showNow = () => {
    if (!found) return;
    before.current = { key, entry: found, list, isGone: false, named: threadOf(found, list)?.name };
    // The person sees them there before anything goes out
    if (held === 'changed') moveNote(place!, fieldAt(found), found.id);
    draw((count) => count + 1);
  };
  return { entry: shown.entry, list: shown.list, held, has, showNow };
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

/** An answer that came back. `words` are those in the field by now, with what was typed since. `covered`: another card lies over it. */
function CameBack({ answer, words = answer.words, isBefore, covered = false }: { answer: FlowAnswer; words?: string; isBefore?: boolean; covered?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => (covered ? undefined : watchBox(answer.id, box.current!)), [answer.id, covered]);
  return (
    <div ref={box} role="status" className="flow-notice" data-bad={answer.unsure ? undefined : ''}>
      <b>{answer.unsure ? 'Not sure it arrived.' : 'Your answer did not get through.'}</b> {answer.why}{isBefore && ' It was for what stood here before.'}
      <Given answer={answer.answer} words={words} />
    </div>
  );
}

/** All of a title of which the head of the card shows the start. */
export const InFull = ({ text }: { text: string }) => (
  <section>
    <h3>In full</h3>
    <p className="flow-full">{text}</p>
  </section>
);

/** Takes words off this browser, and says that nothing brings them back. */
const DeleteHere = ({ onClick }: { onClick: () => void }) => (
  <>
    <Button type="button" size="compact" variant="secondary" onClick={onClick}>Delete</Button>
    <small>Only in this browser, and for good.</small>
  </>
);

/** What somebody answered or wrote for what this entry asked before. It stands beside the question, and never in its field. */
function Before({ entry, field, list, answer, covered }: { entry: Entry; field: string; list: PlacedList; answer: FlowAnswer | undefined; covered: boolean }) {
  const notes = useNotesOn(entry.id).filter((one) => one.field !== field && ![...list.asks.values()].some((other) => fieldAt(other) === one.field));
  const from = answer?.state === 'back' && fieldOf(answer) !== field ? fieldOf(answer) : null;
  return (
    <>
      {from !== null && <CameBack answer={answer!} words={notes.find((one) => one.field === from)?.note} isBefore covered={covered} />}
      {notes.filter((one) => one.field !== from).map((one) => (
        <div key={one.field} className="flow-notice">
          <b>You wrote this for what stood here before.</b>
          <Given words={one.note} />
          <div className="flow-delete mt-1.5"><DeleteHere onClick={() => writeNote(one.field, '')} /></div>
        </div>
      ))}
    </>
  );
}

/** What stands now where somebody answered or wrote. */
export const entryAt = (list: PlacedList, { ask, entry }: Pick<FlowAnswer, 'ask' | 'entry'>): Entry | undefined => (ask === undefined ? list.entries.get(entry ?? '') : list.asks.get(ask));

/** One of several answers that came back, or one whose question is not in the list any more. */
function LostAnswer({ of, entry, answer, onShow, onDelete }: { of: string; entry: Entry | undefined; answer: FlowAnswer | undefined; onShow: (entry: Entry) => void; onDelete: () => void }) {
  const typed = useDraftNote(of);
  const note = typed.trim() && typed;
  const { ask, entry: id } = placeOfField(of);
  const came = answer?.state === 'back';
  return (
    <section data-flow-lost={of}>
      <h3>{entry ? startOf(titleOf(entry), 400) : `${ask ?? id} is not in the list any more`}</h3>
      <div className="mt-1.5">{came ? <CameBack answer={answer} words={note || answer.words} /> : answer ? (
        <>
          <div className="flow-notice"><b>You have answered it since.</b><Given {...answer} /></div>
          {note && <div className="flow-notice"><b>This is still in its field in this browser.</b><Given words={note} /></div>}
        </>
      ) : note ? <div className="flow-notice"><b>You typed this for it.</b><Given words={note} /></div> : <p>Nothing of yours is left here.</p>}</div>
      <div className="flow-delete">
        {entry && <Button type="button" size="compact" variant="secondary" onClick={() => onShow(entry)}>Open the question</Button>}
        {(came || note) && <DeleteHere onClick={() => { forget(of, came ? answer : undefined); onDelete(); }} />}
      </div>
    </section>
  );
}

/** What the person answered or wrote where no question can show it, and several answers that came back at once. */
export function LostCard({ fields, list, answers, phone, onShow, onDelete, onClose }: {
  fields: readonly string[];
  list: PlacedList;
  answers: ReadonlyMap<string, FlowAnswer>;
  phone: boolean;
  onShow: (entry: Entry) => void;
  onDelete: (field: string) => void;
  onClose: () => void;
}) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { head.current?.focus({ preventScroll: true }); }, [fields]);
  return (
    <div data-flow-card="lost" className="flex min-h-0 flex-1 flex-col">
      <header data-card-header className={cn('flow-card-head', phone && 'gap-0.5! pl-1! pt-[max(6px,var(--edge-top,env(safe-area-inset-top)))]')}>
        {phone && <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to Flow" className="shrink-0" onClick={onClose}><ArrowLeft /></Button>}
        <div className="min-w-0 flex-1 self-center"><h2 ref={head} tabIndex={-1}>What you wrote</h2></div>
        {!phone && <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" className="shrink-0" onClick={onClose}><X /></Button>}
      </header>
      <div role="region" aria-label="What you answered" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-3 pb-4">
        <div className="flow-about mx-auto w-full max-w-[820px]" data-first="">
          {fields.map((field) => {
            const place = placeOfField(field);
            const answer = answers.get(answerKey(place));
            return <LostAnswer key={field} of={field} entry={entryAt(list, place)} answer={answer && fieldOf(answer) === field ? answer : undefined} onShow={onShow} onDelete={() => onDelete(field)} />;
          })}
        </div>
      </div>
    </div>
  );
}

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
export function FlowCard({ entry, list, answer, nowMs, own, phone, back = 'Back to Flow', within = false, inList = false, above, notNow, held = null, showNow, newest, reading, takesFocus = false, onField, onClose, onAnswered, answerOf }: Omit<Kept, 'showNow'> & {
  showNow?: () => void;
  /** The list as it is now, where the card still shows the one before. */
  newest: PlacedList;
  /** Whether that one is the newest there is. */
  reading: Newest;
  /** The newest answer to it. */
  answer: FlowAnswer | undefined;
  nowMs: number;
  own: FlowCardOwn;
  phone: boolean;
  back?: string;
  /** It lies on the card of a question that names it. */
  within?: boolean;
  /** It is the card of the list beside it, which has no place without one. Only where the list makes room for it there is a way back. */
  inList?: boolean;
  /** Stands before all else. */
  above?: ReactNode;
  /** Puts the question off. It stands after the answers. */
  notNow?: ReactNode;
  /** The keyboard goes on here. */
  takesFocus?: boolean;
  /** Hears which field opened here, and which one closed. */
  onField?: (field: string, isOpen: boolean) => void;
  onClose: () => void;
  onAnswered: () => void;
  answerOf: (entry: Entry) => FlowAnswer | undefined;
}) {
  const field = fieldAt(entry);
  const asks = questionOf(entry, list);
  useEffect(() => {
    onField?.(field, true);
    return () => onField?.(field, false);
  }, [onField, field]);
  const thread = threadOf(entry, list);
  const named = useMemo(() => (asks ? namedIn(asks.question, entry, list).groups : []), [asks, entry, list]);
  const by = list.from ?? 'The program';
  const card = useMemo(() => cardOf(entry), [entry]);
  const composer = useRef<PromptComposerHandle>(null);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (takesFocus) head.current?.focus({ preventScroll: true }); }, [takesFocus]);

  /** One of the points that the question names. It lies over this card, which stays as it is, with what was typed. */
  const [seenId, setSeen] = useState<string | null>(null);
  const others = seenId === null || newest.entries.has(seenId) ? newest : list;
  const seen = useKept(seenId, seenId === null ? undefined : others.entries.get(seenId), others);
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
  const isGone = held === 'gone';
  const isOpen = !stands && thread !== null && !isGone;
  // Another question opens in the place of this one, often with the same buttons, and a new list can name another thread for it
  const read = useMemo(() => asRead(asks, thread?.name), [asks, thread?.name]);
  const settled = useSettled(`${isOpen} ${field} ${read}`);
  const speaks = useWordsToCome(card.id);
  /** Sends what is typed, with the pressed answer. For a question that is another one by now it shows that one, and sends nothing. */
  const send = (label?: string): boolean => {
    if (speaks) {
      toast.warning('Your words are still being written down', { description: 'Nothing was sent. Answer again in a moment.' });
      return true;
    }
    if (held === 'changed') {
      showNow?.();
      requestAnimationFrame(() => composer.current?.focus());
      return true;
    }
    if (!isOpen || reading.failed !== null || !settled()) return false;
    const words = noteNow(field).trim();
    if (words.length > REPLY_MAX_CHARS) {
      toast.warning('Message is too long', { description: `Shorten your message to ${REPLY_MAX_CHARS.toLocaleString()} characters or fewer (currently ${words.length.toLocaleString()}).` });
      return false;
    }
    if (label === undefined && !words) return false;
    if (reading.late) setWaits({ label, words, read, field });
    else goes(label, words);
    return true;
  };
  const goes = (label: string | undefined, words: string) => {
    const reason = entry.why?.reason;
    sendAnswer({ asRead: read, ...(entry.ask ? { ask: entry.ask.id } : { entry: entry.id, ...(reason && { reason }) }), ...(label !== undefined && { answer: label }), ...(words && { words }) }, entry.id, titleOf(entry));
    onAnswered();
  };
  /** A press on a list that is not the newest. It goes out once that one is here and asks the same of the same thread. */
  const [waits, setWaits] = useState<{ label?: string; words: string; read: string; field: string } | null>(null);
  const waiting = useRef(false);
  waiting.current = waits !== null;
  useEffect(() => {
    if (!waits || (reading.late && reading.failed === null)) return;
    setWaits(null);
    waiting.current = false;
    const isSame = isOpen && !held && reading.failed === null && waits.read === read && waits.field === field;
    if (isSame && waits.words === noteNow(field).trim()) goes(waits.label, waits.words);
    // The card itself says the rest
    else toast.warning('Nothing was sent', isSame ? { description: 'You wrote more since you pressed. Send it again.' } : reading.failed === null && !held && !stands ? { description: 'This has changed in the list. Look at it once more.' } : undefined);
  });
  useEffect(() => () => { if (waiting.current) toast.warning('Nothing was sent', { description: 'The card closed before the newest list was here.' }); }, []);
  const reply = useFlowReply(field, entry.id, send);
  // Without its field the next letters would be keys of the page
  const hasField = isOpen || isGone || reply.note !== '' || speaks;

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
  const isLong = !isWholeAsk(entry) && entry.title.length > LONG_TEXT;

  return (
    <div data-flow-card={entry.id} className="relative flex min-h-0 flex-1 flex-col">
      <div inert={seen !== null} className="isolate flex min-h-0 flex-1 flex-col [container-type:inline-size]">
        <header data-card-header className={cn('flow-card-head', phone && 'gap-0.5! pl-1! pt-[max(6px,var(--edge-top,env(safe-area-inset-top)))]')}>
          {(phone || within || inList) && <Button type="button" size="icon-compact" variant="ghost" aria-label={back} className={cn('shrink-0', inList && !phone && 'lg:hidden')} onClick={onClose}><ArrowLeft /></Button>}
          <div className="min-w-0 flex-1">
            <h2 ref={head} tabIndex={-1} data-long={isLong || undefined}>{isWholeAsk(entry) ? wholeOf(entry, list) : entry.title}</h2>
            <p><span>{placeOf(entry, list)}</span>{numberOf(entry) && <span className="flow-number">{numberOf(entry)}</span>}</p>
          </div>
          {!phone && !within && !inList && <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" className="shrink-0" onClick={onClose}><X /></Button>}
        </header>

        <div role="region" aria-label="The question and what is known of it" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-3 pb-4">
          <div className="mx-auto w-full max-w-[820px]">
            {above}
            {reading.failed !== null && (
              <div role="alert" data-flow-old className="flow-notice flow-held">
                <p><b>The newest list could not be read.</b> {reading.failed} You see the one before, so nothing can be sent.</p>
                <Button type="button" size="compact" variant="secondary" loading={reading.loading} onClick={reading.again}>Try again</Button>
              </div>
            )}
            {answer?.state === 'back' && fieldOf(answer) === field && <CameBack answer={answer} covered={seen !== null} />}
            {!isWholeAsk(entry) && <Before entry={entry} field={field} list={newest} answer={entry.ask ? answerOf({ ...entry, ask: undefined }) : answer} covered={seen !== null} />}
            {answer && !stands && answer.state !== 'back' && (
              <div className="flow-notice" title={fullMoment(answer.at)}>
                <b>You answered this {daysAgo(answer.at, nowMs)}.</b> It is still in the list.
                <Given {...answer} />
              </div>
            )}
            {asks && (
              <Question entry={entry} asks={asks} list={list} roomy={phone}>
                {(thread || notNow) && !stands && (
                  <>
                    {!isGone && <p>Nothing happens until you answer.</p>}
                    <div className={cn('mt-2.5 flex flex-wrap items-center', phone ? 'gap-2' : 'gap-1.5')}>
                      {thread && [...asks.answers].sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended))).map(({ label, recommended }) => (
                        <RowButton key={label} roomy={phone} wraps variant={recommended ? 'primary' : 'tertiary'} data-flow-answer={label} disabled={isGone || reading.failed !== null} loading={waits?.label === label && waits !== null} onClick={() => send(label)}>
                          {label}{recommended && <Recommended />}
                        </RowButton>
                      ))}
                      {thread && (
                        <RowButton roomy={phone} variant={asks.answers.length > 0 ? 'ghost' : 'tertiary'} data-flow-own-words onClick={() => composer.current?.focus()}>
                          {asks.answers.length > 0 ? 'Something else' : 'Answer'}
                        </RowButton>
                      )}
                      {!isGone && notNow}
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
                          <i data-state={point.state} aria-hidden /><b>{startOf(point.title, 400)}</b><span>{LEGEND_WORDS[point.state]} · {point.id}</span>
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
              {isLong && <InFull text={entry.title} />}
            </div>
          </div>
        </div>

        {hasField && (
          <div data-flow-dock className="flex max-h-[62%] shrink-0 flex-col overflow-y-auto overscroll-contain border-t border-[var(--hairline)] bg-[var(--surface)] px-3 pt-2 pb-[max(8px,env(safe-area-inset-bottom))]">
            <div className="mx-auto w-full max-w-[820px]">
              {(held || !isOpen) && (
                <div role="status" data-flow-held={held ?? (stands ? 'answered' : 'nobody')} className="flow-notice flow-held">
                  <p>{held === 'changed' ? 'This has changed in the list since you began to write.' : `${isGone ? 'This is not in the list any more' : stands ? 'This has an answer by now' : 'The list names no thread for it'}, so nothing can be sent. Your words stay here.`}</p>
                  {held === 'changed' && <Button type="button" size="compact" variant="secondary" className="shrink-0" onClick={() => send()}>Show it as it is now</Button>}
                </div>
              )}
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
              {isOpen && <p className="flow-to"><CornerDownRight className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />{waits ? 'It goes out once the newest list is here.' : <>{asks ? 'Your answer' : 'What you write'} goes to the thread “{thread.name}”.</>}</p>}
            </div>
          </div>
        )}
        {!thread && asks && !hasField && <p className="flow-nowhere">An answer has nowhere to go. The list names no thread for it.</p>}
      </div>
      {seen && (
        <div className="absolute inset-0 z-10 flex flex-col bg-[var(--surface)]">
          <FlowCard key={seen.entry.id} {...seen} newest={newest} reading={reading} onField={onField} answer={answerOf(seen.entry)} answerOf={answerOf} nowMs={nowMs} own={own} phone={phone} within takesFocus back="Back to the question" onClose={goBack} onAnswered={goBack} />
        </div>
      )}
    </div>
  );
}
