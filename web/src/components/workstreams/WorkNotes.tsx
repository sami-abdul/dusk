import { BRAND } from '@dusk/shared';
import type { ReactNode } from 'react';
import { Info, LoaderCircle, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { listWords } from '@/components/connectors/tool-words';
import type { WorkstreamsAnswer, WorkstreamSource } from '@/lib/types';
import { cn } from '@/lib/utils';
import { TOOL_NAMES, counted, lookingWords } from '@/lib/workstreams-words';

function Note({ kind, children, action, onAction, name }: {
  kind: 'busy' | 'plain' | 'warn'; children: ReactNode; action?: string | false; onAction?: () => void; name: string;
}) {
  const Icon = kind === 'busy' ? LoaderCircle : kind === 'warn' ? TriangleAlert : Info;
  return (
    <div
      role="status"
      data-work-note={name}
      className={cn(
        'mx-0.5 mt-1.5 flex min-h-10 items-center gap-2.5 rounded-[11px] py-1.5 pr-1.5 pl-3 text-[13px] leading-[19px]',
        kind === 'warn' ? 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]' : 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
      )}
    >
      <Icon className={cn('size-[15px] shrink-0', kind === 'busy' && 'animate-spin motion-reduce:animate-none')} strokeWidth={1.8} aria-hidden />
      <p className="min-w-0 flex-1 text-pretty">{children}</p>
      {action && onAction && <Button type="button" variant="ghost" className="shrink-0 text-inherit hover:text-inherit" onClick={onAction}>{action}</Button>}
    </div>
  );
}

export interface WorkNotesProps {
  answer: Pick<WorkstreamsAnswer, 'finding' | 'tools'>;
  /** The list on the page is from before, because the last read of it did not work. */
  failed: boolean;
  /** Work stands on the page already. A look that runs meanwhile is said in the title bar, where it moves nothing. */
  listed: boolean;
  onReadAgain: () => void;
  onSort: () => void;
  onOpenPlan?: () => void;
  onOpenConnectors?: (toolId: string | null) => void;
}

/** Above the list, and only what somebody has to know to read it right. */
export function WorkNotes({ answer: { finding, tools }, failed, listed, onReadAgain, onSort, onOpenPlan, onOpenConnectors }: WorkNotesProps) {
  const { state, by, reason, note, missing } = finding;
  const plan = finding.plan ?? 'Your plan';
  const signedOut = tools.signedOut ?? [];
  const reading = tools.reading ?? [];
  const unread = tools.unavailable.filter((tool) => !signedOut.includes(tool) && !reading.includes(tool));
  const names = (list: readonly WorkstreamSource[]) => listWords(list.map((tool) => TOOL_NAMES[tool]));
  const looking = lookingWords(finding);
  // A plan that is full or silent may answer the next time. The others need a choice of the person first.
  const settle = reason === 'no_plan' || reason === 'not_agreed' || reason === 'off' ? onOpenPlan : onSort;
  const press = reason === 'no_plan' ? 'Choose a plan' : reason === 'not_agreed' || reason === 'off' ? 'Open Settings' : 'Try again';
  return (
    <>
      {failed && <Note name="unread" kind="warn" action="Try again" onAction={onReadAgain}>{`${BRAND.name} did not answer. This is the list from before.`}</Note>}
      {looking && !listed && <Note name={state} kind="busy">{looking.long}</Note>}
      {state === 'failed' && (
        <Note name="failed" kind="warn" action={press} onAction={settle}>
          {`${note ?? `${plan} could not sort the list.`}${by ? ' This is the list from before.' : ''}`}
        </Note>
      )}
      {/* Nobody misses a plan who has no T3 */}
      {!looking && state !== 'failed' && by === 'rules' && reason !== 'no_t3' && (
        <Note name="rules" kind="plain" action={reason !== null && press} onAction={settle}>
          {note ?? `Without a plan, ${BRAND.name} can only sort by repository and project.`}
        </Note>
      )}
      {!looking && reading.length > 0 && (
        <Note name="still-reading" kind="busy">{`${names(reading)} ${reading.length > 1 ? 'are' : 'is'} still being read. ${reading.length > 1 ? 'Their' : 'Its'} work here may be old or missing.`}</Note>
      )}
      {missing.length > 0 && (
        <Note name="missing" kind="plain">{`The threads of ${listWords(missing)} have not arrived yet. ${missing.length > 1 ? 'Their' : 'Its'} work here may be old or missing.`}</Note>
      )}
      {signedOut.map((tool) => (
        <Note key={tool} name={`signed-out-${tool}`} kind="warn" action="Sign in" onAction={onOpenConnectors && (() => onOpenConnectors(tool))}>
          {`${TOOL_NAMES[tool]} waits for a new sign-in. What it shows here may be old.`}
        </Note>
      ))}
      {unread.length > 0 && <Note name="unavailable" kind="warn">{`${names(unread)} could not be read just now. What ${unread.length > 1 ? 'they show' : 'it shows'} here may be old.`}</Note>}
      {(['linear', 'plane'] as const).map((tool) => {
        const count = tools.unreadable?.[tool] ?? 0;
        return count > 0 && (
          <Note key={tool} name={`unreadable-${tool}`} kind="plain">
            {`${counted(count, 'open task')} from ${TOOL_NAMES[tool]} could not be read. Open ${TOOL_NAMES[tool]} to see ${count === 1 ? 'it' : 'them'}.`}
          </Note>
        );
      })}
    </>
  );
}
