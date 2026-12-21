import { PlayCircle, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BRAND } from '@dusk/shared';
import { DuskLogo } from '@/components/DuskLogo';
import './onboarding.css';

/**
 * Settings entry for setup: replay the tour without touching anything, or run setup again from
 * the choices already saved.
 */
export function OnboardingSettingsEntry({ onReplay, onRestart }: { onReplay: () => void; onRestart: () => void }) {
  return (
    <section
      className="onb flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] px-5 py-4"
      aria-labelledby="onb-settings-title"
      data-onb-settings
    >
      <DuskLogo size={22} />
      <div className="min-w-0 grow basis-52">
        <h2 id="onb-settings-title" className="text-[14px] leading-[20px] text-[var(--ink)]">
          {BRAND.name} setup
        </h2>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
          Replay the tour without changing anything, or run setup again from your saved choices.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="compact" variant="tertiary" leadingIcon={PlayCircle} data-onb-replay onClick={onReplay}>
          Replay tour
        </Button>
        <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCcw} data-onb-restart onClick={onRestart}>
          Run setup again
        </Button>
      </div>
    </section>
  );
}
