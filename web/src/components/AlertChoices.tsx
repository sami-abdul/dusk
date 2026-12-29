import { Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ALERT_CHOICES, type AlertChoice } from '@/lib/alert-choice';
import { alertPlace } from '@/lib/alert-words';
import { isInsideT3 } from '@/lib/inside-t3';
import { cn } from '@/lib/utils';

const NAMES: Record<AlertChoice, string> = { off: 'Off', notices: 'Notifications', sound: 'Notifications with sound' };

/** How this browser alerts, with the sound to hear beside it. Settings and setup have the same. */
export function AlertChoices({ choice, disabled, held, onChoose, onPlay }: {
  /** Null while nobody knows it yet. */
  choice: AlertChoice | null;
  disabled?: boolean;
  /** The browser lets nothing ring before a press in the page. */
  held: boolean;
  onChoose: (next: AlertChoice) => void;
  onPlay: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div role="radiogroup" aria-label={`Alerts in ${alertPlace()}`} className="flex flex-wrap items-center gap-1.5">
        {ALERT_CHOICES.map((one) => (
          <button
            key={one}
            type="button"
            role="radio"
            aria-checked={one === choice}
            data-alert-choice={one}
            disabled={disabled}
            onClick={() => onChoose(one)}
            className={cn(
              'h-8 cursor-pointer rounded-xl border px-3 text-[12.5px] leading-[18px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-[var(--brand)] disabled:cursor-default',
              one === choice
                ? 'border-[var(--brand)]/55 bg-[var(--selected)] font-medium text-[var(--ink)]'
                : 'border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] enabled:hover:border-[var(--hairline-strong)] enabled:hover:text-[var(--ink)] disabled:opacity-50'
            )}
          >
            {NAMES[one]}
          </button>
        ))}
      </div>
      <Button type="button" size="compact" variant="ghost" leadingIcon={Volume2} data-play-sound onClick={onPlay}>
        Play it
      </Button>
      {held && (
        <p data-sound-held className="basis-full text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
          {isInsideT3() ? 'T3' : 'Your browser'} holds the sound back until you press something here.
        </p>
      )}
    </div>
  );
}
