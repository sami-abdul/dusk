import { WORK_NAME_MAX } from '@dusk/shared';
import { Fragment, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronRight, CircleDashed, NotebookPen } from 'lucide-react';
import { useOutboxBadges } from '@/components/composer/useOutbox';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { InlineMarkdown } from '@/components/MarkdownText';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useHold } from '@/hooks/useHold';
import { whenCut } from '@/lib/cut-text';
import { isNewGroup } from '@/lib/workstreams-changes';
import type { GroupNeed, WorkHit, WorkSection } from '@/lib/workstreams-list';
import { NO_NEED, needWords, type NeedWords } from '@/lib/workstreams-need';
import type { WorkstreamNeed } from '@/lib/types';
import { finishedCardId } from '@/lib/finished-card';
import { looseLine } from '@/lib/workstreams-words';
import { NameField } from './NameField';
import { DotsButton, NeedCell, WorkRow, type LineActs } from './WorkRow';
import type { LeftWords } from './useWordsBack';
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

/** A line of a group, and when it needs the person for something that is in none of its workstreams, at the place where a row says it. Null once they dealt with that. */
const WithNeed = ({ need, none, nowMs, onNeed, children }: { need: WorkstreamNeed | null | undefined; none: NeedWords; nowMs: number; onNeed: () => void; children: ReactNode }) => (need === undefined ? children : (
  <div className="work-fold-need">
    {children}
    <NeedCell need={need ? needWords(need, nowMs) : none} onPress={onNeed} />
  </div>
));

/** The name of a group. A press shows what the group is about, and the menu changes it. */
function GroupLine({ index, register, id, name, count, chosen, held, naming, onOpen, onMenu, onNamed, typedName }: LineActs & {
  index: number; register: Register; id: string; name: string; count: number; chosen: boolean; held: boolean; naming: boolean; onOpen: (groupId: string) => void;
}) {
  const one: Chosen = { kind: 'group', id };
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  const hold = useHold((at) => onMenu(one, at));
  return (
    <div
      ref={ref}
      className="work-group"
      data-work-group-line={id}
      data-work-chosen={chosen ? '' : undefined}
      data-work-held={held ? '' : undefined}
      {...hold}
      onClick={() => onOpen(id)}
    >
      <h2 className="flex min-w-0">
        {naming
          ? <NameField value={name} label={`New name for ${name}`} max={WORK_NAME_MAX} className="work-name-field" typed={typedName} onDone={(next, byKey) => onNamed(one, next, byKey)} />
          : <button type="button" className="work-group-name" {...whenCut(name)}>{name}</button>}
      </h2>
      {count > 0 && <span className="work-group-count">{count}</span>}
      <DotsButton name={name} held={held} onPress={(button) => onMenu(one, button)} />
    </div>
  );
}

export interface WorkListProps extends LineActs {
  sections: readonly WorkSection[];
  /** The name of a workstream's group, for the pinned ones, which stand outside theirs. */
  groupName: (groupId: string) => string;
  chosen: Chosen | null;
  /** The one whose menu is open. */
  held: Chosen | null;
  /** The one whose name is being typed in the list. */
  naming: Chosen | null;
  /** Whether the mouse can take a workstream to another group. */
  drags: boolean;
  /** The workstream that shows its tasks. */
  open: string | null;
  /** Whether the panel shows the pull requests of the chosen one. */
  pulls: boolean;
  /** On a phone a press opens a page and nothing unfolds. */
  phone: boolean;
  /** The groups whose quiet ones show. */
  unfolded: ReadonlySet<string>;
  /** Words about something finished whose box is gone. Their row says so, and its panel holds them. */
  unsent?: readonly Pick<LeftWords, 'of' | 'sent'>[];
  /** What stands where nothing needs the person. */
  none?: NeedWords;
  /** While a row folds or unfolds, the highlight under the mouse has no steady place. */
  moving: boolean;
  nowMs: number;
  hoverRef: RefObject<HTMLDivElement | null>;
  onOpen: (id: string) => void;
  onFold: (id: string) => void;
  onPulls: (id: string) => void;
  onNeed: (one: Chosen) => void;
  /** `about` leads to what the group is about and what belongs to no workstream, with the words that a search found there. */
  onOpenGroup: (groupId: string, about?: { words?: string }) => void;
  onNear: (id: string) => void;
  onUnfold: (groupId: string) => void;
  /** What the open workstream holds. */
  children: ReactNode;
}

const NONE_LEFT: readonly Pick<LeftWords, 'of' | 'sent'>[] = [];

/** The groups with their workstreams, or the days on which some of them need the person. The quiet ones of a group stand behind one line. */
export function WorkList({
  sections, groupName, chosen, held, naming, drags, open, pulls, phone, unfolded, unsent = NONE_LEFT, none = NO_NEED, moving, nowMs, hoverRef, onOpen, onFold, onPulls, onNeed, onOpenGroup, onNear, onUnfold, onMenu, onNamed, typedName, children,
}: WorkListProps) {
  const hover = useFluidHover(hoverRef, { axis: 'y' });
  /** The line of a group that was pressed. Its name and what belongs to no workstream open the same panel, and one of them is marked. */
  const [pressed, setPressed] = useState<'name' | 'loose'>('name');
  const openGroup = (line: typeof pressed, about?: { words?: string }) => (id: string) => {
    setPressed(line);
    onOpenGroup(id, about);
  };
  const needGroup = (id: string) => {
    setPressed('loose');
    onNeed({ kind: 'group', id });
  };
  const is = (one: Chosen | null, kind: Chosen['kind'], id: string) => one?.kind === kind && one.id === id;
  const badges = useOutboxBadges();
  const toldOf = ({ row: { id, finished } }: WorkHit) => {
    const told = finished.map((piece) => badges.get(finishedCardId(piece))).find(Boolean)?.status;
    const left = told ? [] : unsent.filter(({ of }) => of === id);
    return told ?? (left.length === 0 ? null : left.some(({ sent }) => sent === 'maybe') ? 'unconfirmed' : 'failed');
  };
  let index = 0;
  const row = (hit: WorkHit, apart = false) => (
    <WorkRow
      key={hit.row.id}
      hit={hit}
      index={index++}
      chosen={is(chosen, 'work', hit.row.id)}
      open={phone ? null : open === hit.row.id}
      pulls={pulls && is(chosen, 'work', hit.row.id)}
      groupName={apart ? groupName(hit.row.groupId) : null}
      held={is(held, 'work', hit.row.id)}
      naming={is(naming, 'work', hit.row.id)}
      drags={drags}
      told={toldOf(hit)}
      none={none}
      nowMs={nowMs}
      registerItem={hover.registerItem}
      onOpen={onOpen}
      onFold={onFold}
      onPulls={onPulls}
      onNeed={onNeed}
      onNear={onNear}
      onMenu={onMenu}
      onNamed={onNamed}
      typedName={typedName}
    >
      {open === hit.row.id ? children : undefined}
    </WorkRow>
  );
  const needLine = ({ group: { id, name, nextNeeded } }: GroupNeed) => (
    <WithNeed key={`group:${id}`} need={nextNeeded} none={none} nowMs={nowMs} onNeed={() => needGroup(id)}>
      <FoldLine index={index++} register={hover.registerItem} icon={CircleDashed as typeof ChevronRight} data-work-group-need={id} data-work-chosen={is(chosen, 'group', id) ? '' : undefined} onPress={() => needGroup(id)}>
        <b>{name}</b>&ensp;·&ensp;not in a workstream
      </FoldLine>
    </WithNeed>
  );
  /** One list with one key for each line, so that none is drawn anew when another one comes to stand beside it. */
  const linesOf = ({ kind, rows, groups }: WorkSection) => {
    const needsAt = (at: number) => groups.filter(({ under }) => under === at).map(needLine);
    // A row that stands outside its group says which one that is
    return [...rows.flatMap((hit, at) => [...needsAt(at), row(hit, kind !== 'group')]), ...needsAt(rows.length)];
  };
  return (
    <div ref={hoverRef} {...hover.handlers} data-work-folds={phone ? undefined : ''} className="relative">
      <FluidHoverHighlight hover={hover} hidden={moving} className="rounded-[11px]" />
      {sections.map((section) => {
        const { id, name, kind, day, count, quiet, loose, looseFound, found, nextNeeded } = section;
        const shown = unfolded.has(id);
        return (
          <section key={id} data-work-group={id} aria-label={name} className="pt-3.5 max-md:pt-3">
            {/* A new group has no ID until the server answers, so nothing can be done with it yet */}
            {kind !== 'group' || isNewGroup(id) ? (
              <div className="work-group" data-work-day={day?.standing}>
                <h2 className="work-group-name">{name}</h2>
                {count > 0 && <span className="work-group-count">{count}</span>}
              </div>
            ) : (
              <GroupLine index={index++} register={hover.registerItem} id={id} name={name} count={count} chosen={is(chosen, 'group', id) && (pressed === 'name' || !loose)} held={is(held, 'group', id)} naming={is(naming, 'group', id)} onOpen={openGroup('name')} onMenu={onMenu} onNamed={onNamed} typedName={typedName} />
            )}
            {found && (
              <FoldLine index={index++} register={hover.registerItem} icon={NotebookPen as typeof ChevronRight} data-work-group-found={id} onPress={() => openGroup('name', {})(id)}>
                <b>Context</b>&ensp;{found}
              </FoldLine>
            )}
            {linesOf(section)}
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
              <WithNeed need={nextNeeded} none={none} nowMs={nowMs} onNeed={() => needGroup(id)}>
                <FoldLine
                  index={index++}
                  register={hover.registerItem}
                  icon={CircleDashed as typeof ChevronRight}
                  data-work-loose={id}
                  data-work-chosen={is(chosen, 'group', id) && pressed === 'loose' ? '' : undefined}
                  onPress={() => (looseLine(loose) ? openGroup('loose', { words: looseFound?.words })(id) : needGroup(id))}
                >
                  {looseLine(loose) ? <><b>{looseLine(loose)}</b>&ensp;without a workstream</> : <b>Not in a workstream</b>}
                  {looseFound && <>&ensp;·&ensp;{looseFound.first.ref} <InlineMarkdown plainLinks text={looseFound.first.text} /></>}
                </FoldLine>
              </WithNeed>
            )}
          </section>
        );
      })}
    </div>
  );
}
