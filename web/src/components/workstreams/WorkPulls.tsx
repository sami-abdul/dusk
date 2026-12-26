import { BRAND } from '@dusk/shared';
import { plainWords } from '@dusk/shared/markdown';
import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, Ellipsis, SquareTerminal } from 'lucide-react';
import { MenuContent } from '@/components/Menu';
import { DropdownLabel, DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { Button, Menu, MenuItem } from '@/components/comms/controls';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { InlineMarkdown } from '@/components/MarkdownText';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment, whenWords } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { FoundWorkstreamDetail, WorkAgent, WorkBuild, WorkBuildChange } from '@/lib/types';
import { agentWords, buildsInOrder, buildWords, finishedModule, modelWords, modulesOf, type ModuleLine, repositoryNames, seenWords, turnOf } from '@/lib/workstreams-builds';
import { TaskItem } from './WorkItems';
import { Fold } from './Fold';
import { WorkBar } from './WorkBar';
import { MORE_IN_PANEL, PanelFailed } from './PanelFailed';
import { useOlderBuilds } from './useOlderBuilds';
import { MessagesFor } from './WorkMessages';
import { BuildMark } from './WorkMarks';

const tab = { target: '_blank', rel: 'noopener noreferrer' } as const;
/** While the list is read, no more bones than show at once. */
const MOST_BONES = 8;
/** Several threads can work on one. More than these say nothing new. */
const FEW_AGENTS = 2;

/** The thread that builds it. A press opens it in T3, where this window has a way to it. */
function AgentLine({ agent, nowMs }: { agent: WorkAgent; nowMs: number }) {
  const { link } = useOpenInT3()(agent.link);
  const body = (
    <>
      <SquareTerminal className="size-3.5" strokeWidth={1.8} aria-hidden />
      <span className="truncate"><b>{agent.title}</b>{agent.model && `, ${agent.model}`}</span>
    </>
  );
  const about = agentWords(agent, nowMs);
  return link
    ? <a className="work-agent" title={`Open it in T3. ${about}`} {...link}>{body}<ArrowUpRight className="work-agent-out size-[13px]" strokeWidth={1.8} aria-hidden /></a>
    : <span className="work-agent" title={about}>{body}</span>;
}

/** One pull request, or a thread at work that has none yet: how it stands, who looked at it and who builds it. */
function PullLine({ build, of, nowMs, beside, detailTitle, moduleName, menu }: { moduleName?: string; menu?: ReactNode; build: WorkBuild; detailTitle?: string; of?: string; nowMs: number; beside?: readonly string[] }) {
  const openInT3 = useOpenInT3();
  const { pull, title, task, holds, landedAt, movedAt } = build;
  // A thread without a pull request goes by its own name, and the line leads to it
  const [own, others] = pull ? [null, build.agents] : [build.agents[0] ?? null, build.agents.slice(1)];
  const href = safeHttpUrl(pull?.url);
  const link = href ? { href, ...tab } : own && openInT3(own.link).link;
  const turn = turnOf(build);
  const seen = seenWords(build, nowMs);
  const target = task ?? (build.taskBy === 'plan' ? moduleName : null);
  const label = detailTitle && plainWords(detailTitle) === title ? <InlineMarkdown plainLinks text={detailTitle} /> : title;
  return (
    <li className="work-pull" data-work-build={build.id} data-work-pull={pull?.number} data-turn={turn}>
      <span className="work-line-mark"><BuildMark build={build} beside={beside} /></span>
      <div>
        <div className="work-pull-top">
          {link ? <a className="work-line-name" {...link} {...whenCut(title)}>{label}</a> : <span className="work-line-name" {...whenCut(title)}>{label}</span>}
          {(pull || link) && (
            <span className="work-line-out">
              {of && <span className="work-pull-of">{of}</span>}
              {pull ? `#${pull.number}` : 'T3'}
              {link && <ArrowUpRight strokeWidth={1.8} aria-hidden />}
            </span>
          )}
          {menu}
        </div>
        <p className="work-line-says">
          <b data-bad={turn === 'stuck' ? '' : undefined} title={fullMoment(holds.length ? holds[0].since : landedAt ?? movedAt) || undefined}>{`${buildWords(build, nowMs)}${seen || target ? '.' : ''}`}</b>
          {seen && ` ${seen}${target ? '.' : ''}`}
          {target && <> <span>{build.taskBy === 'plan' ? 'Probably for' : 'For'} {target}</span></>}
        </p>
        {pull && (pull.author || build.startedAt) && (
          <p className="work-line-says" title={fullMoment(build.startedAt) || undefined}>
            {[pull.author && `By ${pull.author}`, build.startedAt && `opened ${whenWords(build.startedAt, nowMs)}`].filter(Boolean).join(', ')}
          </p>
        )}
        {own && <span className="work-agent" title={agentWords(own, nowMs)}><SquareTerminal className="size-3.5" strokeWidth={1.8} aria-hidden /><span className="truncate">{modelWords(own)}</span></span>}
        {others.slice(0, FEW_AGENTS).map((agent) => <AgentLine key={agent.ref} agent={agent} nowMs={nowMs} />)}
        <MessagesFor build={build} />
      </div>
    </li>
  );
}

/** Some of them under a heading. */
function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section>
      <h3 className="flex items-baseline gap-1.5 px-2 pt-4 pb-0.5 text-[12px] leading-[17px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
        {title}
        <span className="text-[11px] tabular-nums text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 440' }}>{count}</span>
      </h3>
      {children}
    </section>
  );
}

type MoveBuild = (id: string, to: WorkBuildChange) => void;

/** A task fixes both the task and its module. Choosing a module alone removes the inferred task. */
function BuildMenu({ build, detail, move }: { build: WorkBuild; detail: FoundWorkstreamDetail; move: MoveBuild }) {
  const [open, setOpen] = useState(false);
  const { modules, tasks } = detail;
  if (!modules.length && !tasks.length && build.taskBy !== 'person') return null;
  const pick = (to: WorkBuildChange) => move(build.id, to);
  let index = 0;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <DropdownTrigger render={<button type="button" data-move-build="" aria-label={`Move ${build.title}`} className="relative ml-auto -my-1 flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--hover)]">
        <Ellipsis className="size-4" aria-hidden />
      </button>} />
      {open && <MenuContent align="end" collisionPadding={12} className="w-[300px] max-w-[calc(100vw-24px)]">
        {modules.length > 0 && <DropdownLabel>Move to a module</DropdownLabel>}
        {modules.map(({ id, name }) => <MenuItem key={id} index={index++} label={name} data-pick-module={id} onSelect={() => pick({ module: id })} />)}
        {tasks.length > 0 && <DropdownLabel>Link to a task</DropdownLabel>}
        {tasks.map(({ id, title, issueKey }) => <MenuItem key={id} index={index++} label={`${issueKey} · ${plainWords(title)}`} data-pick-task={id} onSelect={() => pick({ task: id })} />)}
        <DropdownSeparator />
        <MenuItem index={index++} label={tasks.length ? 'No task named' : 'No module'} onSelect={() => pick({ task: null })} />
        {build.taskBy === 'person' && <MenuItem index={index} label={`Use what ${BRAND.name} found`} onSelect={() => pick({ asFound: true })} />}
      </MenuContent>}
    </Menu>
  );
}

export interface WorkPullsProps {
  onMoveBuild?: MoveBuild;
  detail: FoundWorkstreamDetail | undefined;
  /** How many there will be. */
  count: number;
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  beside?: readonly string[];
}

/** Every pull request of a workstream: the open ones, what needs something first, and then the merged ones. */
export function WorkPulls({ onMoveBuild, detail, count, failed, onRetry, nowMs, beside }: WorkPullsProps) {
  if (detail) {
    return (
      <>
        <PullList onMoveBuild={onMoveBuild} key={detail.id} detail={detail} nowMs={nowMs} beside={beside} />
        {failed && <PanelFailed onRetry={onRetry}>This is from before. It could not be read again.</PanelFailed>}
      </>
    );
  }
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

/** Where the workstream has parts, they are the headings, each with how far it is. */
function PullList({ onMoveBuild, detail, nowMs, beside }: { onMoveBuild?: MoveBuild; detail: FoundWorkstreamDetail; nowMs: number; beside?: readonly string[] }) {
  /** The parts that a press opened or folded. One where something is open begins unfolded. */
  const [turned, setTurned] = useState<ReadonlyMap<string, boolean>>(new Map());
  const earlier = useOlderBuilds(detail);
  const before = earlier.builds;
  const all = [...detail.builds, ...before];
  const names = repositoryNames(all);
  const titles = new Map(detail.pullRequests.map(({ repository, number, title }) => [`${repository}#${number}`, title]));
  const lines = (builds: readonly WorkBuild[]) => builds.length > 0 && (
    <ul>{builds.map((build) => <PullLine key={build.id} moduleName={detail.modules.find(({ id }) => id === build.module)?.name} build={build} menu={onMoveBuild && <BuildMenu build={build} detail={detail} move={onMoveBuild} />} detailTitle={build.pull ? titles.get(`${build.pull.repository}#${build.pull.number}`) : undefined} of={build.pull ? names.get(build.pull.repository) : undefined} nowMs={nowMs} beside={beside} />)}</ul>
  );
  const parts = modulesOf({ ...detail, builds: all });
  const inOrder = buildsInOrder(detail.builds);
  const [going, merged] = [inOrder.filter(({ stage }) => stage !== 'landed'), inOrder.filter(({ stage }) => stage === 'landed')];
  const named = parts.filter(({ id }) => id !== 'other-tasks' && id !== 'no-task');
  const rest = parts.filter((part) => !named.includes(part));
  const finished = named.filter(finishedModule);
  const flat = named.length === 1 && !rest.some(({ id }) => id === 'other-tasks') && named[0].tasks.length > 0;
  const toggle = (id: string, open: boolean) => setTurned((was) => new Map(was).set(id, !open));
  const section = ({ id, name, progress, builds, tasks }: ModuleLine, plain = false) => {
    const live = builds.filter(({ stage }) => stage !== 'landed');
    const landed = builds.filter(({ stage }) => stage === 'landed');
    const open = plain || (turned.get(id) ?? live.length > 0);
    const linked = new Set(tasks.map((task) => task.id));
    const byTask = new Map<string, WorkBuild[]>();
    for (const build of builds) if (build.taskId) {
      const group = byTask.get(build.taskId) ?? [];
      group.push(build);
      byTask.set(build.taskId, group);
    }
    const completed = progress?.done ?? 0;
    const done = landed.filter((one) => !one.taskId || !linked.has(one.taskId));
    const earlier = `done:${id}`;
    const expanded = turned.get(earlier) ?? false;
    return (
      <section key={id} className="work-part" data-work-module={id} data-work-open={open ? '' : undefined}>
        {!plain && <h3 className="work-part-line">
          <ChevronRight className="work-part-arrow" strokeWidth={1.8} aria-hidden />
          <button type="button" className="work-line-name" aria-expanded={open} {...whenCut(name)} onClick={() => toggle(id, open)}>{name}</button>
          <span className="work-part-far">
            {progress && progress.all > 0
              ? <><WorkBar progress={progress} /><span>{progress.done} of {progress.all}<span className="sr-only"> done</span></span></>
              : <span>{live.length || tasks.length ? `${tasks.length || live.length} open` : `${landed.length} merged`}</span>}
          </span>
        </h3>}
        <Fold open={open}>
          {tasks.map((task) => <div key={task.id} className="mx-2" data-task-group={task.id}>
            <ul><TaskItem task={task} nowMs={nowMs} extended /></ul>
            {byTask.has(task.id) && <div className="ml-4">{lines(byTask.get(task.id)!)}</div>}
          </div>)}
          {lines(live.filter((one) => !one.taskId || !linked.has(one.taskId)))}
          {done.length > 0 ? <>
            <button type="button" data-work-merged="" aria-expanded={expanded} onClick={() => toggle(earlier, expanded)} className="px-2 py-2 text-[12px] text-[var(--ink-secondary)] hover:underline">
              {expanded ? 'Hide' : 'Show'} {done.length} merged{completed > 0 && ` · ${completed} tasks done`}
            </button>
            {expanded && lines(done)}
          </> : completed > 0 && <p className="px-2 py-1 text-[12px] text-[var(--ink-tertiary)]">{completed} {completed === 1 ? 'task' : 'tasks'} done</p>}
        </Fold>
      </section>
    );
  };
  const showFinished = turned.get('finished') ?? false;
  return (
    <div className="pt-1.5">
      {named.filter((one) => flat || !finishedModule(one)).map((one) => section(one, flat))}
      {!flat && finished.length > 0 && <>
        <button type="button" aria-expanded={showFinished} data-finished-modules="" onClick={() => toggle('finished', showFinished)} className="flex items-center gap-2 px-2 py-2 text-[12px] text-[var(--ink-secondary)]">
          <ChevronRight className={showFinished ? 'size-4 rotate-90' : 'size-4'} aria-hidden />
          {finished.length} finished {finished.length === 1 ? 'module' : 'modules'}
        </button>
        {showFinished && finished.map((one) => section(one))}
      </>}
      {rest.map((one) => section(one, !named.length && one.id === 'other-tasks' && rest.length === 1))}
      {parts.length === 0 && (
        <>
          {going.length > 0 ? lines(going) : <p className="px-2 pt-2 text-[13px] leading-[19px] text-[var(--ink-tertiary)]">No pull request is open.</p>}
          {merged.length > 0 && <Section title="Merged in the last 30 days" count={Math.max(merged.length, detail.stages.landed)}>{lines(merged)}</Section>}
          {before.length > 0 && <Section title="Merged earlier" count={before.length}>{lines(before)}</Section>}
        </>
      )}
      {earlier.state === 'failed' ? <PanelFailed onRetry={earlier.more}>The earlier ones could not be read.</PanelFailed> : earlier.left > 0 && (
        <Button type="button" variant="ghost" data-work-older={earlier.left} disabled={earlier.state === 'reading'} className={`mt-1 ${MORE_IN_PANEL}`} onClick={earlier.more}>
          {`Show ${earlier.left} merged earlier`}
        </Button>
      )}
    </div>
  );
}
