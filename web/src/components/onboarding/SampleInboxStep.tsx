import { ArrowRight } from 'lucide-react';
import { DuskDemoCard, SampleProgress } from './DuskDemoCard';
import { completedCount, SAMPLE_COPY } from './sample-inbox';
import { StepLayout } from './StepLayout';
import type { SampleInboxController } from './useSampleInbox';

/**
 * Screen 1: the sample inbox. The flow owns the demo's state and keys, so progress survives a
 * trip back from a later screen. "Set up mine" is always there; nobody has to finish the demo.
 */
export function SampleInboxStep({
  demo,
  touch,
  onContinue,
}: {
  demo: SampleInboxController;
  touch: boolean;
  onContinue: () => void;
}) {
  const { state, dispatch } = demo;
  const copy = SAMPLE_COPY[state.view];
  const allDone = completedCount(state) === 3;
  // Return moves on to setup only when the demo card itself does not take Return first.
  const enterContinues = (state.view === 'list' && allDone) || (state.view === 'teach' && state.always);
  return (
    <StepLayout
      step={1}
      title={copy.title}
      copy={copy.copy}
      extra={<SampleProgress state={state} />}
      foot={
        <>
          <span className="onb-note">Built for T3 Code</span>
          <button
            type="button"
            className="onb-btn"
            data-size="xs"
            data-variant={allDone ? 'glow' : undefined}
            data-onb-continue
            aria-keyshortcuts={enterContinues ? 'Enter' : undefined}
            onClick={onContinue}
          >
            Set up mine {enterContinues && !touch ? <kbd className="onb-cap" aria-hidden="true">↵</kbd> : <ArrowRight aria-hidden="true" />}
          </button>
        </>
      }
    >
      <DuskDemoCard state={state} dispatch={dispatch} touch={touch} />
    </StepLayout>
  );
}
