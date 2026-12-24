import { useRef, type ReactNode } from 'react';
import { ArrowUpRight, Bot, Check, ChevronRight, CircleDashed, CircleX, MessageSquare, SquareTerminal, type LucideIcon } from 'lucide-react';
import type { RegisterLine } from '@/components/side-panel';
import { useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment, momentWords } from '@/lib/comms-words';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { FoundTask, WorkAgent, WorkBuild, WorkMessage, WorkReview } from '@/lib/types';
import { cn } from '@/lib/utils';
import { agentWords, buildWords, CHECK_WORDS, holdWords, reviewWords, stageWords, turnOf, type ModuleLine } from '@/lib/workstreams-builds';
import { Fold } from './Fold';
import { WorkBar } from './WorkBar';
import { FirstFew } from './WorkItems';
import { BuildMark, TaskMark, WorkFace } from './WorkMarks';
import { WorkMessages } from './WorkMessages';

const tab = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** One thing that is known of a build, and the way to it. */
function Fact({ mark, children, more, at, tone, ...link }: {
  mark: ReactNode; children: ReactNode; more?: ReactNode; at?: string; tone?: 'bad'; href?: string | null; target?: string; rel?: string; title?: string;
}) {
  const body = (
    <>
      <span className="work-fact-mark">{mark}</span>
      <span className="min-w-0 flex-1">
        {at && <span className="work-fact-at">{at}</span>}
        <span data-tone={tone}>{children}</span>
        {more && <span className="work-fact-more">{more}</span>}
      </span>
    </>
  );
  const { href, ...rest } = link;
  return (
    <li>
      {href ? <a className="work-fact" href={href} {...rest}>{body}<ArrowUpRight className="work-fact-out" strokeWidth={1.8} aria-hidden /></a> : <span className="work-fact" title={rest.title}>{body}</span>}
    </li>
  );
}

const small = (Icon: LucideIcon, className = 'text-[var(--ink-tertiary)]') => <Icon className={cn('size-3.5', className)} strokeWidth={1.9} aria-hidden />;

function ReviewFact({ review, nowMs }: { review: WorkReview; nowMs: number }) {
  const mark = review.agent ? small(Bot) : review.said === 'approved' ? small(Check, 'text-[var(--ok)]') : small(MessageSquare);
  return <Fact mark={mark} href={safeHttpUrl(review.url)} {...tab} at={momentWords(review.at, nowMs)} title={fullMoment(review.at)}>{reviewWords(review)}</Fact>;
}

/** The thread that builds it. A press opens it in T3, where this window has a way to it. */
function AgentFact({ agent, first, nowMs }: { agent: WorkAgent; first: boolean; nowMs: number }) {
  const { link } = useOpenInT3()(agent.link);
  return (
    <Fact mark={small(SquareTerminal)} {...link} more={agentWords(agent, nowMs)} title={link ? 'Open it in T3' : undefined}>
      {first ? 'Built by' : 'And by'} <b>{agent.title}</b>
    </Fact>
  );
}

function BuildFacts({ build, task, messages, beside, nowMs }: Pick<BuildLineProps, 'build' | 'task' | 'messages' | 'beside' | 'nowMs'>) {
  const { holds, checks, reviews, agents, task: key } = build;
  return (
    <>
      <ul>
        {holds.slice(1).map((hold) => (
          <Fact key={hold.kind + hold.on} mark={hold.on && hold.on !== 'you' ? <WorkFace name={hold.on} beside={beside} small /> : small(CircleX, 'text-[var(--u-urgent-strong)]')} href={safeHttpUrl(hold.url)} {...tab}>
            {holdWords(hold, nowMs)}
          </Fact>
        ))}
        {checks && (
          <Fact
            mark={checks === 'passing' ? small(Check, 'text-[var(--ok)]') : checks === 'failing' ? small(CircleX, 'text-[var(--u-urgent-strong)]') : small(CircleDashed)}
            tone={checks === 'failing' ? 'bad' : undefined}
          >
            {CHECK_WORDS[checks]}
          </Fact>
        )}
        {reviews.map((review, at) => <ReviewFact key={at} review={review} nowMs={nowMs} />)}
        {agents.map((agent, at) => <AgentFact key={agent.ref} agent={agent} first={at === 0} nowMs={nowMs} />)}
        {task ? (
          <Fact mark={<TaskMark {...task} />} href={safeHttpUrl(task.url)} {...tab} title={task.title}>
            <span className="font-mono text-[11px]">{task.issueKey}</span> {task.title === build.title ? '' : `${task.title}, `}{task.stateName}
          </Fact>
        ) : key && <Fact mark={small(CircleDashed)}><span className="font-mono text-[11px]">{key}</span></Fact>}
      </ul>
      {messages && <WorkMessages messages={messages} nowMs={nowMs} />}
    </>
  );
}

export interface BuildLineProps {
  build: WorkBuild;
  index: number;
  register: RegisterLine;
  open: boolean;
  onToggle: () => void;
  nowMs: number;
  /** Its task, where the tracker gave it. */
  task?: FoundTask;
  messages?: readonly WorkMessage[];
  beside?: readonly string[];
  /** Whether it stands among builds of every kind, as in a module. */
  among?: boolean;
  onOpenCard?: (cardId: string) => void;
}

export interface WorkLineProps {
  mark: ReactNode;
  title: string;
  /** How it stands, in a few words. */
  says?: string;
  saysTitle?: string;
  bad?: boolean;
  /** What its tool calls it, and the way there. */
  out?: { label: string; href: string | null; about?: string } | null;
  /** In place of `out`: something to press. */
  act?: ReactNode;
  index: number;
  register: RegisterLine;
  /** Set where a press unfolds more of it. Without it the whole line leads to its tool. */
  fold?: { open: boolean; onToggle: () => void; inside: ReactNode };
}

/** One line of what goes on in a workstream: its mark, what it is, how it stands, and at the end the way to its tool. */
export function WorkLine({ mark, title, says, saysTitle, bad = false, out, act, index, register, fold, ...data }: WorkLineProps & { [key: `data-${string}`]: string | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  const href = out?.href;
  useRegisterFluidHoverItem(fold || href ? register : NOTHING, index, ref);
  const end = out && <>{out.label}{href && <ArrowUpRight strokeWidth={1.8} aria-hidden />}</>;
  return (
    <div className="work-build" data-work-open={fold?.open ? '' : undefined} {...data}>
      <div ref={ref} className="work-build-line">
        <span className="work-build-mark">{mark}</span>
        {fold ? <button type="button" className="work-build-name" aria-expanded={fold.open} title={title} onClick={fold.onToggle}>{title}</button>
          : href ? <a className="work-build-name" href={href} {...tab} title={title}>{title}</a> : <span className="work-build-name" title={title}>{title}</span>}
        {act ?? (end && (fold && href
          ? <a className="work-build-out" href={href} {...tab} title={out.about} aria-label={`Open ${out.label}`}>{end}</a>
          : <span className="work-build-out">{end}</span>))}
        {says && <span className="work-build-says" data-bad={bad ? '' : undefined} title={saysTitle || undefined}>{says}</span>}
      </div>
      {fold && <Fold open={fold.open}>{fold.inside}</Fold>}
    </div>
  );
}

const NOTHING: RegisterLine = () => {};

/** One build: what it is and how it stands. A press unfolds who built it, what was said about it and what holds it back. */
export function BuildLine({ build, index, register, open, onToggle, nowMs, task, messages, beside, among = false, onOpenCard }: BuildLineProps) {
  const { pull } = build;
  const turn = turnOf(build);
  const card = build.holds.find(({ kind, on }) => kind === 'ask' && on === 'you')?.card;
  return (
    <WorkLine
      data-work-build={build.id}
      data-turn={turn}
      mark={<BuildMark build={build} beside={beside} among={among} />}
      title={build.title}
      says={buildWords(build, nowMs, among)}
      saysTitle={fullMoment(build.holds[0]?.since ?? build.landedAt ?? build.movedAt)}
      bad={turn === 'stuck'}
      out={pull && { label: `#${pull.number}`, href: safeHttpUrl(pull.url) ?? null, about: `${pull.repository}#${pull.number}` }}
      act={card && onOpenCard && <button type="button" className="work-build-out" onClick={() => onOpenCard(card)}>Answer<ChevronRight strokeWidth={1.8} aria-hidden /></button>}
      index={index}
      register={register}
      fold={{ open, onToggle, inside: <BuildFacts build={build} task={task} messages={messages} beside={beside} nowMs={nowMs} /> }}
    />
  );
}

const FEW_MERGED = 5;

/** The merged ones, folded: they are what a person asks for and never what comes first. */
export function MergedLines({ builds, index, register, open, onToggle, words = 'merged', children }: {
  builds: readonly WorkBuild[]; index: number; register: RegisterLine; open: boolean; onToggle: () => void; words?: string; children: (build: WorkBuild) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  if (builds.length === 0) return null;
  return (
    <div className="work-merged" data-work-open={open ? '' : undefined}>
      <div ref={ref} className="work-module-line">
        <ChevronRight className="work-module-chevron" strokeWidth={1.8} aria-hidden />
        <button type="button" className="work-build-name" aria-expanded={open} data-work-merged={builds.length} onClick={onToggle}>{`${builds.length} ${words}`}</button>
      </div>
      <Fold open={open}><FirstFew of={builds} few={FEW_MERGED}>{(shown) => shown.map(children)}</FirstFew></Fold>
    </div>
  );
}

export interface ModuleRowProps {
  line: ModuleLine;
  index: number;
  register: RegisterLine;
  open: boolean;
  onToggle: () => void;
  /** The line that unfolds what was merged in it. */
  merged: { index: number; open: boolean; onToggle: () => void };
  /** Draws one of its builds. */
  children: (build: WorkBuild) => ReactNode;
}

/** A part of the workstream: how far it is, and unfolded everything that is built in it. */
export function ModuleRow({ line: { id, name, progress, stages, builds, tasks }, index, register, open, onToggle, merged, children }: ModuleRowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  const going = builds.filter((build) => build.stage !== 'landed');
  const goes = stageWords(stages);
  return (
    <div className="work-module" data-work-module={id} data-work-open={open ? '' : undefined}>
      <div ref={ref} className="work-module-line">
        <ChevronRight className="work-module-chevron" strokeWidth={1.8} aria-hidden />
        <button type="button" className="work-build-name" aria-expanded={open} title={name} onClick={onToggle}>{name}</button>
        <span className="work-module-far">
          {progress && progress.all > 0
            ? <><WorkBar progress={progress} /><span>{progress.done} of {progress.all}</span></>
            : <span>{going.length > 0 ? `${going.length} open` : `${builds.length} merged`}</span>}
        </span>
        {goes && <span className="work-build-says">{goes}</span>}
      </div>
      <Fold open={open}>
        {going.map(children)}
        {tasks.map((task) => {
          return <WorkLine key={task.id} data-work-begun="no" mark={<TaskMark {...task} />} title={task.title} says={task.stateName} out={{ label: task.issueKey, href: safeHttpUrl(task.url) ?? null }} index={0} register={NOTHING} />;
        })}
        <MergedLines builds={builds.filter((build) => build.stage === 'landed')} register={register} {...merged}>{children}</MergedLines>
      </Fold>
    </div>
  );
}
