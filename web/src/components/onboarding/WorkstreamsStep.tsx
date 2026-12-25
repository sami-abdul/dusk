import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, ChevronRight, CircleAlert, Ellipsis, RefreshCw, X } from 'lucide-react';
import { BRAND, WORK_NAME_MAX } from '@dusk/shared';
import { errorWords } from '@/lib/comms-words';
import { findWorkstreams } from '@/lib/found-workstreams-api';
import type { FoundWorkstream, WorkGroup, WorkstreamsAnswer } from '@/lib/types';
import {
  describeWork, dismissWork, hideGroup, isNewGroup, mergeWork, moveWork, moveWorkToNewGroup, renameWork, restoreWork, type WorkChange,
} from '@/lib/workstreams-changes';
import { typedContext } from '@/lib/work-context-typed';
import { counted, looseLine, namesInShort } from '@/lib/workstreams-words';
import type { Saver } from '../whatsapp/WhatsAppSetupRow';
import { ContextField, saveContexts } from '../workstreams/ContextField';
import { NameField } from '../workstreams/NameField';
import { useFoundWork, type Commit } from '../workstreams/useFoundWork';
import { useWorkChanges, type WorkNote } from '../workstreams/useWorkChanges';
import { WorkMenu, type OpenMenu, type WorkAct } from '../workstreams/WorkMenu';
import { FOUND_NAME } from '../workstreams/WorkRow';
import { WORK_STEP } from './flow-state';
import { StepLayout } from './StepLayout';
import { useFootHeight } from './useFootHeight';
import {
  arrangeWork, awayText, countsText, missingText, noteText, reasonText, threadsText, toolTexts, whyNoPlan, wordsFor, type WhereT3, type WorkView,
} from './work-step';

/** A workstream or a group on this screen, by its kind and its ID. */
type Key = `${OpenMenu['kind']}:${string}`;
type One = FoundWorkstream | WorkGroup;
const isWork = (one: One): one is FoundWorkstream => 'groupId' in one;
const kindOf = (one: One) => (isWork(one) ? 'work' : 'group');
const keyOf = (one: One): Key => `${kindOf(one)}:${one.id}`;
/** The text of a context that was typed here and that the server does not have. It can be empty. */
const unsavedIn = (one: One) => typedContext(kindOf(one), one.id)?.text ?? null;
const isUnsaved = (one: One) => unsavedIn(one) !== null;

const NO_WORK: WorkstreamsAnswer = {
  groups: [], workstreams: [], dismissed: [], unsorted: 0,
  finding: { state: 'never', by: null, plan: null, reason: null, note: null, foundAt: null, unread: true, missing: [] },
  tools: { configured: [], syncedAt: null, unavailable: [] },
};

/** A change that takes longer than this holds nobody up who leaves the step. It goes on by itself. */
const LEAVE_AFTER_MS = 4_000;

const CONTEXT_FIELD = '[data-work-context-field]';
/** The field that has the keyboard: a name or a context, or only one of the two. */
const fieldInUse = (which = `[data-work-rename], ${CONTEXT_FIELD}`) => document.activeElement?.closest?.<HTMLElement>(which) ?? null;
const pressed = (event: Event, which = 'button') => Boolean((event.target as Partial<Element> | null)?.closest?.(which));

/**
 * What the person works on, as Dusk found it: groups with their workstreams, and what each has. They put
 * it right here: a name, the group, two that are one, what one is about, and what does not belong there.
 */
export function WorkstreamsStep({ live, t3, planName, touch, saver, onPickPlan, onContinue, onBack }: {
  /** False in a replay of setup, which shows the list and changes nothing. */
  live: boolean;
  t3: WhereT3;
  /** The plan that the person agreed to in setup, by its name on screen. Null without one. */
  planName: string | null;
  touch: boolean;
  /** Filled while the step is open. It saves what is typed and says whether the step can be left. */
  saver?: RefObject<Saver | null>;
  onPickPlan: () => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  /** The one whose name is typed. */
  const [naming, setNaming] = useState<Key | null>(null);
  /** The one whose context is written. `asked` until its field has taken the keyboard. */
  const [writing, setWriting] = useState<{ key: Key; asked: boolean } | null>(null);
  /** The keyboard is in that field. */
  const [typing, setTyping] = useState(false);
  /** What came of the last change, after all that was refused since the person last pressed something. */
  const [news, setNews] = useState<readonly WorkNote[]>([]);
  /** The row that was just changed. It lights up for a moment. */
  const [lit, setLit] = useState<Key | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  /** A look is being asked for. Null before the first one of this visit. */
  const [starting, setStarting] = useState<boolean | null>(null);
  /** Where the keyboard goes on, the first of these places that is there. */
  const goesTo = useRef<string[]>([]);
  const menuNow = useRef(menu);
  menuNow.current = menu;

  // ---- Nothing changes under an open menu, nor while something is typed ----
  const held = menu !== null || naming !== null || typing;
  const holding = useRef(held);
  const waiting = useRef<(() => void)[]>([]);
  const commit = useRef<Commit | null>((draw) => {
    if (holding.current) waiting.current.push(draw);
    else draw();
  });
  useLayoutEffect(() => {
    holding.current = held;
    if (!held) for (const draw of waiting.current.splice(0)) draw();
  }, [held]);
  // What waits for that when the step goes away would wait for ever
  useLayoutEffect(() => () => {
    holding.current = false;
    for (const draw of waiting.current.splice(0)) draw();
  }, []);

  // ---- The list ----
  const work = useFoundWork(commit);
  // One that works does not push a refusal off the screen, such as that of an Undo pressed while a name was typed
  const tell = (next: WorkNote | null) => setNews((now) => [...now.filter(({ refused }) => refused), ...(next ? [next] : [])]);
  const say = (next: WorkNote | null) => {
    tell(next);
    // The button that was pressed can be gone, as Undo is
    if (next?.refused && goesTo.current.length === 0) goesTo.current = ['look'];
  };
  const changes = useWorkChanges({ ...work, answer: work.answer ?? NO_WORK }, commit, say);
  const answer = work.answer && changes.answer;
  const asked = useRef(false);
  const look = async () => {
    asked.current = true;
    setStarting(true);
    setNews([]);
    try {
      await work.change(findWorkstreams);
    } catch (error) {
      say({ title: `${BRAND.name} could not look for your work`, description: errorWords(error), refused: true });
    }
    setStarting(false);
  };
  const lookRef = useRef(look);
  lookRef.current = look;
  // Once in a visit: as soon as nothing was looked for yet, or as the step opens when the last look did not work, or
  // threads and projects came since. Where only the plan did not answer, Dusk asks it again in its own time. A replay leaves
  // a list as it is. What was kept from the last visit may be old, so the first answer of this one decides.
  const began = useRef(work.round);
  const opened = useRef(false);
  useEffect(() => {
    if (!work.answer || work.round === began.current) return;
    const { finding: { state, reason }, unsorted } = work.answer;
    const isDue = live && !opened.current && (state === 'failed' ? reason === null : state === 'done' && unsorted > 0);
    opened.current = true;
    if (!asked.current && (state === 'never' || isDue)) void lookRef.current();
  }, [work.answer, work.round, live]);

  const { shown, away } = arrangeWork(answer ?? NO_WORK);
  const ones = shown.flatMap(({ group, rows }): One[] => [group, ...rows]);
  const onesNow = useRef(ones);
  onesNow.current = ones;
  const total = counted(shown.reduce((sum, { rows }) => sum + rows.length, 0), 'workstream');
  const awayWords = awayText(away);
  const finding = answer?.finding;
  // With a reason, the look worked and only the plan did not sort. What it sorted before stands.
  const state = finding?.state === 'failed' && finding.reason !== null ? 'done' : finding?.state;
  // Where nothing was looked for yet, the first answer of this visit starts a look
  const looking = Boolean(starting) || state === 'reading' || state === 'asking' || (state === 'never' && starting === null && !work.failed);
  const view: WorkView = !answer ? (work.failed ? 'unread' : 'loading')
    : shown.length > 0 ? 'list'
      : awayWords ? 'cleared'
        : looking ? 'finding'
          : state === 'failed' || state === 'never' ? 'unfound' : 'empty';
  const sorting = state === 'asking' ? finding?.plan ?? 'Your plan' : null;
  const sorted = view === 'list' && state === 'done' && finding?.by === 'plan' ? finding.plan : null;
  const { title, copy } = wordsFor(view, live, sorting, t3);
  // The next look drops the note and keeps the reason, so both are read as the last look of this visit left them. One that
  // nobody asked for says no more why the plan could not sort. The list is still the one from then.
  const ended = useRef<WorkstreamsAnswer['finding'] | null>(null);
  if (finding && state === 'done' && work.round !== began.current) {
    const goesOn = finding.by === 'plan' && finding.reason === null && finding.foundAt === ended.current?.foundAt;
    if (!goesOn) ended.current = finding;
  }
  const why = finding && t3 === 'here' ? whyNoPlan(finding, ended.current, live && !planName) : null;
  const reason = finding ? reasonText(why, ended.current ?? finding, planName) : null;
  const notes = answer ? [
    ...(work.failed ? ['The newest list could not be read, so this one may be old.'] : []),
    ...(state === 'failed' && view === 'list' ? [answer.finding.note ?? 'The last look did not work, so this list may be old.'] : []),
    ...toolTexts(answer.tools),
    ...[missingText(answer.finding.missing), threadsText(shown)].filter((text) => text !== null),
  ].filter((text) => text !== reason) : [];

  // ---- The keyboard keeps its place ----
  const goOn = (menuClosed = false) => {
    const marks = goesTo.current;
    if (marks.length === 0 || typeof document === 'undefined') return;
    const at = document.activeElement;
    const inMenu = Boolean(at?.closest?.('[role="menu"]'));
    // A menu takes the keyboard a moment after it opens, and gives it up a frame after it closes.
    if (!menuClosed && (menuNow.current || inMenu)) return;
    goesTo.current = [];
    // Somebody who went on to something else meanwhile stays there, as after a press beside the menu.
    if (at && at !== document.body && !inMenu) return;
    const next = marks.map((mark) => document.querySelector<HTMLElement>(`[data-work-at="${CSS.escape(mark)}"]`)).find(Boolean);
    if (!next) return;
    next.focus({ preventScroll: true });
    // Someone with a mouse or a finger looks at the row they pressed, so the page does not jump for them.
    if (next.matches(':focus-visible')) next.scrollIntoView({ block: 'nearest' });
  };
  useEffect(() => goOn());
  /** The same button of the rows that are there once this one is gone: those after it, then those before it. */
  const beside = (key: Key, button: 'menu' | 'dismiss'): string[] => {
    const all = ones.map(keyOf).filter((one) => one.startsWith('work') === key.startsWith('work'));
    const at = all.indexOf(key);
    return [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0)).reverse()].map((one) => `${button} ${one}`).concat('away');
  };

  // ---- What the person changes ----
  /** The changes on their way that say themselves when they are refused, for whoever leaves the step meanwhile. */
  const going = useRef(new Set<Promise<unknown>>());
  const follow = (change: Promise<unknown>) => {
    going.current.add(change);
    void change.then(() => going.current.delete(change));
    return change;
  };
  /**
   * Makes a change of `about`. The row where it ends lights up, and the keyboard goes on from the first of `goes`.
   * Once the change is taken back, it goes to the button of `about` that is called `back`.
   */
  const make = (about: Key, change: WorkChange, { ends = about, goes = [], back = 'menu' }: { ends?: Key | null; goes?: string[]; back?: string } = {}): Promise<unknown> => {
    setNews([]);
    setLit(null);
    const turn = changes.make({
      ...change,
      also: () => {
        setLit(ends);
        if (goes.length > 0) goesTo.current = goes;
      },
      // The answer can draw a row anew, as in a group that was made just now, or bring it in the first place
      arrived: () => { if (goes.length > 0) goesTo.current = [...goes, 'look']; },
      undone: () => {
        setLit(about);
        goesTo.current = [`${back} ${about}`, `menu ${about}`, 'look'];
      },
    });
    // The field of a context says it, and is asked in its own way
    return change.refused === null ? turn : follow(turn);
  };
  // A press on a button leaves the field as the press ends, not as it begins. So a refusal cannot come and go before the
  // button asks for it, and the rows do not move away under the finger or the mouse. Undo leaves the field by itself.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hold = (event: MouseEvent) => { if (event.button === 0 && pressed(event) && fieldInUse()) event.preventDefault(); };
    const leave = (event: MouseEvent) => { if (pressed(event) && !pressed(event, '[data-work-undo]')) fieldInUse()?.blur(); };
    window.addEventListener('mousedown', hold, true);
    window.addEventListener('click', leave, true);
    return () => {
      window.removeEventListener('mousedown', hold, true);
      window.removeEventListener('click', leave, true);
    };
  }, []);

  const openMenu = (one: One, page: 'all' | 'dismiss', button: HTMLElement) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    goesTo.current = [`${page === 'dismiss' ? 'dismiss' : 'menu'} ${keyOf(one)}`, 'look'];
    setMenu({ kind: kindOf(one), id: one.id, page, at: { left, top, width, height }, end: true, from: 'row' });
  };
  const closeMenu = () => {
    setMenu(null);
    requestAnimationFrame(() => goOn(true));
  };
  const act = ({ kind, id, page }: OpenMenu, what: WorkAct) => {
    const key: Key = `${kind}:${id}`;
    if (what.do === 'rename' || what.do === 'context') {
      // The field takes the keyboard
      goesTo.current = [];
      if (what.do === 'rename') setNaming(key);
      else setWriting({ key, asked: true });
      return;
    }
    const groupOf = (groupId: string) => answer?.groups.find((one) => one.id === groupId);
    const workOf = (workId: string) => answer?.workstreams.find((one) => one.id === workId);
    const group = kind === 'group' ? groupOf(id) : undefined;
    if (group && what.do === 'hide') void make(key, hideGroup(group, true), { ends: null, goes: beside(key, 'menu') });
    const own = kind === 'work' ? workOf(id) : undefined;
    if (!own) return;
    const here = { goes: [`menu ${key}`, ...beside(key, 'menu')] };
    if (what.do === 'newGroup') void make(key, moveWorkToNewGroup(own, what.name), here);
    else if (what.do === 'move') {
      const to = groupOf(what.groupId);
      if (to && to.id !== own.groupId) void make(key, moveWork(own, to), here);
    } else if (what.do === 'merge') {
      const into = workOf(what.into);
      if (into) void make(key, mergeWork(own, into), { ends: keyOf(into), goes: [`menu ${keyOf(into)}`] });
    } else if (what.do === 'dismiss') {
      const into = what.how.why === 'duplicate' ? workOf(what.how.of) : undefined;
      const button = page === 'dismiss' ? 'dismiss' : 'menu';
      const { said, ...change } = dismissWork(own, what.how, into, new Date().toISOString());
      // The menu said a moment ago what goes on
      void make(key, { ...change, said: said && { title: said.title } }, { ends: into ? keyOf(into) : null, goes: beside(key, button), back: button });
    }
  };
  const rename = (one: One, typed: string | null, byKey: boolean) => {
    const key = keyOf(one);
    const goes = byKey ? [`name ${key}`] : [];
    setNaming(null);
    goesTo.current = goes;
    const change = typed === null ? null : renameWork(one, typed);
    if (change) void make(key, change, { goes, back: 'name' });
  };
  const describe = async (one: One, text: string | null, was: string | null) => {
    const error = await make(keyOf(one), {
      ...describeWork(kindOf(one), one.id, text, was),
      said: { title: `The context of “${one.name}” is ${text === null ? 'gone' : 'saved'}` },
    });
    // The field closes now, or says what is wrong. Both move the rows, so that waits for an open menu too. Somebody who
    // went back into the field keeps it as it is.
    if (!fieldInUse(CONTEXT_FIELD)) await new Promise<void>((free) => { commit.current?.(free); });
    return error;
  };
  // One that was typed and not saved stands open, as when somebody went on without it and comes back. The field of a
  // workstream that left the list makes room for it.
  useLayoutEffect(() => {
    if (!live || (writing && ones.some((one) => keyOf(one) === writing.key))) return;
    const one = ones.find(isUnsaved);
    setWriting(one ? { key: keyOf(one), asked: false } : null);
  }, [live, writing, answer]);
  /** The texts that the person knows are not saved. They go on without those. */
  const told = useRef(new Map<Key, string>());
  /** Whether the step can be left, while that is not clear yet. A second press meanwhile gets the same answer. */
  const leaving = useRef<Promise<boolean> | null>(null);
  useEffect(() => {
    if (!saver) return;
    const canLeave = async () => {
      // What is saved waits for an open menu
      setMenu(null);
      // Going out of a field saves what is typed in it. A key, a gesture or a finger does not always do that by itself.
      fieldInUse()?.blur();
      const late = new Promise<null>((done) => setTimeout(done, LEAVE_AFTER_MS, null));
      const ended = await Promise.race([Promise.all([saveContexts(), ...going.current]), late]);
      // Whoever went back into a field meanwhile is not done here
      if (fieldInUse()) return false;
      if (!ended) return true;
      const [whyNot, ...errors] = ended;
      const unsaved = live ? onesNow.current.filter(isUnsaved) : [];
      if (unsaved.every((one) => told.current.get(keyOf(one)) === unsavedIn(one))) return errors.every((error) => !error);
      for (const one of unsaved) told.current.set(keyOf(one), unsavedIn(one)!);
      const error = unsaved.map((one) => whyNot.get(keyOf(one))).find(Boolean);
      tell({
        title: `The context of ${namesInShort(unsaved.map(({ name }) => `“${name}”`))} is not saved`,
        description: error ? errorWords(error) : undefined,
        refused: true,
      });
      return false;
    };
    saver.current = () => (leaving.current ??= canLeave().finally(() => { leaving.current = null; }));
    return () => { saver.current = null; };
  });
  /** Brings back what stands folded at the end. The next line there takes the keyboard. */
  const bringBack = (key: Key, change: WorkChange) => {
    const lines = [...away.dismissed, ...away.groups].map(({ one }) => ('why' in one ? `work:${one.id}` : keyOf(one)));
    const at = lines.indexOf(key);
    void make(key, change, { goes: [...lines.slice(at + 1), ...lines.slice(0, at).reverse()].map((line) => `back ${line}`).concat(`menu ${key}`), back: 'back' });
  };

  // ---- The parts ----
  /** Nothing changes in a replay, nor in a new group that the server has yet to answer for. */
  const fixed = (one: One) => !live || isNewGroup(one.id);
  /** A name: a button that turns into a field, or plain words where nothing changes. */
  const nameOf = (one: One) => {
    const key = keyOf(one);
    if (fixed(one)) return <span className="onb-work-name">{one.name}</span>;
    return naming === key ? (
      <NameField
        key={key}
        className="onb-work-field"
        value={one.name}
        label={`New name for ${one.name}`}
        max={WORK_NAME_MAX}
        placeholder={isWork(one) ? FOUND_NAME : undefined}
        onDone={(name, byKey) => rename(one, name, byKey)}
      />
    ) : (
      <button type="button" className="onb-work-name" data-work-at={`name ${key}`} title={one.name} aria-label={`Rename ${one.name}`} onClick={() => setNaming(key)}>
        {one.name}
      </button>
    );
  };
  /** The cross opens the menu at the reasons to dismiss, the dots open all of it. */
  const menuButton = (one: One, page: 'all' | 'dismiss') => {
    const dismiss = page === 'dismiss';
    return !fixed(one) && (
      <button
        type="button"
        className="onb-icon-btn onb-work-btn"
        data-work-at={`${dismiss ? 'dismiss' : 'menu'} ${keyOf(one)}`}
        title={dismiss ? 'Dismiss' : 'Change'}
        aria-label={`${dismiss ? 'Dismiss' : 'Change'} ${one.name}`}
        aria-haspopup="menu"
        aria-expanded={menu?.page === page && `${menu.kind}:${menu.id}` === keyOf(one)}
        onClick={(event) => openMenu(one, page, event.currentTarget)}
      >
        {dismiss ? <X aria-hidden="true" /> : <Ellipsis aria-hidden="true" />}
      </button>
    );
  };
  const contextOf = (one: One) => {
    const key = keyOf(one);
    return writing?.key === key && (
      // A button in it that has the focus can go away with it, and then nothing says that it was left
      <div className="onb-work-context" onFocus={({ target }) => setTyping(target.matches(CONTEXT_FIELD))} onBlur={() => setTyping(false)}>
        <ContextField
          kind={kindOf(one)}
          id={one.id}
          name={one.name}
          value={one.context}
          asked={writing.asked}
          onAsked={() => setWriting({ key, asked: false })}
          onSave={(text, was) => describe(one, text, was)}
          onDone={() => {
            setWriting((now) => (now?.key === key ? null : now));
            setTyping(false);
            // A menu that was opened from here knows its own way back
            if (goesTo.current.length === 0) goesTo.current = [`menu ${key}`, 'look'];
          }}
        />
      </div>
    );
  };
  const { float, foot } = useFootHeight();
  /** What the button beside the words takes back or tries again. */
  const last = news.findLast(({ undo }) => undo);
  const newsText = (refused: boolean) => news.filter((note) => note.refused === refused).map(noteText).join(' ');
  const again = !answer ? { busy: work.reading, press: work.again, words: 'Try again' } : { busy: looking, press: () => void look(), words: 'Look again' };
  const awayLine = (key: Key, name: string, what: string, words: string, press: () => void) => (
    <li key={key} className="onb-work-row">
      <div className="onb-work-line">
        <div>
          <span className="onb-work-name" title={name}>{name}</span>
          <span className="onb-work-counts">{what}</span>
        </div>
        {live && <button type="button" className="onb-btn" data-size="xs" data-work-at={`back ${key}`} aria-label={`${words}: ${name}`} onClick={press}>{words}</button>}
      </div>
    </li>
  );

  return (
    <StepLayout
      step={WORK_STEP}
      title={title}
      copy={copy}
      extra={
        <>
          {reason && (
            <div className="onb-work-why" data-work-why={why}>
              <p>{reason}</p>
              {(why === 'no_plan' || why === 'not_agreed') && (
                <button type="button" className="onb-btn" data-size="xs" data-onb-pick-plan onClick={onPickPlan}>
                  {why === 'no_plan' ? 'Pick a plan' : 'Go to the plan'}
                </button>
              )}
            </div>
          )}
          {notes.map((text) => <p key={text} className="onb-work-why" data-work-note>{text}</p>)}
          {(live || !answer) && (
            <button type="button" className="onb-link" data-work-at="look" aria-disabled={again.busy || undefined} onClick={() => !again.busy && again.press()}>
              <RefreshCw className="size-3" aria-hidden="true" /> {again.words}
            </button>
          )}
        </>
      }
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div ref={float} className="onb-float" data-fit data-onb-work={view} aria-busy={view === 'loading' || view === 'finding'}>
        <div className="onb-float-head">
          <span className="onb-float-title">{view === 'list' ? total : 'Your workstreams'}</span>
          {(looking || sorted) && answer && (
            <span className="onb-pill" data-tone={looking ? 'brand' : 'ok'} data-work-state={state}>
              <span className="onb-work-pill">{sorting ? `${sorting} is sorting` : looking ? 'Looking' : `Sorted by ${sorted}`}</span>
            </span>
          )}
        </div>
        <p className="sr-only" role="status">
          {sorting ? `${sorting} is sorting your work.` : looking || view === 'loading' ? `${BRAND.name} looks for your work.`
            : view === 'list' ? `${sorted ? `Sorted by ${sorted}. ` : ''}${total} in ${counted(shown.length, 'group')}.` : ''}
        </p>

        <div className="onb-float-body">
          {(view === 'loading' || view === 'finding') && (
            <div className="onb-work-waits" aria-hidden="true">
              {[62, 44, 55].map((width) => (
                <div key={width}>
                  <div className="onb-skeleton" style={{ height: 13, width: `${width}%` }} />
                  <div className="onb-skeleton" style={{ height: 10, width: `${width - 18}%` }} />
                </div>
              ))}
            </div>
          )}
          {view === 'unread' && (
            <p className="onb-status onb-work-none" data-tone="warn" role="alert"><CircleAlert aria-hidden="true" /> {BRAND.name} did not send the list.</p>
          )}
          {view === 'unfound' && (
            <p className="onb-status onb-work-none" data-tone="warn" role="alert"><CircleAlert aria-hidden="true" /> {finding?.note ?? 'The look did not work.'}</p>
          )}
          {view === 'empty' && (
            <p className="onb-work-none">
              {t3 === 'none' ? 'Connect' : 'Start a thread in T3, or connect'} GitHub, Linear or Plane, and your work comes up here.
            </p>
          )}

          {shown.map(({ group, rows }, i) => {
            const loose = looseLine(group.loose);
            return (
              <section key={group.id} className="onb-work-group" aria-labelledby={`onb-work-group-${i}`} data-work-group={group.id}>
                <div className="onb-work-head" data-changed={lit === keyOf(group) || undefined}>
                  <h2 id={`onb-work-group-${i}`} aria-label={group.name}>{nameOf(group)}</h2>
                  {menuButton(group, 'all')}
                </div>
                {contextOf(group)}
                <ul role="list" className="onb-work-list">
                  {rows.map((one) => (
                    <li key={one.id} className="onb-work-row" data-work={one.id} data-changed={lit === keyOf(one) || undefined}>
                      <div className="onb-work-line">
                        <div>
                          {nameOf(one)}
                          <span className="onb-work-counts">{countsText(one.counts)}</span>
                        </div>
                        {menuButton(one, 'dismiss')}
                        {menuButton(one, 'all')}
                      </div>
                      {contextOf(one)}
                    </li>
                  ))}
                  {loose && <li className="onb-work-row onb-work-loose">{loose} without a workstream</li>}
                </ul>
              </section>
            );
          })}

          {awayWords && (
            <div className="onb-work-away">
              <button type="button" className="onb-link" data-work-at="away" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
                <ChevronRight className="size-3" aria-hidden="true" /> {awayWords}
              </button>
              {unfolded && (
                <ul role="list" className="onb-work-list">
                  {away.dismissed.map(({ one, what }) => {
                    const into = answer?.groups.find(({ id }) => id === one.groupId);
                    return awayLine(`work:${one.id}`, one.name, what, 'Bring back', () => bringBack(`work:${one.id}`, restoreWork(one, into?.hidden ? into.name : undefined)));
                  })}
                  {away.groups.map(({ one, what }) => awayLine(keyOf(one), one.name, what, 'Show again', () => bringBack(keyOf(one), hideGroup(one, false))))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div ref={foot} className="onb-float-foot">
          {/* Both places are there from the start, so a screen reader hears what comes into them. */}
          <div className="onb-work-said">
            <div>
              <p role="alert" data-work-refused>{newsText(true)}</p>
              <p role="status" data-work-said>{newsText(false)}</p>
            </div>
            {last && (
              <button
                type="button"
                className="onb-btn"
                data-size="xs"
                data-work-undo
                onClick={() => {
                  // Before a name that is still typed, since that is a newer change and only the newest can be taken back
                  void follow(last.undo!());
                  setNews([]);
                  fieldInUse()?.blur();
                }}
              >
                {last.refused ? 'Try again' : 'Undo'}
              </button>
            )}
          </div>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            Continue {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
      {/* It hangs from a spot in the window, and the blur behind the card would move that spot. */}
      {live && <WorkMenu menu={menu} groups={answer?.groups ?? []} rows={answer?.workstreams ?? []} without={['pin', 'about']} onClose={closeMenu} onAct={act} />}
    </StepLayout>
  );
}
