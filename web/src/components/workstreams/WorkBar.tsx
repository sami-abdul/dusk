import type { FoundWorkstream, WorkProgress } from '@/lib/types';
import { cn } from '@/lib/utils';
import { noBarWords, progressParts, progressWords } from '@/lib/workstreams-builds';

/**
 * How far something is. What is done is solid, what waits for a review is striped and what is in progress is pale, so it
 * reads without its colour too. The words for it stand beside it, so it is not read out.
 */
export function WorkBar({ progress: { all, done, review, moving }, className }: { progress: WorkProgress; className?: string }) {
  const parts = { done, review, moving };
  return (
    <span aria-hidden data-work-bar={`${done}/${all}`} className={cn('work-bar', className)}>
      {(['done', 'review', 'moving'] as const).map((part) => parts[part] > 0 && <span key={part} data-part={part} style={{ width: `${(parts[part] / all) * 100}%` }} />)}
    </span>
  );
}

/** How far a workstream is, in its row. Where nobody can say, the row says what is known in the place of the bar. */
export function RowProgress({ row }: { row: FoundWorkstream }) {
  if (row.progress && row.progress.all > 0) {
    const [, ...more] = progressParts(row.progress);
    return (
      <div className="work-far" title={more.length > 0 ? progressWords(row.progress) : undefined}>
        <WorkBar progress={row.progress} />
        <span className="work-far-words">
          <span>{row.progress.done} of {row.progress.all}<span className="work-far-done"> done</span></span>
          {more.map((part) => <span key={part} className="work-far-more">, {part}</span>)}
        </span>
      </div>
    );
  }
  const known = noBarWords(row);
  return <div className="work-far" title={known?.long}>{known && <span className="work-far-words" data-work-no-bar>{known.short}</span>}</div>;
}
