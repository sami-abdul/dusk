import type { ReactNode } from 'react';
import { Folder, GitMerge, UserRound } from 'lucide-react';
import { PersonAvatar } from '@/components/comms/PersonAvatar';
import { Logo } from '@/components/logos/Logo';
import type { IconComponent, IconComponentProps } from '@/lib/icon-context';
import type { FoundTask, WorkBuild, WorkPlace, WorkstreamStanding } from '@/lib/types';
import { cn } from '@/lib/utils';
import { turnOf } from '@/lib/workstreams-builds';
import { faceLetters } from '@/lib/workstreams-words';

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

/** Something is finished and waits to be looked at. The one sign that is filled, and the one that is green, so that it is seen in a long list. */
export const DoneMark = ({ size = 17 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className="block shrink-0">
    <circle cx="8" cy="8" r="7.6" fill="var(--done)" />
    <path d="m4.8 8.3 2.2 2.2 4.3-4.8" stroke="var(--on-done)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** How a workstream stands. The shape differs too, not the colour alone. */
export function StandingMark({ standing }: { standing: WorkstreamStanding }) {
  if (standing === 'done') return <DoneMark />;
  if (standing === 'needs_you') return <Ring color="var(--brand)"><circle cx="8" cy="8" r="3.1" fill="var(--brand)" stroke="none" /></Ring>;
  if (standing === 'moving') return <Ring color="var(--ink-muted)"><path d={HALF} fill="var(--ink-muted)" stroke="none" /></Ring>;
  if (standing === 'waiting') return <Ring color="var(--ink-muted)"><path d="M8 4.8V8l2.1 1.4" strokeLinecap="round" strokeLinejoin="round" /></Ring>;
  return <Ring color="var(--hairline-strong)" />;
}

const STATE_COLOR: Record<FoundTask['stateGroup'], string> = {
  backlog: 'var(--ink-muted)', unstarted: 'var(--ink-muted)', started: 'var(--u-high)', completed: 'var(--ink-muted)', cancelled: 'var(--ink-muted)',
};

/** Green says only "Done" here. A tracker gives it to states of its own, such as one in review. */
export function isGreen(color: string): boolean {
  const [r, g, b] = (/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color.trim()) ?? []).slice(1).map((part) => parseInt(part, 16));
  const spread = g - Math.min(r, b);
  // From the yellow side of green to the blue one, unless it is all but grey
  return g > Math.max(r, b) && spread > g / 4 && Math.abs(b - r) < spread * (b > r ? 0.92 : 0.67);
}

export function TaskMark({ stateGroup, stateColor }: Pick<FoundTask, 'stateGroup' | 'stateColor'>) {
  const color = stateColor && !isGreen(stateColor) ? stateColor : STATE_COLOR[stateGroup];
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

/** Somebody the work waits on or belongs to. One person keeps one colour, also where only the first name is known. For a finger no letters are under 12px, and the circle has room for two of them. */
export function WorkFace({ name, beside, small = false, className }: { name: string; beside?: readonly string[]; small?: boolean; className?: string }) {
  return (
    <PersonAvatar name={firstOf(name)} letters={faceLetters(name, beside)} className={cn(small ? 'size-[18px] text-[8px]' : 'size-5 text-[8.5px]', 'pointer-coarse:size-[23px]', className)} />
  );
}

/** The person themselves. */
export const OwnFace = ({ className }: { className?: string }) => (
  <span aria-hidden className={cn('inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[var(--brand-soft)] text-[var(--brand-ink)]', className)}>
    <UserRound className="size-3" strokeWidth={2.2} />
  </span>
);

/** Where a pull request or a thread at work stands: the face of whoever has to do something, or else a shape of its own. */
export function BuildMark({ build, beside }: { build: Pick<WorkBuild, 'stage' | 'holds'>; beside?: readonly string[] }) {
  const turn = turnOf(build);
  if (turn === 'you') return <OwnFace className="size-[18px]" />;
  if (turn === 'others') return <WorkFace name={build.holds[0].on!} beside={beside} small />;
  if (turn === 'running') return <Ring color="var(--ink-tertiary)"><circle className="work-live" cx="8" cy="8" r="3.1" fill="var(--ink-tertiary)" stroke="none" /></Ring>;
  if (turn === 'stuck') return <Ring color="var(--u-urgent-strong)"><path d="M5.2 8h5.6" strokeLinecap="round" /></Ring>;
  if (turn === 'ready') return <GitMerge className="size-[15px] text-[var(--ink-secondary)]" strokeWidth={2} aria-hidden />;
  if (turn === 'landed') return <Ring color="var(--ink-tertiary)"><path d={CHECK} strokeLinecap="round" strokeLinejoin="round" /></Ring>;
  return <Ring color="var(--ink-muted)" dashed />;
}
