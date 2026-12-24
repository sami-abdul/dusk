import { useState, type ReactNode } from 'react';
import { ChevronRight, GitPullRequest, RefreshCw } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import type { FoundTask, FoundWorkstream, TrackerPullRequest } from '@/lib/types';
import { cn } from '@/lib/utils';
import { contentsOf, pillsInOrder, type WorkInside } from '@/lib/workstreams-list';
import { taskState, todayKey } from '@/lib/workstreams-words';
import { OwnFace, PullPill, TaskMark, WorkFace } from './WorkMarks';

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
  const look = cn('work-item-title', struck && 'text-[var(--ink-tertiary)]');
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      className={cn(look, "outline-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--brand)]")}
    >
      {title}
    </a>
  ) : <span title={title} className={look}>{title}</span>;
}

export function TaskItem({ task, nowMs }: { task: FoundTask; nowMs: number }) {
  const state = taskState(task, nowMs);
  return (
    <li className="work-item" data-work-task={task.issueKey}>
      <span className="work-item-mark" title={task.stateName}><TaskMark {...task} /></span>
      <span className="work-item-key">{task.issueKey}</span>
      <ItemLink url={task.url} title={task.title} struck={task.stateGroup === 'completed' || task.stateGroup === 'cancelled'} />
      <span className="work-item-rest">
        {task.pullRequests.length > 0 && (
          <span className="work-item-pills">
            {task.pullRequests.flatMap((pull) => pillsInOrder(pull.pills).map((pill) => <PullPill key={`${pull.url}:${pill.label}`} pull={pull} pill={pill} numbered />))}
          </span>
        )}
        <span data-tone={state.tone} title={fullMoment(task.dueDate) || undefined} className="work-item-state">{state.text}</span>
      </span>
      <span className="work-item-face" title={task.mine ? 'You' : task.assigneeName ?? 'Nobody yet'}>
        {task.mine ? <OwnFace /> : task.assigneeName && <WorkFace name={task.assigneeName} />}
        <span className="sr-only">{task.mine ? 'You' : task.assigneeName ?? 'Nobody yet'}</span>
      </span>
    </li>
  );
}

export function PullItem({ pull }: { pull: TrackerPullRequest }) {
  return (
    <li className="work-item" data-work-pull={pull.number}>
      <span className="work-item-mark" title={pull.repository}><GitPullRequest className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden /></span>
      <span className="work-item-key">#{pull.number}</span>
      <ItemLink url={pull.url} title={pull.title} />
      <span className="work-item-rest">
        <span className="work-item-pills">{pillsInOrder(pull.pills).map((pill) => <PullPill key={pill.label} pull={pull} pill={pill} />)}</span>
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
}

/** The tasks of a workstream with their pull requests, and the pull requests that belong to no task. */
export function WorkItems({ inside, counts, failed, onRetry, nowMs }: WorkItemsProps) {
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
    const lines = Math.min(FIRST_FEW, Math.max(1, counts.tasks || counts.pullRequests));
    return (
      <div data-work-items="reading" role="status" aria-label="Reading the tasks" className="pt-7">
        {Array.from({ length: lines }, (_, at) => (
          <div key={at} className="flex h-[34px] items-center gap-2.5">
            <SkeletonBone className="size-[15px] rounded-full" />
            <SkeletonBone className="h-3 w-12" />
            <SkeletonBone className="h-3" style={{ width: `${46 - at * 5}%` }} />
          </div>
        ))}
      </div>
    );
  }
  const { tasks, done, pullRequests } = contentsOf(inside, todayKey(nowMs));
  return (
    <div data-work-items="ready">
      {tasks.length > 0 && (
        <Part title="Tasks" count={tasks.length}>
          <FirstFew of={tasks} className={MORE}>{(shown) => <ul>{shown.map((task) => <TaskItem key={task.id} task={task} nowMs={nowMs} />)}</ul>}</FirstFew>
        </Part>
      )}
      {pullRequests.length > 0 && (
        <Part title={tasks.length > 0 ? 'Pull requests without a task' : 'Pull requests'} count={pullRequests.length}>
          <FirstFew of={pullRequests} className={MORE}>{(shown) => <ul>{shown.map((pull) => <PullItem key={pull.url} pull={pull} />)}</ul>}</FirstFew>
        </Part>
      )}
      {tasks.length === 0 && pullRequests.length === 0 && (
        <p className="py-1 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">No open task or pull request.</p>
      )}
      {done.length > 0 && (
        <>
          <Button type="button" variant="ghost" aria-expanded={past} data-work-done={done.length} className="-ml-2 [&_svg]:transition-transform aria-expanded:[&_svg]:rotate-90" leadingIcon={ChevronRight} onClick={() => setPast(!past)}>
            {`${done.length} done`}
          </Button>
          {past && <FirstFew of={done} className={MORE}>{(shown) => <ul>{shown.map((task) => <TaskItem key={task.id} task={task} nowMs={nowMs} />)}</ul>}</FirstFew>}
        </>
      )}
    </div>
  );
}
