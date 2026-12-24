import { Fragment, useRef, type ReactNode, type RefObject } from 'react';
import { ChevronRight, CircleDashed } from 'lucide-react';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import type { WorkHit, WorkSection } from '@/lib/workstreams-list';
import { looseLine } from '@/lib/workstreams-words';
import { WorkRow } from './WorkRow';
import type { Chosen } from './useWorkDetails';

type Register = (index: number, el: HTMLElement | null) => void;

/** One line in place of several rows. */
function FoldLine({ index, register, icon: Icon = ChevronRight, onPress, children, ...props }: {
  index: number; register: Register; icon?: typeof ChevronRight; onPress: () => void; children: ReactNode; 'aria-expanded'?: boolean;
} & { [key: `data-${string}`]: string | undefined }) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  return (
    <button ref={ref} type="button" className="work-fold" onClick={onPress} {...props}>
      <Icon className="size-3.5" strokeWidth={1.8} aria-hidden />
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}

export interface WorkListProps {
  sections: readonly WorkSection[];
  /** The name of a workstream's group, for the pinned ones, which stand outside theirs. */
  groupName: (groupId: string) => string;
  chosen: Chosen | null;
  /** The workstream that shows its tasks. */
  open: string | null;
  /** On a phone a press opens a page and nothing unfolds. */
  phone: boolean;
  /** The groups whose quiet ones show. */
  unfolded: ReadonlySet<string>;
  /** While a row folds or unfolds, the highlight under the mouse has no steady place. */
  moving: boolean;
  nowMs: number;
  hoverRef: RefObject<HTMLDivElement | null>;
  onOpen: (id: string) => void;
  onOpenLoose: (groupId: string) => void;
  onNear: (id: string) => void;
  onUnfold: (groupId: string) => void;
  /** What the open workstream holds. */
  children: ReactNode;
}

/** The groups with their workstreams. The quiet ones of a group stand behind one line. */
export function WorkList({
  sections, groupName, chosen, open, phone, unfolded, moving, nowMs, hoverRef, onOpen, onOpenLoose, onNear, onUnfold, children,
}: WorkListProps) {
  const hover = useFluidHover(hoverRef, { axis: 'y' });
  let index = 0;
  const row = (hit: WorkHit, pinned = false) => (
    <WorkRow
      key={hit.row.id}
      hit={hit}
      index={index++}
      chosen={chosen?.kind === 'work' && chosen.id === hit.row.id}
      open={phone ? null : open === hit.row.id}
      groupName={pinned ? groupName(hit.row.groupId) : null}
      nowMs={nowMs}
      registerItem={hover.registerItem}
      onOpen={onOpen}
      onNear={onNear}
    >
      {open === hit.row.id ? children : undefined}
    </WorkRow>
  );
  return (
    <div ref={hoverRef} {...hover.handlers} className="relative">
      <FluidHoverHighlight hover={hover} hidden={moving} className="rounded-[11px]" />
      {sections.map(({ id, name, pinned, count, rows, quiet, loose }) => {
        const shown = unfolded.has(id);
        return (
          <section key={id} data-work-group={id} aria-label={name} className="pt-3.5 max-md:pt-3">
            <div className="flex h-[30px] items-center gap-[7px] pr-1.5 pl-3 max-md:pl-2.5">
              <h2 className="min-w-0 truncate text-[13px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>{name}</h2>
              {count > 0 && <span className="text-[11.5px] tabular-nums text-[var(--ink-tertiary)]">{count}</span>}
            </div>
            {rows.map((hit) => row(hit, pinned))}
            {quiet.length > 0 && (
              <Fragment>
                <FoldLine index={index++} register={hover.registerItem} aria-expanded={shown} data-work-quiet={id} onPress={() => onUnfold(id)}>
                  <b>{quiet.length} quiet</b>
                  {!shown && <>&ensp;{quiet.map((hit) => hit.row.name).join(', ')}</>}
                </FoldLine>
                {shown && quiet.map((hit) => row(hit))}
              </Fragment>
            )}
            {loose && (
              <FoldLine
                index={index++}
                register={hover.registerItem}
                icon={CircleDashed as typeof ChevronRight}
                data-work-loose={id}
                data-work-chosen={chosen?.kind === 'group' && chosen.id === id ? '' : undefined}
                onPress={() => onOpenLoose(id)}
              >
                <b>{looseLine(loose)}</b>&ensp;without a workstream
              </FoldLine>
            )}
          </section>
        );
      })}
    </div>
  );
}
