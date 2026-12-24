import { useState } from 'react';
import { ArrowUpRight, ChevronRight, SquareTerminal } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { SkeletonBone } from '@/components/LoadingSkeleton';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { FoundWorkstreamDetail, WorkAgent, WorkBuild } from '@/lib/types';
import { agentWords, buildsInOrder, buildWords, modulesOf, seenWords, turnOf } from '@/lib/workstreams-builds';
import { Fold } from './Fold';
import { WorkBar } from './WorkBar';
import { BuildMark } from './WorkMarks';

const tab = { target: '_blank', rel: 'noopener noreferrer' } as const;
/** A build can have several threads. More than these say nothing new. */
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
function PullLine({ build, nowMs, beside }: { build: WorkBuild; nowMs: number; beside?: readonly string[] }) {
  const { pull } = build;
  const turn = turnOf(build);
  const href = safeHttpUrl(pull?.url);
  const seen = seenWords(build, nowMs);
  return (
    <li className="work-pull" data-work-build={build.id} data-turn={turn}>
      <span className="work-build-mark"><BuildMark build={build} beside={beside} /></span>
      <div className="min-w-0">
        <div className="work-pull-top">
          {href ? <a className="work-build-name" href={href} {...tab} title={`${pull?.repository}#${pull?.number}`}>{build.title}</a> : <span className="work-build-name">{build.title}</span>}
          {pull && <span className="work-build-out">#{pull.number}{href && <ArrowUpRight strokeWidth={1.8} aria-hidden />}</span>}
        </div>
        <p className="work-build-says">
          <b data-bad={turn === 'stuck' ? '' : undefined} title={fullMoment(build.holds[0]?.since ?? build.landedAt ?? build.movedAt) || undefined}>{`${buildWords(build, nowMs)}${seen ? '.' : ''}`}</b>
          {seen && ` ${seen}`}
        </p>
        {build.agents.slice(0, FEW_AGENTS).map((agent) => <AgentLine key={agent.ref} agent={agent} nowMs={nowMs} />)}
      </div>
    </li>
  );
}

const heading = 'flex items-baseline gap-1.5 px-2 pt-4 pb-0.5 text-[12px] leading-[17px] text-[var(--ink)]';

export interface WorkPullsProps {
  detail: FoundWorkstreamDetail | undefined;
  nowMs: number;
  beside?: readonly string[];
}

/** Every pull request of a workstream: the open ones, what needs something first, and then the merged ones. Where it has parts, they are the headings. */
export function WorkPulls({ detail, nowMs, beside }: WorkPullsProps) {
  /** The parts that a press opened or folded. One where something is open begins unfolded. */
  const [turned, setTurned] = useState<ReadonlyMap<string, boolean>>(new Map());
  if (!detail) {
    return (
      <div role="status" aria-label="Reading the pull requests" className="space-y-4 px-2 pt-4">
        {[80, 64, 72].map((width) => <div key={width} className="space-y-2"><SkeletonBone className="h-3" style={{ width: `${width}%` }} /><SkeletonBone className="h-3 w-1/2" /></div>)}
      </div>
    );
  }
  const older = detail.older && detail.older.landed > 0 && <Button type="button" variant="ghost" data-work-older={detail.older.landed} className="mt-1 ml-1">{`Show ${detail.older.landed} older`}</Button>;
  const lines = (builds: readonly WorkBuild[]) => <ul>{builds.map((build) => <PullLine key={build.id} build={build} nowMs={nowMs} beside={beside} />)}</ul>;
  const parts = modulesOf(detail).filter(({ builds }) => builds.length > 0);
  if (parts.length > 0) {
    return (
      <div className="pt-1.5">
        {parts.map(({ id, name, progress, builds }) => {
          const going = builds.filter(({ stage }) => stage !== 'landed').length;
          const open = turned.get(id) ?? going > 0;
          return (
            <section key={id} className="work-part" data-work-module={id} data-work-open={open ? '' : undefined}>
              <h3 className="work-part-line">
                <ChevronRight className="work-module-chevron" strokeWidth={1.8} aria-hidden />
                <button type="button" className="work-build-name" aria-expanded={open} {...whenCut(name)} onClick={() => setTurned((was) => new Map(was).set(id, !open))}>{name}</button>
                <span className="work-module-far">
                  {progress && progress.all > 0
                    ? <><WorkBar progress={progress} /><span>{progress.done} of {progress.all}</span></>
                    : <span>{going > 0 ? `${going} open` : `${builds.length} merged`}</span>}
                </span>
              </h3>
              <Fold open={open}>{lines(builds)}</Fold>
            </section>
          );
        })}
        {older}
      </div>
    );
  }
  const inOrder = buildsInOrder(detail.builds);
  const [going, merged] = [inOrder.filter(({ stage }) => stage !== 'landed'), inOrder.filter(({ stage }) => stage === 'landed')];
  return (
    <div className="pt-1.5">
      {going.length > 0 ? lines(going) : <p className="px-2 pt-2 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">No pull request is open.</p>}
      {merged.length > 0 && (
        <section>
          <h3 className={heading} style={{ fontVariationSettings: '"wght" 600' }}>
            Merged in the last 30 days
            <span className="text-[11px] tabular-nums text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 440' }}>{merged.length}</span>
          </h3>
          {lines(merged)}
        </section>
      )}
      {older}
    </div>
  );
}
