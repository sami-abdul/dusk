import { BRAND } from '@dusk/shared';
import { useRef } from 'react';
import { RefreshCw, Unplug } from 'lucide-react';
import { CenterState } from '@/components/center-state';
import { Button } from '@/components/comms/controls';
import { ViewSkeleton } from '@/components/LoadingSkeleton';
import { TrackerBoardView } from './workstreams/TrackerBoard';
import { WorkstreamsPage, type WorkstreamsPageProps } from './workstreams/WorkstreamsPage';
import { useFoundWork, type Commit } from './workstreams/useFoundWork';

/** The person's work, as it was found over their machines, repositories and trackers. */
export function WorkstreamsView(props: Omit<WorkstreamsPageProps, 'work' | 'commit'>) {
  const commit = useRef<Commit | null>(null);
  const work = useFoundWork(commit);
  const { answer } = work;
  if (!answer) {
    return work.failed && !work.reading ? (
      <div className="flex h-full flex-col">
        <CenterState data-work-empty="unread" icon={Unplug} tone="care" title="Your workstreams could not be read" line={`${BRAND.name} did not answer. Nothing is lost.`}>
          <Button type="button" size="default" variant="primary" leadingIcon={RefreshCw} onClick={work.again}>Try again</Button>
        </CenterState>
      </div>
    ) : <ViewSkeleton view="workstreams" />;
  }
  // Nothing was looked for yet, so the board of the trackers stands here as before
  if (answer.finding.state === 'never') {
    return <TrackerBoardView workspaceFilter={props.workspaceFilter} contexts={props.contexts} onOpenConnectors={props.onOpenConnectors && (() => props.onOpenConnectors?.(null))} />;
  }
  return <WorkstreamsPage {...props} work={{ ...work, answer }} commit={commit} />;
}
