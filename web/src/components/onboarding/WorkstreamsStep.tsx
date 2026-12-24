import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, ChevronRight, CircleAlert, Ellipsis, RefreshCw } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { useFoundWorkstreams } from '@/hooks/useFoundWorkstreams';
import { ApiError, failureText } from '@/lib/api';
import { changeWorkGroup, changeWorkstream, findWorkstreams, mergeWorkstream, undoWorkstreams } from '@/lib/found-workstreams-api';
import type { FoundWorkstream, WorkGroup, WorkstreamsAnswer, WorkstreamsChanged } from '@/lib/types';
import type { Saver } from '../whatsapp/WhatsAppSetupRow';
import { arrangeWork, counted, countsText, hiddenText, looseText, missingText, threadsText, toolTexts } from '../workstreams/work-words';
import { GroupMenu, WorkMenu } from '../workstreams/WorkMenu';
import { WorkNameField } from '../workstreams/WorkNameField';
import { WORK_STEP } from './flow-state';
import { StepLayout } from './StepLayout';

/** A workstream or a group on this screen, by its kind and its ID. */
type Key = `${'work' | 'group'}:${string}`;
const keyOf = (one: FoundWorkstream | WorkGroup): Key => ('groupId' in one ? `work:${one.id}` : `group:${one.id}`);

/** What came of the last change, by the main button. */
interface Said {
  text: string;
  refused?: boolean;
  /** Takes it back. `about` is what comes back then. */
  undo?: { with: string; about: FoundWorkstream | WorkGroup };
}

/** Why no plan sorted the list. Null when one did, or while nobody can tell. */
function reasonText({ reason, note, plan }: WorkstreamsAnswer['finding'], planName: string | null): string | null {
  switch (reason) {
    case null:
      return null;
    case 'no_plan':
      return `Without a plan, ${BRAND.name} can only sort by T3 project. You can add one later in Settings.`;
    case 'not_agreed':
      return `${plan ?? planName ?? 'Your plan'} sorts your work as soon as you agree to it. Until then the list goes by T3 project.`;
    default:
      return note ?? 'No plan could sort your work this time, so the list goes by T3 project.';
  }
}

/** The title and the copy for what there is to show. */
function wordsFor(view: 'loading' | 'unread' | 'finding' | 'unfound' | 'empty' | 'list', live: boolean, sorting: string | null): { title: string; copy: string } {
  switch (view) {
    case 'loading':
    case 'finding':
      return { title: 'Finding your workstreams', copy: `${BRAND.name} looks through your threads, projects, pull requests and tasks. You can go on, the list fills by itself.` };
    case 'unread':
      return { title: 'Your workstreams could not be read', copy: 'Press Try again, or Continue to go on without them for now.' };
    case 'unfound':
      return { title: 'Your workstreams could not be found', copy: `${live ? 'Press Look again, or ' : ''}Continue to go on without them for now.` };
    case 'empty':
      return { title: 'No workstreams yet', copy: 'You can go on. Workstreams appear by themselves as soon as there is work.' };
    case 'list':
      return {
        title: "Here's what you're working on",
        copy: !live ? 'This is a preview, so nothing changes here.'
          : sorting ? `${sorting} is still sorting, so names and groups can change in a moment. You can go on.`
            : 'Press a name to change it. The menu beside it moves, merges or hides it.',
      };
  }
}

/**
 * What the person works on, as Dusk found it: groups with their workstreams, and what each has. They put
 * it right here: a name, the group, two that are one, and what they do not want to see.
 */
export function WorkstreamsStep({ live, planName, touch, saver, onPickPlan, onContinue, onBack }: {
  /** False in a replay of setup, which shows the list and changes nothing. */
  live: boolean;
  /** The plan that the person agreed to, by its name on screen. */
  planName: string | null;
  touch: boolean;
  /** Filled while a name is typed, so the step is left once that is saved. */
  saver?: RefObject<Saver | null>;
  onPickPlan: () => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  const [editing, setEditing] = useState<Key | null>(null);
  const [menu, setMenu] = useState<Key | null>(null);
  const [said, setSaid] = useState<Said | null>(null);
  /** The row that was just changed. It lights up for a moment. */
  const [changed, setChanged] = useState<Key | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const [starting, setStarting] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const work = useFoundWorkstreams(editing !== null || menu !== null);
  const { answer, failed } = work;
  /** Where the keyboard goes on once a change shows, the first of these that is there. */
  const goesTo = useRef<string[]>([]);

  useEffect(() => {
    const marks = goesTo.current;
    if (!marks.length) return;
    goesTo.current = [];
    // Somebody who went on to something else meanwhile stays there.
    if (typeof document === 'undefined' || (document.activeElement && document.activeElement !== document.body)) return;
    const next = marks.map((mark) => document.querySelector<HTMLElement>(`[data-work-at="${CSS.escape(mark)}"]`)).find(Boolean);
    if (!next) return;
    next.focus({ preventScroll: true });
    // Someone with a mouse or a finger looks at the row they pressed, so the page does not jump for them.
    if (next.matches(':focus-visible')) next.scrollIntoView({ block: 'nearest' });
  });

  const look = async () => {
    setStarting(true);
    setSaid(null);
    try {
      await work.change(findWorkstreams);
    } catch (err) {
      setSaid({ text: `${BRAND.name} could not look again. ${failureText(err)}`, refused: true });
    } finally {
      setStarting(false);
    }
  };
  const lookRef = useRef(look);
  lookRef.current = look;
  // Once for each time the step opens: when nothing was looked for yet, the last look did not work, or
  // threads and projects came since. A replay leaves a list as it is.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !answer) return;
    opened.current = true;
    const { state } = answer.finding;
    if (state === 'never' || (live && (state === 'failed' || (state === 'done' && answer.unsorted > 0)))) void lookRef.current();
  }, [answer, live]);
  // What is open goes with its row, or a newer list would wait for it to close for ever.
  const open = editing ?? menu;
  const there = !answer || open === null || [...answer.groups, ...answer.workstreams].some((one) => keyOf(one) === open);
  useEffect(() => {
    if (there) return;
    setEditing(null);
    setMenu(null);
  }, [there]);

  const { shown, hidden } = answer ? arrangeWork(answer) : { shown: [], hidden: { groups: [], workstreams: [] } };
  const hiddenWords = hiddenText(hidden);
  const state = answer?.finding.state;
  const looking = starting || state === 'reading' || state === 'asking';
  const view = !answer ? (failed ? 'unread' : 'loading')
    : shown.length > 0 || hiddenWords ? 'list'
      : looking ? 'finding'
        : state === 'failed' ? 'unfound' : 'empty';
  const sorting = state === 'asking' ? answer?.finding.plan ?? 'Your plan' : null;
  const sorted = state === 'done' && answer?.finding.by === 'plan' ? answer.finding.plan : null;
  const { title, copy } = wordsFor(view, live, sorting);
  const reason = answer ? reasonText(answer.finding, planName) : null;
  const toPlan = answer?.finding.reason === 'no_plan' || answer?.finding.reason === 'not_agreed';
  const notes = answer ? [
    ...(failed ? ['The newest list could not be read, so this one may be old.'] : []),
    ...(state === 'failed' && view === 'list' ? [answer.finding.note ?? 'The last look did not work, so this list may be old.'] : []),
    ...toolTexts(answer.tools),
    ...[missingText(answer.finding.missing), threadsText(shown)].filter((text) => text !== null),
  ].filter((text) => text !== reason) : [];

  /** The rows that the keyboard can go on to when this one leaves the list: those after it, then those before it. */
  const beside = (key: Key): string[] => {
    const all = shown.flatMap(({ group, rows }) => (key.startsWith('work') ? rows.map(keyOf) : [keyOf(group)]));
    const at = all.indexOf(key);
    return [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0)).reverse()].map((one) => `menu ${one}`).concat('hidden', 'look');
  };
  /**
   * Sends a change. Says what came of it, or why it did not work, and lets the keyboard go on from there.
   * Answers with why not, or with null.
   */
  const change = async (about: FoundWorkstream | WorkGroup, send: () => Promise<WorkstreamsChanged>, done: {
    says?: string; failed: string; goes: string[]; lights?: Key;
  }): Promise<string | null> => {
    setSaid(null);
    setChanged(null);
    try {
      const { undo } = await work.change(send);
      goesTo.current = done.goes;
      setChanged(done.lights ?? null);
      if (done.says) setSaid({ text: done.says, ...(undo ? { undo: { with: undo, about } } : {}) });
      return null;
    } catch (err) {
      const gone = err instanceof ApiError && err.status === 404;
      const why = gone ? `“${about.name}” is no longer in the list. This is the list as it is now.` : `${done.failed} ${failureText(err)}`;
      if (gone || done.says) setSaid({ text: why, refused: true });
      return gone ? null : failureText(err);
    }
  };

  const rename = async (one: FoundWorkstream | WorkGroup, name: string, byKey: boolean): Promise<string | null> => {
    const why = await change(one, () => ('groupId' in one ? changeWorkstream(one.id, { name }) : changeWorkGroup(one.id, { name })), {
      failed: 'The name was not saved.', goes: [], lights: keyOf(one),
    });
    if (why === null) closeName(one, byKey);
    return why;
  };
  const closeName = (one: FoundWorkstream | WorkGroup, byKey: boolean) => {
    if (byKey) goesTo.current = [`name ${keyOf(one)}`, 'look'];
    setEditing((now) => (now === keyOf(one) ? null : now));
  };
  const move = (one: FoundWorkstream, to: { groupId: string } | { newGroup: string }) => {
    const where = 'newGroup' in to ? `the new group ${to.newGroup}` : answer?.groups.find((group) => group.id === to.groupId)?.name;
    void change(one, () => changeWorkstream(one.id, to), {
      says: `“${one.name}” moved to ${where}.`, failed: `“${one.name}” was not moved.`, goes: [`menu ${keyOf(one)}`, ...beside(keyOf(one))], lights: keyOf(one),
    });
  };
  const merge = (one: FoundWorkstream, into: FoundWorkstream) => void change(one, () => mergeWorkstream(one.id, into.id), {
    says: `“${one.name}” is part of “${into.name}” now.`, failed: `“${one.name}” was not merged.`, goes: [`menu ${keyOf(into)}`], lights: keyOf(into),
  });
  const hide = (one: FoundWorkstream | WorkGroup) => {
    const isWork = 'groupId' in one;
    const next = !one.hidden;
    void change(one, () => (isWork ? changeWorkstream(one.id, { hidden: next }) : changeWorkGroup(one.id, { hidden: next })), {
      says: !next ? `“${one.name}” shows again.` : isWork ? `“${one.name}” is hidden. The work goes on.` : `${one.name} is hidden. The work in it goes on.`,
      failed: next ? `“${one.name}” was not hidden.` : `“${one.name}” still is hidden.`,
      goes: next ? beside(keyOf(one)) : [`menu ${keyOf(one)}`, 'hidden', 'look'],
      ...(next ? {} : { lights: keyOf(one) }),
    });
  };
  const takeBack = async ({ with: undo, about }: NonNullable<Said['undo']>) => {
    if (undoing) return;
    setUndoing(true);
    setChanged(null);
    try {
      await work.change(() => undoWorkstreams(undo));
      setChanged(keyOf(about));
      setSaid({ text: `“${about.name}” is back as it was.` });
    } catch (err) {
      setSaid({ text: err instanceof ApiError && err.status === 404 ? 'This can no longer be taken back.' : `It was not taken back. ${failureText(err)}`, refused: true });
    } finally {
      goesTo.current = [`menu ${keyOf(about)}`, 'look'];
      setUndoing(false);
    }
  };

  /** A name: a button that turns into a field, or plain words in a replay. */
  const nameOf = (one: FoundWorkstream | WorkGroup) => {
    const key = keyOf(one);
    if (!live) return <span className="work-name">{one.name}</span>;
    if (editing === key) {
      return (
        <WorkNameField
          key={key}
          className="work-field"
          name={one.name}
          label={'groupId' in one ? 'Name of the workstream' : 'Name of the group'}
          saver={saver}
          onSave={(name, byKey) => rename(one, name, byKey)}
          onKeep={(byKey) => closeName(one, byKey)}
        />
      );
    }
    return (
      <button type="button" className="work-name" data-work-at={`name ${key}`} title={one.name} aria-label={`Rename ${one.name}`} onClick={() => edit(key)}>
        {one.name}
      </button>
    );
  };
  const edit = (key: Key) => {
    setSaid(null);
    setMenu(null);
    setEditing(key);
  };
  const menuOf = (one: FoundWorkstream | WorkGroup): ReactNode => {
    const key = keyOf(one);
    // Not there while the name is typed: the menu that opened the field would take the keyboard back as it closes.
    if (!live || editing === key) return null;
    const own = {
      open: menu === key,
      onOpenChange: (open: boolean) => setMenu((now) => (open ? key : now === key ? null : now)),
      trigger: (
        <button type="button" className="onb-icon-btn work-more" data-work-at={`menu ${key}`} aria-label={`More for ${one.name}`}>
          <Ellipsis aria-hidden="true" />
        </button>
      ),
      onRename: () => edit(key),
      onHide: () => hide(one),
    };
    return 'groupId' in one
      ? <WorkMenu {...own} work={one} groups={answer?.groups ?? []} workstreams={answer?.workstreams ?? []} onMove={(to) => move(one, to)} onMerge={(into) => merge(one, into)} />
      : <GroupMenu {...own} group={one} />;
  };

  const again = !answer ? { busy: work.reading, press: work.reload, words: 'Try again' } : { busy: looking, press: () => void look(), words: 'Look again' };
  return (
    <StepLayout
      step={WORK_STEP}
      title={title}
      copy={copy}
      extra={
        <>
          {reason && (
            <div className="work-why" data-work-why={answer?.finding.reason}>
              <p>{reason}</p>
              {toPlan && (
                <button type="button" className="onb-btn" data-size="xs" data-onb-pick-plan onClick={onPickPlan}>
                  {answer?.finding.reason === 'no_plan' ? 'Pick a plan' : 'Go to the plan'}
                </button>
              )}
            </div>
          )}
          {notes.map((note) => <p key={note} className="work-why" data-work-note>{note}</p>)}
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
      <div className="onb-float" data-fit data-onb-work={view} aria-busy={view === 'loading' || looking}>
        <div className="onb-float-head">
          <span className="onb-float-title">Your workstreams</span>
          {(looking || sorted) && answer && (
            <span className="onb-pill" data-tone={looking ? 'brand' : 'ok'} data-work-state={state}>
              <span className="work-pill-text">{sorting ? `${sorting} is sorting` : looking ? 'Looking' : `Sorted by ${sorted}`}</span>
            </span>
          )}
        </div>
        <p className="sr-only" role="status">
          {sorting ? `${sorting} is sorting your work.` : looking || view === 'loading' ? `${BRAND.name} looks for your work.`
            : view === 'list' ? `${sorted ? `Sorted by ${sorted}. ` : ''}${counted(shown.reduce((sum, { rows }) => sum + rows.length, 0), 'workstream')} in ${counted(shown.length, 'group')}.` : ''}
        </p>

        <div className="onb-float-body">
          {(view === 'loading' || view === 'finding') && (
            <div className="work-waits" aria-hidden="true">
              {[62, 44, 55].map((width) => (
                <div key={width}>
                  <div className="onb-skeleton" style={{ height: 13, width: `${width}%` }} />
                  <div className="onb-skeleton" style={{ height: 10, width: `${width - 18}%` }} />
                </div>
              ))}
            </div>
          )}
          {view === 'unread' && (
            <p className="onb-status work-none" data-tone="warn" role="alert"><CircleAlert aria-hidden="true" /> {BRAND.name} did not send the list.</p>
          )}
          {view === 'unfound' && (
            <p className="onb-status work-none" data-tone="warn" role="alert"><CircleAlert aria-hidden="true" /> {answer?.finding.note ?? 'The look did not work.'}</p>
          )}
          {view === 'empty' && (
            <p className="work-none">Start a thread in T3, or connect GitHub, Linear or Plane, and your work comes up here.</p>
          )}

          {shown.map(({ group, rows }, i) => {
            const loose = looseText(group.loose);
            return (
              <section key={group.id} className="work-group" aria-labelledby={`onb-work-group-${i}`} data-work-group={group.id}>
                <div className="work-group-head" data-changed={changed === keyOf(group) || undefined}>
                  <h2 id={`onb-work-group-${i}`} aria-label={group.name}>{nameOf(group)}</h2>
                  {menuOf(group)}
                </div>
                <ul role="list">
                  {rows.map((one) => (
                    <li key={one.id} className="work-row" data-work={one.id} data-changed={changed === keyOf(one) || undefined}>
                      <div>
                        {nameOf(one)}
                        <span className="work-counts">{countsText(one.counts)}</span>
                      </div>
                      {menuOf(one)}
                    </li>
                  ))}
                  {loose && <li className="work-row work-loose">{loose}</li>}
                </ul>
              </section>
            );
          })}

          {hiddenWords && (
            <div className="work-hidden">
              <button type="button" className="onb-link" data-work-at="hidden" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
                <ChevronRight className="size-3" aria-hidden="true" /> {hiddenWords}
              </button>
              {unfolded && (
                <ul role="list">
                  {[...hidden.groups.map(({ group, rows }) => ({ one: group, what: `Group with ${counted(rows.length, 'workstream')}` })),
                    ...hidden.workstreams.map((one) => ({ one, what: answer?.groups.find((group) => group.id === one.groupId)?.name ?? '' }))].map(({ one, what }) => (
                    <li key={keyOf(one)} className="work-row">
                      <div>
                        <span className="work-name">{one.name}</span>
                        <span className="work-counts">{what}</span>
                      </div>
                      {live && <button type="button" className="onb-btn" data-size="xs" data-work-show={one.id} aria-label={`Show ${one.name} again`} onClick={() => hide(one)}>Show again</button>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="onb-float-foot">
          {/* Both places are there from the start, so a screen reader hears what comes into them. */}
          <div className="work-said">
            <p role="status" data-work-said>{said && !said.refused ? said.text : ''}</p>
            <p role="alert" data-work-refused>{said?.refused ? said.text : ''}</p>
            {said?.undo && (
              <button type="button" className="onb-btn" data-size="xs" data-work-undo aria-disabled={undoing || undefined} onClick={() => void takeBack(said.undo!)}>
                Undo
              </button>
            )}
          </div>
          <button type="button" className="onb-btn" data-variant="glow" data-onb-continue aria-keyshortcuts="Enter" onClick={onContinue}>
            Continue {!touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
