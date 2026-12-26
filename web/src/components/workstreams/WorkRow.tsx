import { BRAND, WORK_NAME_MAX } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { memo, useRef, type ReactNode, type RefObject } from 'react';
import { ChevronRight, Ellipsis, GitPullRequest, ListChecks, Pin } from 'lucide-react';
import { InlineMarkdown } from '@/components/MarkdownText';
import type { CardOutboxBadge } from '@/components/composer/useOutbox';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useHold, type Point } from '@/hooks/useHold';
import { fullMoment, shortAge } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import { doneIn, openIn, pullLines, type WorkFound, type WorkHit } from '@/lib/workstreams-list';
import { rowNeed, whatOf, type NeedWords } from '@/lib/workstreams-need';
import { STANDING_WORDS, TOLD_WORDS, counted, namesInShort, statusLine } from '@/lib/workstreams-words';
import { Fold } from './Fold';
import { NameField } from './NameField';
import { RowProgress } from './WorkBar';
import { StandingMark, WorkFace } from './WorkMarks';
import type { Chosen } from './useWorkDetails';

/** What a search found, where nothing has a number of its own. */
const FOUND_WORDS: Partial<Record<WorkFound['kind'], string>> = { context: 'Context', finished: 'Done' };

/** Stands in the field of a name that the person emptied. */
export const FOUND_NAME = `The name that ${BRAND.name} finds`;

/** What the lines of the list tell the page. None of these changes, so that a line is drawn only when its own work did. */
export interface LineActs {
  /** Opens the menu: under the button that was pressed, or at the mouse or the finger. */
  onMenu: (one: Chosen, at: HTMLElement | Point) => void;
  /** Gets the name that was typed in the line, or null. */
  onNamed: (one: Chosen, name: string | null, byKey: boolean) => void;
  /** What stands in the field of a name so far. */
  typedName?: RefObject<string | null>;
}

export interface WorkRowProps extends LineActs {
  hit: WorkHit;
  index: number;
  chosen: boolean;
  /** Whether its tasks show under it. Null where nothing unfolds, as on a phone. */
  open: boolean | null;
  /** Its pull requests are what the panel shows. */
  pulls: boolean;
  /** Its group, where the row does not stand under it. */
  groupName: string | null;
  /** Its menu is open. */
  held: boolean;
  /** Its name is being typed here. */
  naming: boolean;
  /** Whether the mouse can take it to another group. */
  drags: boolean;
  /** How far the person's words about something finished there are, as long as T3 does not have them. */
  told?: CardOutboxBadge['status'] | null;
  /** What stands where nothing needs the person. */
  none?: NeedWords;
  nowMs: number;
  registerItem: (index: number, el: HTMLElement | null) => void;
  /** Shows in the panel what needs the person there. */
  onOpen: (id: string) => void;
  /** Unfolds its tasks, or folds them again. */
  onFold: (id: string) => void;
  /** Shows its pull requests in the panel. */
  onPulls: (id: string) => void;
  /** Opens in the panel what the person is needed for next, or what waits for their look. */
  onNeed: (one: Chosen) => void;
  /** The mouse or the focus came near it, so what it holds can be read already. */
  onNear: (id: string) => void;
  /** What it holds, given while it is open. */
  children?: ReactNode;
}

/** Opens the menu of its line. Beside a mouse it comes up once that is over the line, or with the keyboard. */
export function DotsButton({ name, held, onPress }: { name: string; held: boolean; onPress: (button: HTMLElement) => void }) {
  return (
    <button
      type="button"
      className="work-dots"
      data-work-dots="line"
      aria-label={`Change ${name}`}
      aria-haspopup="menu"
      aria-expanded={held}
      onClick={(event) => {
        event.stopPropagation();
        onPress(event.currentTarget);
      }}
    >
      <Ellipsis className="size-[15px]" strokeWidth={1.8} aria-hidden />
    </button>
  );
}

/** When the person is needed there next, and for what. It stands at the same place in every line, and a press opens it. */
export function NeedCell({ need: { tone, when, what }, onPress }: { need: NeedWords; onPress: () => void }) {
  const words = (
    <span className="work-need-words">
      <span className="work-need-when" {...whenCut(when)}>{when}</span>
      {what && <><span className="work-need-colon">: </span><span className="work-need-what" {...whenCut(what)}>{what}</span></>}
    </span>
  );
  if (tone === 'none') return <div className="work-need" data-work-need={tone}>{words}</div>;
  return (
    <button
      type="button"
      className="work-need"
      data-work-need={tone}
      onClick={(event) => {
        event.stopPropagation();
        onPress();
      }}
    >
      {words}
    </button>
  );
}

/** One workstream: how it stands, where it stands, what comes next, and when it needs the person. */
export const WorkRow = memo(function WorkRow({
  hit: { row, found }, index, chosen, open: unfolded, pulls, groupName, held, naming, drags, told = null, none, nowMs, registerItem, onOpen, onFold, onPulls, onNeed, onNear, onMenu, onNamed, typedName, children,
}: WorkRowProps) {
  const open = unfolded === true;
  const one: Chosen = { kind: 'work', id: row.id };
  const hold = useHold((at) => onMenu(one, at));
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);

  const status = statusLine(row, nowMs);
  const done = doneIn(row);
  const need = rowNeed(row, nowMs, none);
  /** How to look at what is done, where the day of a later ask has the place for that. */
  const look = done && need.tone !== 'look' ? done.look : null;
  /** Left out where it says once more what the person is needed for. */
  const next = done ? look : row.next && whatOf({ what: row.next.text.replace(/^Answer: /, '') }) !== need.what ? row.next.text : null;
  const [moved, movedWord] = done ? [done.at, 'Done'] : [row.movedAt, 'Last moved'];
  const { waitsOn } = row;
  const pullCount = row.counts.pullRequests;
  const tasksOnly = !pullLines(row) && (row.counts.tasks > 0 || !!row.progress?.all);
  const inPanel = tasksOnly ? 'Show tasks and modules' : pullCount > 0 ? `Show ${counted(pullCount, 'pull request')}` : openIn(row.stages) > 0 ? 'Show what is at work' : 'Show what was merged';
  /** A press beside the name puts the focus on it too, so that the next key means this row. */
  const press = () => {
    ref.current?.querySelector<HTMLElement>('.work-name')?.focus({ preventScroll: true });
    onOpen(row.id);
  };
  return (
    <article
      data-work-row={row.id}
      data-standing={row.standing}
      data-work-chosen={chosen ? '' : undefined}
      data-work-open={open ? '' : undefined}
      data-work-held={held ? '' : undefined}
      aria-label={row.name}
      className="relative"
    >
      <div ref={ref} className="work-row" draggable={drags && !naming} {...hold} onClick={press} onMouseEnter={() => onNear(row.id)}>
        {/* An open one can be folded, also once the last of its tasks is done */}
        {unfolded !== null && (row.counts.tasks > 0 || open) && (
          <button
            type="button"
            className="work-arrow"
            aria-expanded={open}
            aria-label={`${row.counts.tasks > 0 ? counted(row.counts.tasks, 'task') : 'Tasks'} of ${row.name}`}
            title={open ? 'Fold the tasks' : `Show ${counted(row.counts.tasks, 'task')}`}
            onClick={(event) => {
              event.stopPropagation();
              onFold(row.id);
            }}
          >
            <ChevronRight className="size-[14px]" strokeWidth={2} aria-hidden />
          </button>
        )}
        <span className="work-mark"><StandingMark standing={row.standing} /></span>
        <div className="work-who">
          <div className="flex min-w-0 items-center gap-[5px]">
            {naming ? (
              <NameField value={row.name} label={`New name for ${row.name}`} max={WORK_NAME_MAX} placeholder={FOUND_NAME} className="work-name-field" typed={typedName} onDone={(name, byKey) => onNamed(one, name, byKey)} />
            ) : (
              <button type="button" className="work-name" {...whenCut(row.name)} onFocus={() => onNear(row.id)}>{row.name}</button>
            )}
            {row.pinned && !groupName && <Pin className="size-3 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-label="Pinned" />}
          </div>
          <span className="work-word">
            {/* That it needs the person stands in a place of its own, and there it says when */}
            {row.standing !== 'needs_you' && (
              <span className="work-standing-line">
                {waitsOn.length > 0 ? (
                  <span className="work-on" title={waitsOn.length > 2 ? `Waits on ${waitsOn.join(', ')}` : undefined}>
                    <span className="work-faces">{waitsOn.slice(0, 2).map((name) => <WorkFace key={name} name={name} beside={waitsOn} small />)}</span>
                    <span className="work-on-words">Waits on {namesInShort(waitsOn)}</span>
                  </span>
                ) : <span className="work-standing">{STANDING_WORDS[row.standing]}</span>}
                {groupName && ' · '}
              </span>
            )}
            {groupName}
          </span>
        </div>
        <RowProgress row={row} />
        <div className="work-lines">
          <p className="work-status" {...whenCut(status)}>{status}</p>
          {found ? (
            <p className="work-next" data-work-found={found.kind} {...whenCut(found.kind === 'task' || found.kind === 'pull_request' ? plainWords(found.text) : found.text)}>
              <span>{FOUND_WORDS[found.kind] ?? found.ref ?? 'In'}</span>
              {found.kind === 'task' || found.kind === 'pull_request' ? <InlineMarkdown plainLinks text={found.text} /> : found.text}
            </p>
          ) : told ? <p className="work-next" data-work-told={told}>{TOLD_WORDS[told]}</p> : next && (
            <p className="work-next" data-work-how={look ? '' : undefined} {...whenCut(next)}><span>Next</span>{next}</p>
          )}
        </div>
        <NeedCell need={need} onPress={() => onNeed(one)} />
        <span className="work-pulls">
          {(tasksOnly || pullLines(row) > 0) && (
            <button
              type="button"
              data-work-pulls={pullCount}
              aria-pressed={pulls}
              aria-label={`${tasksOnly ? 'Tasks and modules' : pullCount > 0 ? counted(pullCount, 'pull request') : 'Pull requests'} of ${row.name}`}
              title={inPanel}
              onClick={(event) => {
                event.stopPropagation();
                onPulls(row.id);
              }}
            >
              {tasksOnly ? <ListChecks className="size-4" aria-hidden /> : <GitPullRequest className="size-3.5" strokeWidth={1.9} aria-hidden />}
              {pullCount > 0 && pullCount}
            </button>
          )}
        </span>
        <div className="work-end">
          <time className="work-when" dateTime={moved ?? undefined} title={moved ? `${movedWord} ${fullMoment(moved)}` : undefined}>{shortAge(moved, nowMs)}</time>
          <DotsButton name={row.name} held={held} onPress={(button) => onMenu(one, button)} />
        </div>
      </div>
      <Fold open={open}>{children}</Fold>
    </article>
  );
});
