import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { FLOW_STATES, type FlowChange, type FlowPointState, type FlowState } from '@dusk/shared';
import {
  answerPlace, answersWords, answerStands, askedFirst, dayWords, forWords, hasGivenUp, inNumbers, inTurn, isAnswered, isPoint, isWholeAsk, keyOf, madeWords, momentOf, onTheWay, partOf, placeOf,
  questionOf, reasonOf, tally, threadOf, wholeOf, type Entry, type Line, type PlacedList, type PlacedProduct, type Point,
} from '@dusk/shared/flow';
import { ChevronDown, MessageCircleQuestion, RefreshCw } from 'lucide-react';
import { Button, TabsItem, useTabSize } from '@/components/comms/controls';
import { useCommsLayout } from '@/components/comms/useCommsLayout';
import { Tabs } from '@/components/ui/tabs';
import { Tooltip } from '@/components/ui/tooltip';
import { ToggleSwitch } from '@/components/settings/ToggleSwitch';
import { PanelEdge, usePanelWidth } from '@/components/workstreams/PanelEdge';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { fullMoment } from '@/lib/comms-words';
import { fieldOf, noteNow, placeOfField, saysOf, useFlowAnswers, useNotesLeft } from '@/lib/flow-sending';
import { isTypingTarget } from '@/lib/key-scope';
import { keepPointInAddress } from '@/lib/location-links';
import { cn } from '@/lib/utils';
import { PANEL_COLUMN } from '@/lib/work-panel-width';
import { FlowCard, LostCard, entryAt, useKept, type FlowCardOwn } from './FlowCard';
import { Dropped, Legend, Piece, rowKey, useStacksSteps } from './FlowParts';
import { useFlowList, type Newest, type ShownList } from './useFlowList';
import './flow.css';
import '@/components/workstreams/work.css';

const VIEWS = { parts: 'Master documents', steps: 'Planned to live', changes: 'Open changes' } as const;
type View = keyof typeof VIEWS;
/** What dropped down: a color of a line, a place between two steps, or a group. It is looked up again in each new list, so it stays open. */
interface Open {
  /** What it hangs under. */
  line: string;
  key: string;
  of: (list: PlacedList) => readonly Entry[];
}

const HOUR = 3_600_000;
/** The clocks of two computers may be this far apart. */
const CLOCKS_MS = 300_000;
/** In less room than this the steps stand under each other, and the name of a line over its bar. */
const NARROW = 521;

const stuckIn = (points: readonly Point[]) => points.filter(({ state }) => state === 'stuck');
/** What waits behind the mark of a part: first what is asked about all of it. */
const askingIn = ({ questions, points }: Line): Entry[] => [...questions, ...points.filter(({ ask }) => ask)];
const one = (count: number, single: string, several: string) => `${inNumbers(count)} ${count === 1 ? single : several}`;

/** What each thing that can drop down holds, by the names it goes by in the list. */
const pick = {
  color: (line: string, state: FlowPointState): Open => ({ line, key: `${line}:${state}`, of: (list) => (list.lines.get(line)?.line.points ?? []).filter((point) => point.state === state) }),
  asking: (line: string): Open => ({ line, key: `${line}:asks`, of: (list) => { const at = list.lines.get(line); return at ? askingIn(at.line) : []; } }),
  whole: (product: string): Open => ({ line: `${product}!`, key: `${product}!`, of: (list) => list.products.find(({ id }) => id === product)?.questions ?? [] }),
  step: (product: string, step: string, state: FlowPointState): Open => ({
    line: `${product}@`, key: `${product}@${step}:${state}`, of: (list) => list.points.filter((point) => point.product === product && point.step === step && point.state === state),
  }),
  between: (product: string, step: string): Open => ({
    line: `${product}@`, key: `${product}@${step}`, of: (list) => list.points.filter((point) => point.product === product && point.step === step && point.state === 'stuck'),
  }),
  unknown: (product: string, state: FlowPointState): Open => ({
    line: `${product}?`, key: `${product}?:${state}`, of: (list) => list.points.filter((point) => point.product === product && point.step === null && point.state === state),
  }),
  group: (group: string, gaveUpOnly: boolean): Open => ({
    line: `group:${group}`, key: `group:${group}${gaveUpOnly ? ':gave-up' : ''}`, of: (list) => (list.groups.find(({ id }) => id === group)?.changes ?? []).filter((change) => !gaveUpOnly || hasGivenUp(change)),
  }),
};

/** The entry that a row, an answer or a notice names. */
function find(list: PlacedList, key: string): Entry | undefined {
  const id = key.slice(key.indexOf(':') + 1);
  return key.startsWith('ask:') ? list.asks.get(id) : list.entries.get(id);
}

/** A part of the sentence that says what matters, which leads there. */
const Press = ({ onPress, children }: { onPress: () => void; children: ReactNode }) => <button type="button" className="flow-go" onClick={onPress}>{children}</button>;

/** What unfolds under a line, with a small mark at the color it belongs to. While it is open, its line stays at the top, so the way
    back is one press from any row. */
function Under({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = ref.current;
    const line = own?.previousElementSibling;
    if (!own || !(line instanceof HTMLElement)) return;
    const place = () => {
      const pressed = line.matches('[aria-expanded]') ? line : line.querySelector<HTMLElement>('[aria-expanded="true"]');
      if (pressed) {
        const { left, width } = pressed.getBoundingClientRect();
        own.style.setProperty('--at', `${left + width / 2 - own.getBoundingClientRect().left}px`);
      }
      own.style.setProperty('--head', `${getComputedStyle(line).position === 'sticky' ? line.offsetHeight : 0}px`);
    };
    place();
    const seen = new ResizeObserver(place);
    seen.observe(line);
    return () => seen.disconnect();
  });
  return <div ref={ref} className="flow-under">{children}</div>;
}

/** The steps of a product beside each other, with what is stuck between them. */
function Way({ steps, children }: { steps: readonly string[]; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useStacksSteps(ref, steps, NARROW);
  return <div ref={ref} className="flow-way" data-many={steps.length > 5 || undefined} style={{ '--ways': Math.max(1, steps.length - 1) } as CSSProperties}>{children}</div>;
}

export interface FlowPageProps {
  state: FlowState;
  nowMs: number;
  own: FlowCardOwn;
  /** Questions from a notice or a point from search or its address. */
  wanted?: { fields: readonly string[] } | { point: string } | null;
  /** The panel covers the bars of a phone. */
  onCover?: (covered: boolean) => void;
}

/** What is planned, how far each point is, and where the work gets stuck. */
export function FlowPage(props: FlowPageProps) {
  const { shown, ...newest } = useFlowList(props.state.rev);
  const { failed, loading, again } = newest;
  const phone = useCommsLayout() === 'phone';
  const failure = failed !== null && (
    <div role="alert" className="flow-failed">
      <p><b>{shown ? 'The newest list could not be read.' : 'The list could not be read.'}</b> {failed}{shown && ' You see the one before.'}</p>
      <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} loading={loading} onClick={again}>Try again</Button>
    </div>
  );
  if (shown) return <Shown {...props} reading={shown} newest={newest} failure={failure} />;
  return (
    <div data-flow-page className="flex h-full min-h-0 flex-col">
      <header className={cn('flex shrink-0 items-center', phone ? 'h-13 px-4' : 'h-[52px] border-b border-[var(--hairline)] px-5')}><Title /></header>
      <div className="px-4 pt-4 md:px-5">{failure || <p role="status" className="flow-says">Reading the list</p>}</div>
    </div>
  );
}

const Title = () => <h1 className="shrink-0 text-[17px] leading-none text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>Flow</h1>;

function Shown({ state, nowMs, own, onCover, wanted, reading, newest, failure }: FlowPageProps & { reading: ShownList; newest: Newest; failure: ReactNode }) {
  const layout = useCommsLayout();
  const phone = layout === 'phone';
  const wide = layout === 'wide';
  const tabSize = useTabSize();
  const width = usePanelWidth();
  const { list, unread, unreadCount } = reading;
  const { products, points, groups, changes, entries, from, changesMade } = list;
  const by = from ?? 'The program';
  const views = (Object.keys(VIEWS) as View[]).filter((name) => (name === 'changes' ? changes.length > 0
    : name === 'steps' ? points.some(({ step }) => step !== null) : points.length > 0 || products.some(({ questions, lines }) => questions.length > 0 || lines.some((line) => line.questions.length > 0))));
  const [chosenView, setView] = useState<View>('parts');
  const view = views.includes(chosenView) ? chosenView : views[0];
  const [open, setOpen] = useState<Open | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [gaveUpOnly, setGaveUpOnly] = useState(false);

  const answers = useFlowAnswers(state);
  /** What counts as answered: a day later its question is open again. */
  const answered = useMemo(() => new Set([...answers].filter(([, answer]) => answerStands(answer, nowMs)).map(([key]) => key)), [answers, nowMs]);
  const answerOf = useCallback((entry: Entry) => answers.get(keyOf(entry)), [answers]);

  const stuck = useMemo(() => stuckIn(points), [points]);
  const counts = useMemo(() => FLOW_STATES.map((each) => ({ state: each, count: points.filter((point) => point.state === each).length })), [points]);
  /** Every question of an agent waits, wherever it stands: on a point, on a change, on a part or on a product. A standard one does not. */
  const asked = useMemo(() => askedFirst(list.asks.values()), [list]);
  const waiting = asked.filter((entry) => !isAnswered(answered, entry));
  /** Where the sentence at the top leads: to the oldest that waits, else to the part where the most is stuck. */
  const first = waiting[0];
  const fullest = useMemo(() => products.flatMap(({ name, lines }) => lines.filter(({ linked }) => linked).map((line) => ({ name, line, count: stuckIn(line.points).length }))).sort((a, b) => b.count - a.count)[0], [products]);

  const listed = useMemo(() => (open ? inTurn(open.of(list)) : []), [open, list]);
  // What it held is not in the new list any more
  useEffect(() => { if (open && listed.length === 0) setOpen(null); }, [open, listed]);
  // Nothing narrows a list that the new one leaves nobody to see or to switch off
  if (reason !== null && !listed.some((entry) => reasonOf(entry) === reason)) setReason(null);
  const gaveUp = useMemo(() => changes.filter((change: FlowChange) => hasGivenUp(change)).length, [changes]);
  if (gaveUpOnly && gaveUp === 0) setGaveUpOnly(false);

  const scroll = useRef<HTMLDivElement>(null);
  const moved = useRef<string | null>(null);
  const drop = (next: Open) => {
    setReason(null);
    setAll(false);
    moved.current = next.line;
    if (open?.key === next.key) {
      setOpen(null);
      setChosen(null);
    } else setOpen(next);
  };
  // A list that opens or folds moves the page. The line that was pressed stays in view, with the first rows under it
  useLayoutEffect(() => {
    const pane = scroll.current;
    const line = moved.current && pane?.querySelector<HTMLElement>(`[data-flow-line="${CSS.escape(moved.current)}"]`);
    moved.current = null;
    if (!pane || !line) return;
    const { top, bottom } = pane.getBoundingClientRect();
    const place = line.getBoundingClientRect();
    if (place.top < top) pane.scrollTop += place.top - top;
    else {
      const under = line.querySelector('.flow-under')?.getBoundingClientRect();
      if (under) pane.scrollTop += Math.max(0, Math.min(place.top - top, under.top + Math.min(under.height, 320) - bottom));
    }
  }, [open]);

  const [takesFocus, setTakesFocus] = useState(false);
  /** What the person answered or wrote, by its field, where no question can show it. */
  const [lost, setLost] = useState<readonly string[] | null>(null);
  const [missingPoint, setMissingPoint] = useState(false);
  /** `byKey`: a key opened it, or the card before it had the keyboard, so that goes on in the card. */
  const choose = useCallback((key: string | null, byKey = false) => {
    setTakesFocus(byKey || phone);
    setChosen(key);
    setLost(null);
    setMissingPoint(false);
  }, [phone]);
  const close = useCallback(() => {
    setChosen(null);
    if (!chosen) setLost(null);
    else requestAnimationFrame(() => scroll.current?.querySelector<HTMLElement>(`[data-flow-entry="${CSS.escape(chosen)}"]`)?.focus({ preventScroll: true }));
  }, [chosen]);
  const found = chosen === null ? undefined : find(list, chosen);
  const shown = useKept(chosen, found, list);
  const entry = shown?.entry;
  useEffect(() => { if (chosen !== null && !entry) setChosen(null); }, [chosen, entry]);
  const covers = phone && (entry !== undefined || lost !== null);
  useEffect(() => {
    onCover?.(covers);
    return () => onCover?.(false);
  }, [covers, onCover]);
  // Under a question that was opened from the answers that came back those still lie
  useBackLayer(BACK.detail, covers, () => { close(); return !(chosen && lost); });
  // Escape closes the card, and the keyboard is on its row again. In a field it is for the field
  useEffect(() => {
    if (!chosen && !lost) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isTypingTarget(event.target) || document.querySelector('[role="dialog"]')) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chosen, lost, close]);

  /** The fields of the cards that are open. Their words stand there. */
  const [fields, setFields] = useState<readonly string[]>([]);
  const onField = useCallback((field: string, isOpen: boolean) => setFields((now) => (isOpen ? [...now, field] : now.filter((_, at) => at !== now.indexOf(field)))), []);
  /** What came back or was typed for something that is not asked any more. Nothing else on the page leads there. */
  const cameBack = useMemo(() => [...answers.values()].filter((answer) => answer.state === 'back' && !answerPlace(list, answer) && !fields.includes(fieldOf(answer))), [answers, list, fields]);
  const notesLeft = useNotesLeft(list, fields);
  const showLost = (next: readonly string[]) => {
    choose(null);
    setLost(next);
  };

  const showLine = (line: Line) => {
    const next = pick.color(line.id, 'stuck');
    if (open?.key !== next.key) drop(next);
  };
  const sought = useRef<string | null>(null);
  /** Opens the list in which it stands, and its card. */
  const show = (entry: Entry, byKey: boolean) => {
    const next = isPoint(entry) ? pick.color(entry.line, entry.state) : !isWholeAsk(entry) ? pick.group(entry.group, false) : entry.ofPart ? pick.asking(entry.ofPart) : pick.whole(entry.about);
    setView(isPoint(entry) || isWholeAsk(entry) ? 'parts' : 'changes');
    setGaveUpOnly(false);
    if (open?.key !== next.key) drop(next);
    else setReason(null);
    setAll(true);
    sought.current = rowKey(entry);
    choose(rowKey(entry), byKey);
  };
  useEffect(() => {
    if (!sought.current) return;
    const row = scroll.current?.querySelector(`[data-flow-entry="${CSS.escape(sought.current)}"]`);
    sought.current = null;
    row?.scrollIntoView({ block: 'center' });
  });
  const opened = useRef<FlowPageProps['wanted']>(null);
  useEffect(() => {
    if (!wanted || opened.current === wanted) return;
    if ('point' in wanted) {
      // A cached list may still be on screen while the latest one is being read.
      if (newest.late) return;
      opened.current = wanted;
      const point = list.entries.get(wanted.point);
      if (point && isPoint(point)) return show(point, true);
      choose(null);
      setMissingPoint(true);
      scroll.current?.scrollTo(0, 0);
      return;
    }
    opened.current = wanted;
    const [field, ...more] = wanted.fields;
    const entry = entryAt(list, placeOfField(field));
    if (more.length === 0 && entry) return show(entry, true);
    showLost(wanted.fields);
  }, [wanted, newest.late]);
  const linked = wanted && 'point' in wanted && entry && isPoint(entry) ? entry.id : null;
  useEffect(() => linked ? keepPointInAddress(linked) : undefined, [linked, phone]);

  /** The question after this one opens, also from the top of the list when it was the last. */
  const goOn = (entry: Entry) => {
    // Back to the others that came back with it
    if (lost) return close();
    const at = listed.findIndex((other) => rowKey(other) === rowKey(entry));
    const next = [...listed.slice(at + 1), ...listed.slice(0, Math.max(0, at))]
      .find((other) => questionOf(other, list) && threadOf(other, list) && !isAnswered(answered, other) && (!reason || reasonOf(other) === reason));
    const hadFocus = document.activeElement?.closest('[data-flow-card]') != null;
    if (next) choose(rowKey(next), hadFocus);
    else close();
  };

  const dropped = (placed?: (entry: Entry) => string | undefined, few?: number) => (
    <Dropped entries={listed} reason={reason} onReason={setReason} all={all} onAll={() => setAll(true)} chosen={chosen} answered={answered} placeOf={placed} few={few} nowMs={nowMs} onOpen={choose} />
  );
  const countAnswered = (of: readonly Entry[]) => (answered.size === 0 ? 0 : of.filter((entry) => isAnswered(answered, entry)).length);

  const bar = (name: string, own: readonly Point[], openFor: (state: FlowPointState) => Open) => (
    <div className="flow-bar" data-none={own.length === 0 || undefined}>
      {tally(own).map(({ state: each, points: those }) => {
        const next = openFor(each);
        return (
          <Piece key={each} state={each} count={those.length} share={those.length / own.length} answered={countAnswered(those)} open={open?.key === next.key} quiet={open?.line === next.line && open.key !== next.key}
            label={name} onPress={() => drop(next)} />
        );
      })}
    </div>
  );
  /** A line of the page: a name, its bar, how many are stuck and how many there are. */
  const lineOf = (name: string, own: readonly Point[], openFor: (state: FlowPointState) => Open, asking?: { open: Open; of: readonly Entry[] }) => {
    const red = stuckIn(own).length;
    const left = asking ? asking.of.length - countAnswered(asking.of) : 0;
    const waits = `${one(left, 'question waits', 'questions wait')} for you`;
    return (
      <div className="flow-line">
        <h3 title={name}><span>{name}</span>{asking && asking.of.length > 0 && (
          <button type="button" className="flow-line-asks" data-none={left === 0 || undefined} aria-expanded={open?.key === asking.open.key} aria-label={`${name}: ${waits}`} title={waits} onClick={() => drop(asking.open)}>
            <MessageCircleQuestion className="size-[15px]" strokeWidth={1.9} aria-hidden />{inNumbers(left)}
          </button>
        )}</h3>
        {bar(name, own, openFor)}
        <span className="flow-stuck" data-none={red === 0 || undefined}><span className="sr-only">Stuck: </span>{red ? inNumbers(red) : '–'}</span>
        <span className="flow-all-of"><span className="sr-only">Points: </span>{inNumbers(own.length)}</span>
      </div>
    );
  };

  const documents = () => products.map((product, at) => (
    <section key={product.id} aria-label={product.name} className="flow-product">
      <header className="flow-line flow-head">
        <h2>{product.name}</h2>
        <span />
        <span className="flow-stuck">{at === 0 && <small>Stuck</small>}{inNumbers(stuckIn(product.points).length)}</span>
        <span className="flow-all-of">{at === 0 && <small>Points</small>}{inNumbers(product.points.length)}</span>
      </header>
      {product.questions.length > 0 && (() => {
        const next = pick.whole(product.id);
        const isOpen = open?.line === next.line;
        const done = countAnswered(product.questions);
        return (
          <div data-flow-line={next.line} data-open={isOpen || undefined}>
            <button type="button" className="flow-asks" aria-expanded={isOpen} onClick={() => drop(next)}>
              <MessageCircleQuestion className="size-[15px] text-[var(--brand-ink)]" strokeWidth={1.9} aria-hidden />
              {one(product.questions.length, 'question', 'questions')} about {product.name}
              {done > 0 && <span>{inNumbers(done)} answered</span>}
              <ChevronDown className="size-3.5" aria-hidden />
            </button>
            {isOpen && <Under>{dropped(answersWords, 3)}</Under>}
          </div>
        );
      })()}
      {product.lines.map((line) => (
        <div key={line.id} data-flow-line={line.id} data-open={open?.line === line.id || undefined}>
          {lineOf(line.name, line.points, (each) => pick.color(line.id, each), { open: pick.asking(line.id), of: askingIn(line) })}
          {open?.line === line.id && <Under>{dropped()}</Under>}
        </div>
      ))}
    </section>
  ));

  const between = useMemo(() => {
    const each = products.flatMap(({ id, steps }) => steps.slice(0, -1).map((step) => ({ product: id, steps, step, points: stuck.filter((point) => point.product === id && point.step === step) })));
    // Each product names its own steps. Where two have a step of the same name, what is stuck on the way to it counts together
    const byWords = new Map<string, number>();
    for (const { steps, step, points: those } of each) byWords.set(onTheWay(steps, step), (byWords.get(onTheWay(steps, step)) ?? 0) + those.length);
    const [words, count] = [...byWords].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
    return { each, worst: Math.max(1, ...each.map(({ points: those }) => those.length)), fullest: { words, count }, known: stuck.filter(({ step }) => step !== null).length };
  }, [products, stuck]);
  const part = (entry: Entry) => partOf(entry, list);
  const way = (product: PlacedProduct) => {
    const line = `${product.id}@`;
    const unknown = product.points.filter(({ step }) => step === null);
    const red = stuckIn(product.points).length;
    return (
      <section key={product.id} aria-label={product.name} className="flow-product">
        <header className="flow-head flow-way-head">
          <h2>{product.name}</h2>
          <span>{one(product.points.length, 'point', 'points')}</span>
          {red > 0 && <span className="flow-stuck">{inNumbers(red)} stuck</span>}
        </header>
        {product.steps.length > 0 && (
          <div data-flow-line={line} data-open={open?.line === line || undefined}>
            <Way steps={product.steps}>
              {product.steps.map((step, index) => {
                const here = product.points.filter((point) => point.step === step && point.state !== 'stuck');
                const held = between.each.find((each) => each.product === product.id && each.step === step)?.points ?? [];
                const next = pick.between(product.id, step);
                return [
                  <div key={step} className="flow-step">
                    <p><span data-step-name>{step}</span><b>{inNumbers(here.length)}</b></p>
                    {here.length > 0 ? bar(`${product.name}, ${step}`, here, (each) => pick.step(product.id, step, each)) : <div className="flow-bar" data-none="" />}
                  </div>,
                  index < product.steps.length - 1 && (
                    <div key={`${step}:next`} className="flow-between" data-none={held.length === 0 || undefined}>
                      {held.length > 0 && (
                        <span style={{ width: `${Math.round(34 + 66 * (held.length / between.worst))}%` }}>
                          <Piece state="stuck" count={held.length} share={1} answered={countAnswered(held)} open={open?.key === next.key} quiet={open?.line === line && open.key !== next.key}
                            label={`${product.name}, ${onTheWay(product.steps, step)}`} onPress={() => drop(next)} />
                        </span>
                      )}
                    </div>
                  ),
                ];
              })}
            </Way>
            {open?.line === line && <Under>{dropped(part)}</Under>}
          </div>
        )}
        {unknown.length > 0 && (
          <div data-flow-line={`${product.id}?`} data-open={open?.line === `${product.id}?` || undefined} className="flow-unknown">
            {lineOf('Step not known', unknown, (each) => pick.unknown(product.id, each))}
            {open?.line === `${product.id}?` && <Under>{dropped(part)}</Under>}
          </div>
        )}
      </section>
    );
  };

  const largest = Math.max(1, ...groups.map((group) => group.changes.length));
  const openChanges = () => (
    <div className="flow-groups">
      {groups.map((group) => {
        const those = gaveUpOnly ? group.changes.filter(hasGivenUp) : group.changes;
        const next = pick.group(group.id, gaveUpOnly);
        const isOpen = open?.line === next.line;
        return (
          <section key={group.id} data-flow-line={next.line} data-open={isOpen || undefined}>
            <button type="button" className="flow-group" aria-expanded={isOpen} disabled={those.length === 0} onClick={() => drop(next)}>
              <span className="flow-group-words"><b>{group.name}</b><span>{group.advice}</span></span>
              <span className="flow-group-count">{inNumbers(those.length)}</span>
              <span className="flow-group-bar"><i style={{ width: `${(those.length / largest) * 100}%` }} /></span>
            </button>
            {isOpen && <Under>{dropped(undefined, 4)}</Under>}
          </section>
        );
      })}
    </div>
  );

  const isStuck = stuck.length === 0 ? <b>Nothing is stuck.</b> : <b className="flow-red">{one(stuck.length, 'point is', 'points are')} stuck.</b>;
  const documentsSay = () => {
    if (!first) return <>{isStuck} {fullest?.count > 0 && <><Press onPress={() => showLine(fullest.line)}>{fullest.line.name}</Press> in {fullest.name} has the most: {inNumbers(fullest.count)}.</>}</>;
    const alone = waiting.length === 1;
    const line = isPoint(first) ? list.lines.get(first.line)!.line : isWholeAsk(first) && first.ofPart ? list.lines.get(first.ofPart)!.line : null;
    const place = line?.linked ? line.name : isWholeAsk(first) ? wholeOf(first, list) : placeOf(first, list);
    return <>{isStuck} {one(waiting.length, 'question waits', 'questions wait')} for you, {first.ask!.since ? <>{alone ? '' : 'the oldest '}for {forWords(first.ask!.since, nowMs)}</> : alone ? '' : 'the first'} {isWholeAsk(first) ? 'about' : 'in'} <Press onPress={() => show(first, false)}>{place}</Press>.</>;
  };
  const waySays = () => {
    if (stuck.length === 0) return isStuck;
    if (between.known === 0) return <>{isStuck} Nobody has said yet at which step.</>;
    return <><b className="flow-red">Most work gets stuck {between.fullest.words}:</b> {inNumbers(between.fullest.count)} of {between.known < stuck.length ? `the ${inNumbers(between.known)} whose step is known` : one(between.known, 'point', 'points')}.</>;
  };
  const says = view && (
    <p className="flow-says">
      {view === 'parts' ? documentsSay() : view === 'steps' ? waySays()
        : <><b>{one(changes.length, 'change is', 'changes are')} open.</b> {gaveUp > 0 && <>{by} gave up on {inNumbers(gaveUp)} of them.</>}{changesMade && <span className="flow-as-of" title={fullMoment(changesMade)}>As of {dayWords(changesMade)}</span>}</>}
    </p>
  );

  const left = () => {
    const back = cameBack.map(fieldOf);
    const notes = notesLeft.flatMap(({ field }) => (back.includes(field) ? [] : [field]));
    if (back.length + notes.length === 0) return null;
    /** The open card makes room, and its words can be left over too. */
    const closing = () => fields.filter((field) => !answerPlace(list, placeOfField(field)) && noteNow(field).trim());
    const { says: sentence, more } = back.length > 0 ? saysOf(cameBack) : {};
    return (
      <p className="flow-says flow-left" data-flow-left>
        {sentence && <><b>{sentence}.</b> {more} {back.length === 1 ? 'Its question is' : 'Their questions are'} not in the list any more. </>}
        {notes.length > 0 && <>You wrote something for {notes.length === 1 ? 'a question that is' : `${inNumbers(notes.length)} questions that are`} not in the list any more. </>}
        <Press onPress={() => showLost([...back, ...notes, ...closing()])}>{back.length + notes.length === 1 ? 'See it' : 'See them'}</Press>
      </p>
    );
  };

  const panel = entry ? (
    <FlowCard key={chosen} {...shown!} newest={list} reading={newest} onField={onField} answer={answerOf(entry)} answerOf={answerOf} nowMs={nowMs} own={own} phone={phone} takesFocus={takesFocus}
      onClose={close} onAnswered={() => goOn(entry)} />
  ) : lost && (
    <LostCard fields={lost} list={list} answers={answers} phone={phone} onClose={close}
      onDelete={(field) => setLost(lost.length > 1 ? lost.filter((other) => other !== field) : null)}
      onShow={(entry) => { show(entry, true); setLost(lost); }} />
  );
  const tabs = views.length > 1 && (
    <Tabs size={phone ? 'compact' : tabSize} aria-label="What to show" idPrefix="flow-view" selectedIndex={views.indexOf(view)} onSelect={(index) => { setView(views[index]); setOpen(null); choose(null); }}>
      {views.map((name, index) => <TabsItem key={name} index={index} label={VIEWS[name]} />)}
    </Tabs>
  );
  // After an hour something is wrong with the program that writes the list, or with the way to it
  const age = nowMs - momentOf(state.made);
  // A day alone says nothing of the hour
  const isDay = state.made.length === 10;
  const isOff = age > (isDay ? 24 : 0) * HOUR + HOUR || age < -CLOCKS_MS;
  const made = isDay || age < -CLOCKS_MS ? fullMoment(state.made) : madeWords(state.made, nowMs);
  const read = <span data-flow-made data-late={isOff || undefined} title={fullMoment(state.made)} className={cn('min-w-0 truncate text-[12px] leading-[16px]', isOff ? 'text-[var(--u-high-ink)]' : 'text-[var(--ink-tertiary)]')}>{phone ? made : `Read ${from ? `from ${from} ` : ''}${made}`}</span>;
  const onlyThose = `Only those ${from ?? 'the program'} gave up on`;

  return (
    <div data-flow-page className="relative flex h-full min-h-0 flex-col overflow-clip">
      {phone ? (
        <div className="shrink-0 px-3 pt-1">
          <div className="flex h-12 items-center justify-between gap-2 px-1"><Title />{read}</div>
          <div className="-my-1 flex overflow-x-auto py-1 [scrollbar-width:none]">{tabs}</div>
        </div>
      ) : (
        <div className="flex h-[52px] shrink-0 items-center gap-4 border-b border-[var(--hairline)] pr-4 pl-5">
          <Title />
          <div className="flex shrink-0">{tabs}</div>
          <div className="flex min-w-0 flex-1 items-center justify-end">{read}</div>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        <div ref={scroll} className="flow-scroll" data-flow-scroll>
          {failure}
          {missingPoint && <p role="status" className="flow-says">This point is no longer in the list.</p>}
          <div className="flow-top" data-view={view}>
            <div className="min-w-0">
              {says || <p className="flow-says">The list has nothing in it.</p>}
              {left()}
            </div>
            {view === 'changes' ? gaveUp > 0 && (
              <label className="flow-switch"><span>{onlyThose}</span><ToggleSwitch checked={gaveUpOnly} onChange={() => { setGaveUpOnly(!gaveUpOnly); setOpen(null); }} label={onlyThose} /></label>
            ) : view && <Legend counts={counts} />}
          </div>
          {view === 'parts' ? documents() : view === 'steps' ? products.map(way) : view && openChanges()}
          {unreadCount > 0 && (
            <div className="flow-unread">
              <p>{one(unreadCount, 'entry', 'entries')} of the list could not be read:</p>
              <ul>
                {unread.slice(0, 8).map(({ id, why }, index) => (
                  <li key={index}><Tooltip content={why}><button type="button" aria-label={`${id}: ${why}`}>{id}</button></Tooltip></li>
                ))}
                {unreadCount > 8 && <li>and {inNumbers(unreadCount - 8)} more</li>}
              </ul>
            </div>
          )}
        </div>
        {!phone && panel && (
          <aside aria-label="The question" className={cn('relative flex shrink-0 flex-col border-l border-[var(--hairline)]', wide ? PANEL_COLUMN : 'absolute inset-y-0 right-0 z-20 w-[440px] max-w-full bg-[var(--surface)] shadow-[var(--shadow-6)]')} style={wide && width.width !== null ? { width: width.width } : undefined}>
            {wide && <PanelEdge {...width} />}
            {panel}
          </aside>
        )}
        {phone && panel && <aside aria-label="The question" className="fixed inset-0 z-40 flex h-dvh flex-col bg-[var(--surface)]">{panel}</aside>}
      </div>
    </div>
  );
}
