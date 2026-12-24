import { useId, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ArrowUpRight, ChevronRight, GitPullRequest, UserRound } from 'lucide-react';
import { ToneBadge, TONE_STYLES, type Tone } from '@/components/ToneBadge';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { ToolLogo } from '@/components/logos/Logo';
import { useFluidHover, useRegisterFluidHoverItem, type UseFluidHoverReturn } from '@/hooks/use-fluid-hover';
import { formatRelativeTime, safeHttpUrl } from '@/lib/api';
import { spring } from '@/lib/springs';
import type { ContextVisibilityEntry } from '@/lib/types';
import type { ReviewPill, TrackerIssue, TrackerPullRequest, TrackerWorkstream } from '@/lib/workstreams-api';
import { ContextPicker, type AssignContext } from './ContextPicker';
import { summarize } from './filters';

const tones: Record<ReviewPill['kind'], Tone> = {
  review_by_you: 'brand', blocked_on_reviewer: 'high', review_required: 'high', checks_failing: 'urgent',
  conflicts: 'urgent', changes_requested: 'urgent', ready_to_merge: 'ok', approved: 'ok', draft: 'low', open: 'neutral',
};

function External({ url, title, children, className }: {
  url: string; title?: string; children: ReactNode; className: string;
}) {
  const href = safeHttpUrl(url);
  return href
    ? <a href={href} target="_blank" rel="noopener noreferrer" title={title} className={className}>{children}</a>
    : <span className={className}>{children}</span>;
}

/** What a finger may press around a title: the padding above it, and the 10px between it and a review below. */
const TITLE_REACH = 'relative pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-top-3.5 pointer-coarse:after:-bottom-2.5';
/** A review takes the press on the 18px below it, and leaves the gap above to the title. Rows of links keep that much apart. */
const PILL_REACH = 'relative pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-0 pointer-coarse:after:-bottom-[18px]';

function StatusDot({ color }: { color: string | null }) {
  return <span aria-hidden className="inline-block size-2 shrink-0 rounded-full ring-1 ring-hairline"
    style={{ backgroundColor: color || 'var(--ink-muted)' }} />;
}

function Reviews({ pull }: { pull: TrackerPullRequest }) {
  const ref = pull.repository + '#' + pull.number;
  return pull.pills.map(pill => (
    <External key={pill.kind} url={pull.url} title={ref + ' · ' + pull.title}
      className={`max-w-full rounded-lg hover:underline underline-offset-2 ${PILL_REACH}`}>
      <span style={TONE_STYLES[tones[pill.kind]]}
        className="inline-flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-caption font-medium">
        <GitPullRequest className="size-3.5 shrink-0" aria-hidden />
        <span className="[overflow-wrap:anywhere]">{pill.label}</span>
        <span className="font-mono text-micro">#{pull.number}</span>
      </span>
    </External>
  ));
}

const priorityColor: Record<string, string> = {
  urgent: 'var(--u-urgent)', high: 'var(--u-high)', medium: 'var(--u-normal)',
  normal: 'var(--u-normal)', low: 'var(--u-low)',
};

export function IssueRow({ issue }: { issue: TrackerIssue }) {
  const level = issue.priority.toLowerCase();
  return (
    <li className="grid min-w-0 items-start gap-x-4 gap-y-2 py-3.5 @2xl:grid-cols-[minmax(0,1fr)_9rem_8rem_4.5rem]">
      <div className="min-w-0">
        <External url={issue.url} className={`group inline-flex max-w-full flex-wrap items-baseline gap-x-2 gap-y-1 rounded-md hover:text-brand-ink ${TITLE_REACH}`}>
          <span className="inline-flex items-center gap-2 font-mono text-caption font-medium text-ink-secondary">
            <span role="img" aria-label={issue.priority + ' priority'} title={issue.priority + ' priority'}
              className="size-2 rounded-full ring-1 ring-hairline-strong"
              style={{ backgroundColor: priorityColor[level] || 'transparent' }} />
            {issue.issueKey}
          </span>
          <span className="font-medium underline-offset-2 group-hover:underline [overflow-wrap:anywhere]">
            {issue.title} <ArrowUpRight aria-hidden className="inline size-3.5 text-ink-secondary" />
          </span>
        </External>
        {issue.pullRequests.length > 0 && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pointer-coarse:mt-2.5 pointer-coarse:gap-x-2.5 pointer-coarse:gap-y-[18px]">
            {issue.pullRequests.map(pr => <Reviews key={pr.url} pull={pr} />)}
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-caption text-ink-secondary @2xl:contents">
        <span className="inline-flex max-w-full items-center gap-1.5 justify-self-start rounded-lg border border-hairline-strong bg-surface px-2 py-0.5 font-medium text-ink [overflow-wrap:anywhere]">
          <StatusDot color={issue.stateColor} />{issue.stateName}
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5 pt-0.5 [overflow-wrap:anywhere]">
          <UserRound aria-hidden className="size-3.5 shrink-0" />
          {issue.assigneeName || 'Unassigned'}
        </span>
        {issue.updatedAt && <time dateTime={issue.updatedAt} title={new Date(issue.updatedAt).toLocaleString()}
          className="ml-auto pt-0.5 font-mono text-micro whitespace-nowrap tabular-nums">
          {formatRelativeTime(issue.updatedAt)}
        </time>}
      </div>
    </li>
  );
}

function Issues({ row }: { row: TrackerWorkstream }) {
  return (
    <div className="border-t border-hairline px-3 sm:pr-5 sm:pl-11">
      {row.issues.length > 0 && (
        <ul className="divide-y divide-hairline">
          {row.issues.map(issue => <IssueRow key={issue.id} issue={issue} />)}
        </ul>
      )}
      {row.unmatchedPrs.length > 0 && (
        <section className="border-hairline py-3.5 not-first:border-t">
          {row.issues.length > 0 && <h3 className="mb-2 text-caption font-semibold text-ink-secondary">Open PRs</h3>}
          <ul className="space-y-2 pointer-coarse:space-y-8">
            {row.unmatchedPrs.map(pr => (
              <li key={pr.url} className="flex flex-wrap items-center gap-x-3 gap-y-1 pointer-coarse:gap-y-2.5">
                <External url={pr.url} className={`min-w-0 underline-offset-2 hover:text-brand-ink hover:underline [overflow-wrap:anywhere] ${TITLE_REACH}`}>
                  <span className="mr-2 font-mono text-caption text-ink-secondary">{pr.repository !== row.title && pr.repository}#{pr.number}</span>
                  {pr.title}
                </External>
                <Reviews pull={pr} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

interface RowProps {
  row: TrackerWorkstream;
  index: number;
  registerItem: UseFluidHoverReturn['registerItem'];
  expanded: boolean;
  onToggle: () => void;
  contexts: readonly ContextVisibilityEntry[];
  onAssign: AssignContext;
}

export function WorkstreamRow({ row, index, registerItem, expanded, onToggle, contexts, onAssign }: RowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const reduced = useReducedMotion();
  const id = useId();
  const tracker = { plane: 'Plane', linear: 'Linear', github: 'GitHub' }[row.tracker];
  const { reviews, states } = summarize(row);
  const origin = [row.workspaceLabel !== row.contextLabel && row.workspaceLabel, row.parent].filter(Boolean).join(' · ');
  return (
    <section data-workstream-id={row.id} className="relative min-w-0">
      <div ref={ref} className="relative flex items-start gap-2.5 px-3 py-5 sm:gap-3 sm:px-4">
        <motion.span initial={false} animate={{ rotate: expanded ? 90 : 0 }} transition={spring.fast}
          className="mt-0.5 shrink-0 text-ink-secondary">
          <ChevronRight className="size-4" aria-hidden />
        </motion.span>
        <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-[1_1_20rem] flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <h2 className="min-w-0 text-title font-semibold tracking-tight">
                {/* Its overlay covers the header, so a press anywhere but the context picker opens the row. */}
                <button type="button" aria-expanded={expanded} aria-controls={id} onClick={onToggle}
                  className="cursor-pointer text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand">
                  <span data-workstream-title className="[overflow-wrap:anywhere]">{row.title}</span>
                </button>
              </h2>
              <ToneBadge tone="neutral" icon={<ToolLogo id={row.tracker} name={tracker} size={14} />}>{tracker}</ToneBadge>
              <ContextPicker row={row} contexts={contexts} onAssign={onAssign} />
            </div>
            {origin && <p className="text-caption text-ink-secondary [overflow-wrap:anywhere]">{origin}</p>}
            {row.issues.length > 0 && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-caption text-ink-secondary tabular-nums">
                <span className="font-medium">{row.issues.length} {row.issues.length === 1 ? 'issue' : 'issues'}</span>
                {states.map(([name, { count, color }]) => (
                  <span key={name} className="inline-flex items-center gap-1.5 [overflow-wrap:anywhere]">
                    <StatusDot color={color} />{count} {name}
                  </span>
                ))}
              </p>
            )}
          </div>
          {reviews.length > 0 && (
            <div className="flex min-w-0 max-w-full flex-wrap gap-1.5 @2xl:max-w-[45%] @2xl:justify-end">
              {reviews.map(pill => (
                <span key={pill.label} className="inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-caption font-medium"
                  style={TONE_STYLES[tones[pill.kind]]}>
                  <GitPullRequest aria-hidden className="size-3.5 shrink-0" />
                  <span className="[overflow-wrap:anywhere]">
                    {pill.count > 1 && pill.count + ' · '}
                    {pill.label.replace(/^PR open · /, '').replace(/^Code review blocked on /, 'Blocked on ')}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
      <div id={id} inert={!expanded}>
        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div initial={{ height: reduced ? 'auto' : 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: reduced ? 'auto' : 0, opacity: 0, transition: spring.fast.exit }}
              transition={spring.moderate} className="overflow-hidden">
              <Issues row={row} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}

export function WorkstreamList({ rows, expanded, onToggle, contexts, onAssign }: {
  rows: TrackerWorkstream[]; expanded: ReadonlySet<string>; onToggle: (id: string) => void;
} & Pick<RowProps, 'contexts' | 'onAssign'>) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: 'y', gapClick: false });
  return (
    <div ref={ref} {...hover.handlers} className="relative divide-y divide-hairline border-y border-hairline">
      <FluidHoverHighlight hover={hover} className="rounded-lg" />
      {rows.map((row, index) => (
        <WorkstreamRow key={row.id} row={row} index={index} registerItem={hover.registerItem}
          expanded={expanded.has(row.id)} onToggle={() => onToggle(row.id)} contexts={contexts} onAssign={onAssign} />
      ))}
    </div>
  );
}
