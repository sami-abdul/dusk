import { BRAND, WORK_NAME_MAX } from '@dusk/shared';
import { memo, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronRight, Ellipsis, Pin } from 'lucide-react';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useHold, type Point } from '@/hooks/useHold';
import { fullMoment, shortAge } from '@/lib/comms-words';
import type { WorkHit } from '@/lib/workstreams-list';
import { STANDING_WORDS, namesInShort, statusLine } from '@/lib/workstreams-words';
import { NameField } from './NameField';
import { StandingMark, WorkFace } from './WorkMarks';
import type { Chosen } from './useWorkDetails';

/** As long as a row takes to fold. What it holds stays drawn until then. */
export const FOLD_MS = 260;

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
  /** Whether its tasks show under it. Null where a press opens a page of its own, as on a phone. */
  open: boolean | null;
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
  onOpen: (id: string) => void;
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
  hit: { row, found }, index, chosen, open: unfolded, groupName, held, naming, drags, nowMs, registerItem, onOpen, onNear, onMenu, onNamed, typedName, children,
}: WorkRowProps) {
  const open = unfolded === true;
  const one: Chosen = { kind: 'work', id: row.id };
  const hold = useHold((at) => onMenu(one, at));
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  // Kept while it folds, so that the lines leave with the motion and not before it
  const inside = useRef<ReactNode>(null);
  const [folding, setFolding] = useState(false);
  if (open) inside.current = children;
  const was = useRef(open);
  useEffect(() => {
    if (was.current === open) return;
    was.current = open;
    setFolding(!open);
    if (open) return;
    const timer = setTimeout(() => setFolding(false), FOLD_MS);
    return () => clearTimeout(timer);
  }, [open]);
  const drawn = open || folding || was.current;

  const status = statusLine(row, nowMs);
  const { waitsOn } = row;
  /** A press beside the name puts the focus on it too, so that Enter folds the row again. */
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
        <span className="work-mark">
          <StandingMark standing={row.standing} />
          <ChevronRight className="work-chevron size-[15px]" strokeWidth={1.8} aria-hidden />
        </span>
        <div className="work-who">
          <div className="flex min-w-0 items-center gap-[5px]">
            {naming ? (
              <NameField value={row.name} label={`New name for ${row.name}`} max={WORK_NAME_MAX} placeholder={FOUND_NAME} className="work-name-field" typed={typedName} onDone={(name, byKey) => onNamed(one, name, byKey)} />
            ) : (
              <button type="button" className="work-name" aria-expanded={unfolded ?? undefined} title={row.name} onFocus={() => onNear(row.id)}>{row.name}</button>
            )}
            {row.pinned && !groupName && <Pin className="size-3 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-label="Pinned" />}
          </div>
          <span className="work-word">
            <span className="work-standing-line"><span className="work-standing">{STANDING_WORDS[row.standing]}</span>{groupName && ' · '}</span>
            {groupName}
          </span>
        </div>
        <div className="work-say">
          <p className="work-status" title={status}>{status}</p>
          {found ? (
            <p className="work-next" data-work-found={found.kind} title={found.text}><span>{found.kind === 'context' ? 'Context' : found.ref ?? 'In'}</span>{found.text}</p>
          ) : row.next && (
            <p className="work-next" title={row.next.text}><span>Next</span>{row.next.text}</p>
          )}
        </div>
        <div className="work-on" title={waitsOn.length > 0 ? `Waits on ${waitsOn.join(', ')}` : undefined}>
          {waitsOn.length > 0 && (
            <>
              <span className="work-faces">{waitsOn.slice(0, 2).map((name) => <WorkFace key={name} name={name} beside={waitsOn} />)}</span>
              <span className="work-on-words">Waits on {namesInShort(waitsOn)}</span>
            </>
          )}
        </div>
        <div className="work-end">
          <time className="work-when" dateTime={row.movedAt ?? undefined} title={row.movedAt ? `Last moved ${fullMoment(row.movedAt)}` : undefined}>{shortAge(row.movedAt, nowMs)}</time>
          <DotsButton name={row.name} held={held} onPress={(button) => onMenu(one, button)} />
        </div>
      </div>
      <div className="work-more" inert={!open}><div>{drawn && <div>{inside.current}</div>}</div></div>
    </article>
  );
});
