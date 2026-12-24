import { BRAND, WORK_NAME_MAX } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { memo, useRef, type ReactNode, type RefObject } from 'react';
import { ChevronRight, Ellipsis, GitPullRequest, Pin } from 'lucide-react';
import { InlineMarkdown } from '@/components/MarkdownText';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useHold, type Point } from '@/hooks/useHold';
import { fullMoment, shortAge } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import type { WorkHit } from '@/lib/workstreams-list';
import { STANDING_WORDS, counted, namesInShort, statusLine } from '@/lib/workstreams-words';
import { Fold } from './Fold';
import { NameField } from './NameField';
import { StandingMark, WorkFace } from './WorkMarks';
import type { Chosen } from './useWorkDetails';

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
  nowMs: number;
  registerItem: (index: number, el: HTMLElement | null) => void;
  /** Shows in the panel what needs the person there. */
  onOpen: (id: string) => void;
  /** Unfolds its tasks, or folds them again. */
  onFold: (id: string) => void;
  /** Shows its pull requests in the panel. */
  onPulls: (id: string) => void;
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

/** One workstream: how it stands, where it stands, what comes next and who it waits on. */
export const WorkRow = memo(function WorkRow({
  hit: { row, found }, index, chosen, open: unfolded, pulls, groupName, held, naming, drags, nowMs, registerItem, onOpen, onFold, onPulls, onNear, onMenu, onNamed, typedName, children,
}: WorkRowProps) {
  const open = unfolded === true;
  const one: Chosen = { kind: 'work', id: row.id };
  const hold = useHold((at) => onMenu(one, at));
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);

  const status = statusLine(row, nowMs);
  const { waitsOn } = row;
  const pullCount = row.counts.pullRequests;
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
            <span className="work-standing-line"><span className="work-standing">{STANDING_WORDS[row.standing]}</span>{groupName && ' · '}</span>
            {groupName}
          </span>
        </div>
        <div className="work-say">
          <div className="work-lines">
            <p className="work-status" {...whenCut(status)}>{status}</p>
            {found ? (
              <p className="work-next" data-work-found={found.kind} {...whenCut(found.kind === 'task' || found.kind === 'pull_request' ? plainWords(found.text) : found.text)}>
                <span>{found.kind === 'context' ? 'Context' : found.ref ?? 'In'}</span>
                {found.kind === 'task' || found.kind === 'pull_request' ? <InlineMarkdown plainLinks text={found.text} /> : found.text}
              </p>
            ) : row.next && (
              <p className="work-next" {...whenCut(row.next.text)}><span>Next</span>{row.next.text}</p>
            )}
          </div>
          {waitsOn.length > 0 && (
            <div className="work-on" title={waitsOn.length > 2 ? `Waits on ${waitsOn.join(', ')}` : undefined}>
              <span className="work-faces">{waitsOn.slice(0, 2).map((name) => <WorkFace key={name} name={name} beside={waitsOn} />)}</span>
              <span className="work-on-words">Waits on {namesInShort(waitsOn)}</span>
            </div>
          )}
        </div>
        <span className="work-pulls">
          {pullCount > 0 && (
            <button
              type="button"
              data-work-pulls={pullCount}
              aria-pressed={pulls}
              aria-label={`${counted(pullCount, 'pull request')} of ${row.name}`}
              title={`Show ${counted(pullCount, 'pull request')}`}
              onClick={(event) => {
                event.stopPropagation();
                onPulls(row.id);
              }}
            >
              <GitPullRequest className="size-3.5" strokeWidth={1.9} aria-hidden />
              {pullCount}
            </button>
          )}
        </span>
        <div className="work-end">
          <time className="work-when" dateTime={row.movedAt ?? undefined} title={row.movedAt ? `Last moved ${fullMoment(row.movedAt)}` : undefined}>{shortAge(row.movedAt, nowMs)}</time>
          <DotsButton name={row.name} held={held} onPress={(button) => onMenu(one, button)} />
        </div>
      </div>
      <Fold open={open}>{children}</Fold>
    </article>
  );
});
