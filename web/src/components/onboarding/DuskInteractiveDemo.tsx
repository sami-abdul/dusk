import { useTouchPrimary } from '@/hooks/use-touch-primary';
import { DuskDemoCard, SampleProgress } from './DuskDemoCard';
import { SAMPLE_COPY } from './sample-inbox';
import { ScenicBackdrop } from './ScenicBackdrop';
import { SCENIC_SKY_STYLE } from './scenic';
import { useSampleInbox } from './useSampleInbox';
import './onboarding.css';

/**
 * The sample inbox on its own, with no server behind it: for a landing page or a docs embed.
 * It listens to the window's keys by default (hold Space, Enter, X); pass `listenOnWindow={false}`
 * where something else owns the keyboard.
 */
export function DuskInteractiveDemo({
  listenOnWindow = true,
  showCopy = true,
  className,
}: {
  listenOnWindow?: boolean;
  showCopy?: boolean;
  className?: string;
}) {
  const touch = useTouchPrimary();
  const { state, dispatch } = useSampleInbox({ listenOnWindow });
  const copy = SAMPLE_COPY[state.view];
  return (
    <div
      className={['onb', touch ? 'onb-touch' : '', className].filter(Boolean).join(' ')}
      style={SCENIC_SKY_STYLE}
      data-dusk-demo
    >
      <div className="grid gap-4 md:grid-cols-[minmax(220px,0.8fr)_1.2fr]">
        {showCopy && (
          <div className="flex flex-col justify-center gap-3">
            <h2 className="onb-title">{copy.title}</h2>
            <p className="onb-copy">{copy.copy}</p>
            <SampleProgress state={state} />
          </div>
        )}
        <div className="onb-scenic" style={{ minHeight: 440 }}>
          <ScenicBackdrop step={1} />
          <div className="onb-scenic-content">
            <DuskDemoCard state={state} dispatch={dispatch} touch={touch} />
          </div>
        </div>
      </div>
    </div>
  );
}
