import { plainWords } from '@dusk/shared/markdown';
import { useState, type ReactNode } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { InlineMarkdown } from '@/components/MarkdownText';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import type { FoundTask, FoundWorkstream } from '@/lib/types';
import { cn } from '@/lib/utils';
import { contentsOf, type WorkInside } from '@/lib/workstreams-list';
import { whenWords } from '@/lib/comms-words';
import { taskState, todayKey } from '@/lib/workstreams-words';
import { OwnFace, TaskMark, WorkFace } from './WorkMarks';

/** How many of a kind show before the rest has to be asked for. */
export const FIRST_FEW = 6;
/** Puts the words of a button under the marks of the lines above it. */
const MORE = '-ml-3 max-md:-ml-4 pointer-coarse:-ml-4';

/** The first few of a list, and one press for all of it. */
export function FirstFew<T>({ of, few = FIRST_FEW, children, className }: {
  of: readonly T[]; few?: number; children: (shown: readonly T[]) => ReactNode; className?: string;
}) {
  const [all, setAll] = useState(false);
  // One line more costs no more room than the button that would stand in its place
  const cut = !all && of.length > few + 1;
  return (
    <>
      {children(cut ? of.slice(0, few) : of)}
      {cut && <Button type="button" variant="ghost" data-show-all={of.length} className={className} onClick={() => setAll(true)}>{`Show all ${of.length}`}</Button>}
    </>
  );
}

/** The whole line leads to the task. What else stands in it lies above that. */
function ItemLink({ url, title, struck = false }: { url: string; title: string; struck?: boolean }) {
  const href = safeHttpUrl(url);
  const label = plainWords(title);
  const look = cn('work-item-title', struck && 'text-[var(--ink-tertiary)]');
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      {...whenCut(label)}
      className={cn(look, "outline-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--brand)]")}
    >
      <InlineMarkdown plainLinks text={title} />
    </a>
  ) : <span {...whenCut(label)} className={look}><InlineMarkdown plainLinks text={title} /></span>;
}

export function TaskItem({ task, nowMs, extended }: { extended?: boolean; task: FoundTask; nowMs: number }) {
  const state = taskState(task, nowMs);
  return (
    <li className="work-item" data-work-task={task.issueKey}>
      <span className="work-item-mark" title={task.stateName}><TaskMark {...task} /></span>
      <span className="work-item-key">{task.issueKey}</span>
      <ItemLink url={task.url} title={task.title} struck={task.stateGroup === 'completed' || task.stateGroup === 'cancelled'} />
      <span data-tone={state.tone} title={fullMoment(task.dueDate) || undefined} className="work-item-state">
        {extended ? [task.stateName, task.mine ? 'You' : task.assigneeName ?? 'Unassigned', task.dueDate && 'Due ' + whenWords(task.dueDate, nowMs)].filter(Boolean).join(' · ') : state.text}
      </span>
      <span className="work-item-face" title={task.mine ? 'You' : task.assigneeName ?? 'Nobody yet'}>
        {task.mine ? <OwnFace /> : task.assigneeName && <WorkFace name={task.assigneeName} />}
        <span className="sr-only">{task.mine ? 'You' : task.assigneeName ?? 'Nobody yet'}</span>
      </span>
    </li>
  );
}

function Part({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section>
      <h3 className="flex items-baseline gap-1.5 pt-2 pb-[3px] text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
        {title}
        <span className="text-[11px] tabular-nums text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 440' }}>{count}</span>
      </h3>
      {children}
    </section>
  );
}

export interface WorkItemsProps {
  inside: WorkInside | undefined;
  counts: FoundWorkstream['counts'];
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  /** Says what the lines are, where no row above them does. */
  titled?: boolean;
}

/** The tasks of a workstream, the open ones first. */
export function WorkItems({ inside, counts, failed, onRetry, nowMs, titled = false }: WorkItemsProps) {
  const [past, setPast] = useState(false);
  if (!inside) {
    if (failed) {
      return (
        <p data-work-items="failed" className="flex flex-wrap items-center gap-2 py-1 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
          The tasks could not be read.
          <Button type="button" variant="ghost" leadingIcon={RefreshCw} onClick={onRetry}>Try again</Button>
        </p>
      );
    }
    // As many bones as there will be lines, so that nothing jumps when they come
    return (
      <div data-work-items="reading" role="status" aria-label="Reading the tasks" className={titled ? 'pt-7' : undefined}>
        {Array.from({ length: Math.min(FIRST_FEW, Math.max(1, counts.tasks)) }, (_, at) => (
          <div key={at} className="flex h-[34px] items-center gap-2.5">
            <SkeletonBone className="size-[15px] rounded-full" />
            <SkeletonBone className="h-3 w-12" />
            <SkeletonBone className="h-3" style={{ width: `${46 - at * 5}%` }} />
          </div>
        ))}
      </div>
    );
  }
  const { tasks, done } = contentsOf(inside, todayKey(nowMs));
  const lines = (all: typeof tasks) => <FirstFew of={all} className={MORE}>{(shown) => <ul>{shown.map((task) => <TaskItem key={task.id} task={task} nowMs={nowMs} />)}</ul>}</FirstFew>;
  return (
    <div data-work-items="ready">
      {tasks.length > 0 ? titled ? <Part title="Tasks" count={tasks.length}>{lines(tasks)}</Part> : lines(tasks)
        : <p className="py-1 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">No task is open.</p>}
      {done.length > 0 && (
        <>
          <Button type="button" variant="ghost" aria-expanded={past} data-work-done={done.length} className="-ml-2 [&_svg]:transition-transform aria-expanded:[&_svg]:rotate-90" leadingIcon={ChevronRight} onClick={() => setPast(!past)}>
            {`${done.length} done`}
          </Button>
          {past && lines(done)}
        </>
      )}
    </div>
  );
}
