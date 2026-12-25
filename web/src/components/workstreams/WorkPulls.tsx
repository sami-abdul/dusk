import { plainWords } from '@dusk/shared/markdown';
import { ArrowUpRight } from 'lucide-react';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { InlineMarkdown } from '@/components/MarkdownText';
import { safeHttpUrl } from '@/lib/api';
import { whenCut } from '@/lib/cut-text';
import type { FoundWorkstreamDetail } from '@/lib/types';
import { contentsOf, pullTurn, reviewersOf } from '@/lib/workstreams-list';
import { pullWords, todayKey } from '@/lib/workstreams-words';
import { PanelFailed } from './PanelFailed';
import { RemindButton, type RemindButtonProps } from './RemindButton';
import { PullMark } from './WorkMarks';

const tab = { target: '_blank', rel: 'noopener noreferrer' } as const;
/** While the list is read, no more bones than show at once. */
const MOST_BONES = 8;

export interface WorkPullsProps {
  /** The ID of the workstream. */
  workstream?: string;
  detail: FoundWorkstreamDetail | undefined;
  /** How many there will be. */
  count: number;
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  beside?: readonly string[];
  /** Opens a conversation in Comms, with the draft of a reminder. */
  onOpenConversation?: RemindButtonProps['onOpen'];
}

/** Every open pull request of a workstream, what needs something first. The whole of a line leads to its page. */
export function WorkPulls({ workstream, detail, count, failed, onRetry, nowMs, beside, onOpenConversation }: WorkPullsProps) {
  if (!detail) {
    return failed ? <PanelFailed onRetry={onRetry}>The pull requests could not be read.</PanelFailed> : (
      <div role="status" aria-label="Reading the pull requests" className="space-y-5 px-2 pt-4">
        {Array.from({ length: Math.min(MOST_BONES, count) }, (_, at) => (
          <div key={at} className="space-y-2">
            <SkeletonBone className="h-3" style={{ width: `${82 - (at % 3) * 11}%` }} />
            <SkeletonBone className="h-2.5 w-1/2" />
          </div>
        ))}
      </div>
    );
  }
  const { pullRequests } = contentsOf(detail, todayKey(nowMs));
  const taskOf = (url: string) => detail.tasks.find(({ pullRequests }) => pullRequests.some((pull) => pull.url === url));
  /** Two repositories can both have a #12, and two owners can each have a repository of that name. */
  const repositories = [...new Set(pullRequests.map(({ repository }) => repository))];
  const short = (repository: string) => repository.split('/').at(-1)!;
  const called = (repository: string) => (repositories.some((one) => one !== repository && short(one) === short(repository)) ? repository : short(repository));
  return (
    <>
      {pullRequests.length === 0 && <p className="px-2 pt-3 text-[13px] leading-[19px] text-[var(--ink-tertiary)]">No pull request is open any more.</p>}
      <ul className="pt-1.5">
        {pullRequests.map((pull) => {
          const href = safeHttpUrl(pull.url);
          const turn = pullTurn(pull);
          const people = reviewersOf(pull, detail.waits);
          const task = taskOf(pull.url);
          const wait = turn === 'others' ? detail.waits.find(({ kind, on, url }) => kind === 'review' && on !== 'you' && url === pull.url) : undefined;
          const title = plainWords(pull.title);
          return (
            <li key={pull.url} className="work-pull" data-work-pull={pull.number} data-turn={turn}>
              <span className="work-line-mark"><PullMark turn={turn} name={people[0]} beside={beside} /></span>
              <div>
                <div className="work-pull-top">
                  {href ? <a className="work-line-name" href={href} {...tab} {...whenCut(title)}><InlineMarkdown plainLinks text={pull.title} /></a> : <span className="work-line-name" {...whenCut(title)}><InlineMarkdown plainLinks text={pull.title} /></span>}
                  <span className="work-line-out">
                    {repositories.length > 1 && <span className="work-pull-of">{called(pull.repository)}</span>}
                    #{pull.number}
                    {href && <ArrowUpRight strokeWidth={1.8} aria-hidden />}
                  </span>
                </div>
                <p className="work-line-says">
                  <b data-bad={turn === 'stuck' ? '' : undefined}>{`${pullWords(pull, detail.waits, nowMs)}${task ? '.' : ''}`}</b>
                  {task && <> <span>For {task.issueKey}</span></>}
                </p>
                {workstream && wait && onOpenConversation && <RemindButton workstream={workstream} wait={wait} onOpen={onOpenConversation} small className="work-line-act" />}
              </div>
            </li>
          );
        })}
      </ul>
      {failed && <PanelFailed onRetry={onRetry}>This is from before. It could not be read again.</PanelFailed>}
    </>
  );
}
