import type { ReactNode } from 'react';
import { Folder, GitMerge, GitPullRequest, Inbox, UserRound } from 'lucide-react';
import { PersonAvatar } from '@/components/comms/PersonAvatar';
import { Logo } from '@/components/logos/Logo';
import { safeHttpUrl } from '@/lib/api';
import type { IconComponent, IconComponentProps } from '@/lib/icon-context';
import type { FoundTask, ReviewPill, TrackerPullRequest, WorkBuild, WorkPlace, WorkstreamStanding } from '@/lib/types';
import { cn } from '@/lib/utils';
import { turnOf } from '@/lib/workstreams-builds';
import { faceLetters, pillWords } from '@/lib/workstreams-words';

/** The small signs of the page. Each stands beside the words for it, so none of them is read out. */

const HALF = 'M8 4.2a3.8 3.8 0 0 1 0 7.6z';
const CHECK = 'm5.4 8.2 1.8 1.8 3.4-3.8';

function Ring({ color, dashed = false, children }: { color: string; dashed?: boolean; children?: ReactNode }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth="1.6" aria-hidden="true" className="shrink-0">
      <circle cx="8" cy="8" r="6.4" strokeDasharray={dashed ? '2.2 2.2' : undefined} />
      {children}
    </svg>
  );
}

/** How a workstream stands. The shape differs too, not the colour alone. */
export function StandingMark({ standing }: { standing: WorkstreamStanding }) {
  if (standing === 'needs_you') return <Ring color="var(--brand)"><circle cx="8" cy="8" r="3.1" fill="var(--brand)" stroke="none" /></Ring>;
  if (standing === 'moving') return <Ring color="var(--ok)"><path d={HALF} fill="var(--ok)" stroke="none" /></Ring>;
  if (standing === 'waiting') return <Ring color="var(--ink-muted)"><path d="M8 4.8V8l2.1 1.4" strokeLinecap="round" strokeLinejoin="round" /></Ring>;
  return <Ring color="var(--hairline-strong)" />;
}

const STATE_COLOR: Record<FoundTask['stateGroup'], string> = {
  backlog: 'var(--ink-muted)', unstarted: 'var(--ink-muted)', started: 'var(--u-high)', completed: 'var(--ok)', cancelled: 'var(--ink-muted)',
};

export function TaskMark({ stateGroup, stateColor }: Pick<FoundTask, 'stateGroup' | 'stateColor'>) {
  const color = stateColor || STATE_COLOR[stateGroup];
  return (
    <Ring color={color} dashed={stateGroup === 'backlog'}>
      {stateGroup === 'started' && <path d={HALF} fill={color} stroke="none" />}
      {stateGroup === 'completed' && <path d={CHECK} strokeLinecap="round" strokeLinejoin="round" />}
      {stateGroup === 'cancelled' && <path d="m5.9 5.9 4.2 4.2m0-4.2-4.2 4.2" strokeLinecap="round" />}
    </Ring>
  );
}

/** Where a workstream lives, by the logo of its tool. */
export const PlaceMark = ({ kind }: Pick<WorkPlace, 'kind'>) => (
  <span className="mt-px inline-flex size-4 shrink-0 items-center justify-center">
    {kind === 't3_project'
      ? <Folder className="size-[15px] text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden />
      : <Logo id={kind === 'repository' ? 'github' : kind} size={15} />}
  </span>
);

const logoIcon = (id: 'github' | 'linear' | 'plane') => ({ size = 16, className }: IconComponentProps) => <Logo id={id} size={size} className={cn('flex', className)} />;
/** The same signs for the lines of a menu. A block like the other icons there, or a line of text around it moves it up. */
export const PLACE_ICONS: Record<WorkPlace['kind'], IconComponent> = {
  repository: logoIcon('github'), linear: logoIcon('linear'), plane: logoIcon('plane'), t3_project: Folder,
};

const firstOf = (name: string) => name.trim().split(/\s+/)[0] ?? '';

/** Somebody the work waits on or belongs to. One person keeps one colour, also where only the first name is known. */
export function WorkFace({ name, beside, small = false, className }: { name: string; beside?: readonly string[]; small?: boolean; className?: string }) {
  return (
    <PersonAvatar name={firstOf(name)} letters={faceLetters(name, beside)} className={cn(small ? 'size-[18px] text-[8px]' : 'size-5 text-[8.5px]', className)} />
  );
}

/** The person themselves. */
export const OwnFace = ({ className }: { className?: string }) => (
  <span aria-hidden className={cn('inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--brand-soft)] text-[var(--brand-ink)]', className)}>
    <UserRound className="size-3" strokeWidth={2.2} />
  </span>
);

/**
 * Where a build stands: the face of whoever has to do something, or else a shape of its own. `among` is set where builds
 * of every kind stand under one heading, and the person's own needs a face too.
 */
export function BuildMark({ build, beside, among = false }: { build: WorkBuild; beside?: readonly string[]; among?: boolean }) {
  const turn = turnOf(build);
  const [hold] = build.holds;
  if (turn === 'you') {
    if (among) return <OwnFace className="size-[18px]" />;
    const Icon = hold?.kind === 'ask' ? Inbox : GitPullRequest;
    return <Icon className="size-3.5 text-[var(--ink-tertiary)]" strokeWidth={1.8} aria-hidden />;
  }
  if (turn === 'others') return <WorkFace name={hold.on!} beside={beside} small />;
  if (turn === 'running') return <Ring color="var(--ok)"><circle className="work-live" cx="8" cy="8" r="3.1" fill="var(--ok)" stroke="none" /></Ring>;
  if (turn === 'stuck') return <Ring color="var(--u-urgent-strong)"><path d="M5.2 8h5.6" strokeLinecap="round" /></Ring>;
  if (turn === 'ready') return <GitMerge className="size-[15px] text-[var(--ok)]" strokeWidth={2} aria-hidden />;
  if (turn === 'landed') return <Ring color="var(--ok)"><path d={CHECK} strokeLinecap="round" strokeLinejoin="round" /></Ring>;
  return <Ring color="var(--ink-muted)" dashed />;
}

const PILL_TONE: Record<ReviewPill['kind'], string> = {
  review_by_you: 'bg-[var(--brand-soft)] text-[var(--brand-ink)]',
  blocked_on_reviewer: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]',
  review_required: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]',
  changes_requested: 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]',
  checks_failing: 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]',
  conflicts: 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]',
  ready_to_merge: 'bg-[var(--ok-soft)] text-[var(--ok-ink)]',
  approved: 'bg-[var(--ok-soft)] text-[var(--ok-ink)]',
  draft: 'bg-[var(--u-low-soft)] text-[var(--u-low-ink)]',
  open: 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
};

/** How a pull request stands, and the way to it. */
export function PullPill({ pull, pill, numbered = false }: { pull: TrackerPullRequest; pill: ReviewPill; numbered?: boolean }) {
  const href = safeHttpUrl(pull.url);
  const look = cn(
    'relative z-10 inline-flex h-[22px] items-center gap-[5px] rounded-[7px] px-[7px] text-[11.5px] leading-none whitespace-nowrap outline-none',
    PILL_TONE[pill.kind],
    href && "underline-offset-2 after:absolute after:inset-x-0 after:-inset-y-[11px] after:content-[''] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-fine:after:hidden"
  );
  const body = (
    <>
      <GitPullRequest className="size-3 shrink-0" strokeWidth={2} aria-hidden />
      <span style={{ fontVariationSettings: '"wght" 500' }}>{pillWords(pill)}</span>
      {numbered && <span className="font-mono text-[10.5px]">#{pull.number}</span>}
    </>
  );
  const title = `${pull.repository}#${pull.number} · ${pull.title}`;
  return href
    ? <a href={href} target="_blank" rel="noopener noreferrer" title={title} data-pill={pill.kind} className={look}>{body}</a>
    : <span title={title} data-pill={pill.kind} className={look}>{body}</span>;
}
