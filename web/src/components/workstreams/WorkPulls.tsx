import { useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, SquareTerminal } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { FoundWorkstreamDetail, WorkAgent, WorkBuild } from '@/lib/types';
import { agentWords, buildsInOrder, buildWords, modelWords, modulesOf, repositoryNames, seenWords, turnOf } from '@/lib/workstreams-builds';
import { Fold } from './Fold';
import { MORE_IN_PANEL, PanelFailed } from './PanelFailed';
import { useOlderBuilds } from './useOlderBuilds';
import { WorkBar } from './WorkBar';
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
function PullLine({ build, of, nowMs, beside }: { build: WorkBuild; of?: string; nowMs: number; beside?: readonly string[] }) {
  const openInT3 = useOpenInT3();
  const { pull, title, task, holds, landedAt, movedAt } = build;
  // A thread without a pull request goes by its own name, and the line leads to it
  const [own, others] = pull ? [null, build.agents] : [build.agents[0] ?? null, build.agents.slice(1)];
  const href = safeHttpUrl(pull?.url);
  const link = href ? { href, ...tab } : own && openInT3(own.link).link;
  const turn = turnOf(build);
  const seen = seenWords(build, nowMs);
  return (
    <li className="work-pull" data-work-build={build.id} data-work-pull={pull?.number} data-turn={turn}>
      <span className="work-line-mark"><BuildMark build={build} beside={beside} /></span>
      <div>
        <div className="work-pull-top">
          {link ? <a className="work-line-name" {...link} {...whenCut(title)}>{title}</a> : <span className="work-line-name" {...whenCut(title)}>{title}</span>}
          {(pull || link) && (
            <span className="work-line-out">
              {of && <span className="work-pull-of">{of}</span>}
              {pull ? `#${pull.number}` : 'T3'}
              {link && <ArrowUpRight strokeWidth={1.8} aria-hidden />}
            </span>
          )}
        </div>
        <p className="work-line-says">
          <b data-bad={turn === 'stuck' ? '' : undefined} title={fullMoment(holds[0]?.since ?? landedAt ?? movedAt) || undefined}>{`${buildWords(build, nowMs)}${seen || task ? '.' : ''}`}</b>
          {seen && ` ${seen}${task ? '.' : ''}`}
          {task && <> <span>For {task}</span></>}
        </p>
        {own && <span className="work-agent" title={agentWords(own, nowMs)}><SquareTerminal className="size-3.5" strokeWidth={1.8} aria-hidden /><span className="truncate">{modelWords(own)}</span></span>}
        {others.slice(0, FEW_AGENTS).map((agent) => <AgentLine key={agent.ref} agent={agent} nowMs={nowMs} />)}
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

export interface WorkPullsProps {
  detail: FoundWorkstreamDetail | undefined;
  /** How many there will be. */
  count: number;
  failed: boolean;
  onRetry: () => void;
  nowMs: number;
  beside?: readonly string[];
}

/** Every pull request of a workstream: the open ones, what needs something first, and then the merged ones. */
export function WorkPulls({ detail, count, failed, onRetry, nowMs, beside }: WorkPullsProps) {
  if (detail) {
    return (
      <>
        <PullList detail={detail} nowMs={nowMs} beside={beside} />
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
function PullList({ detail, nowMs, beside }: { detail: FoundWorkstreamDetail; nowMs: number; beside?: readonly string[] }) {
  /** The parts that a press opened or folded. One where something is open begins unfolded. */
  const [turned, setTurned] = useState<ReadonlyMap<string, boolean>>(new Map());
  const earlier = useOlderBuilds(detail.id, detail.older);
  const lately = new Set(detail.builds.map(({ id }) => id));
  const before = earlier.builds.filter(({ id }) => !lately.has(id));
  const all = [...detail.builds, ...before];
  const names = repositoryNames(all);
  const lines = (builds: readonly WorkBuild[]) => (
    <ul>{builds.map((build) => <PullLine key={build.id} build={build} of={build.pull ? names.get(build.pull.repository) : undefined} nowMs={nowMs} beside={beside} />)}</ul>
  );
  const parts = modulesOf({ ...detail, builds: all });
  const inOrder = buildsInOrder(detail.builds);
  const [going, merged] = [inOrder.filter(({ stage }) => stage !== 'landed'), inOrder.filter(({ stage }) => stage === 'landed')];
  return (
    <div className="pt-1.5">
      {parts.map(({ id, name, progress, builds }) => {
        const open = builds.filter(({ stage }) => stage !== 'landed').length;
        const unfolded = turned.get(id) ?? open > 0;
        return (
          <section key={id} className="work-part" data-work-module={id} data-work-open={unfolded ? '' : undefined}>
            <h3 className="work-part-line">
              <ChevronRight className="work-part-arrow" strokeWidth={1.8} aria-hidden />
              <button type="button" className="work-line-name" aria-expanded={unfolded} {...whenCut(name)} onClick={() => setTurned((was) => new Map(was).set(id, !unfolded))}>{name}</button>
              <span className="work-part-far">
                {progress && progress.all > 0
                  ? <><WorkBar progress={progress} /><span>{progress.done} of {progress.all}<span className="sr-only"> done</span></span></>
                  : <span>{open > 0 ? `${open} open` : `${builds.length} merged`}</span>}
              </span>
            </h3>
            <Fold open={unfolded}>{lines(builds)}</Fold>
          </section>
        );
      })}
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
