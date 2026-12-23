import { BRAND } from '@dusk/shared';
import { Copy, ShieldCheck } from 'lucide-react';
import { GlassSlideToConfirm } from '@/components/liquid-glass/glass-slide-to-confirm';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface DraftConfirmBarProps {
  /** Where the operator will send it: WhatsApp, Email, Slack. */
  channel: string | null;
  contact: string | null;
  /** The draft as it stands now, with the operator's edits. */
  draftText: string;
  /** Identity + server version key used to reset an in-flight slide if the underlying draft swaps or changes. */
  confirmKey?: string;
  /** Called on pointerdown/touchstart/focus so implicit list selections pin before a drag completes. */
  onInteractionStart?: () => void;
  /** Runs after the operator slid to confirm they sent the message themselves. */
  onConfirm: () => Promise<void> | void;
  /** An error the caller shows itself, such as a question about later activity: no toast for it. */
  isQuietError?: (error: unknown) => boolean;
  disabled?: boolean;
  /** Buttons at the size of a thumb and as wide as the bar, for a card on a phone. */
  roomy?: boolean;
  className?: string;
}

/**
 * The only way a message to a person leaves this app: the operator copies it, sends it in the
 * channel's own app, then slides to say it is sent. Nothing here sends anything to anyone.
 */
export function DraftConfirmBar({
  channel,
  contact,
  draftText,
  confirmKey,
  onInteractionStart,
  onConfirm,
  isQuietError,
  disabled = false,
  roomy = false,
  className,
}: DraftConfirmBarProps) {
  const where = channel?.trim() || 'the channel';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(draftText);
      toast.success('Draft copied', { description: `Paste it into ${where} and send it yourself.` });
    } catch {
      toast.error('Could not copy', { description: 'Select the draft text and copy it by hand.' });
    }
  };

  return (
    <div
      data-draft-confirm
      data-confirm-key={confirmKey}
      onPointerDown={onInteractionStart}
      onTouchStart={onInteractionStart}
      onFocus={onInteractionStart}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-dashed border-[var(--hairline-strong)] bg-[var(--surface-subtle)] px-3 py-2.5',
        className
      )}
    >
      <div className="flex min-w-[200px] flex-1 items-start gap-2">
        <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
        <p className="text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
          <span className="text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
            {contact ? `Draft for ${contact}, not sent.` : 'Draft, not sent.'}
          </span>{' '}
          {BRAND.name} cannot send this draft. Copy it, send it yourself, then slide to confirm.
        </p>
      </div>
      <div className={cn('flex flex-wrap items-center gap-2', roomy && 'w-full')}>
        <Button
          type="button"
          size={roomy ? 'default' : 'compact'}
          className={roomy ? 'h-11 w-full' : undefined}
          variant="secondary"
          leadingIcon={Copy}
          data-copy-draft
          disabled={disabled || draftText.trim().length === 0}
          onClick={() => void copy()}
        >
          {`Copy for ${where}`}
        </Button>
        {/* The slider fills its parent and its label is laid over the track, so it has no width
            of its own: without this box it shrinks to the copy button and cuts its label short */}
        <div key={confirmKey} className={cn('max-w-full shrink-0', roomy ? 'w-full' : 'w-[200px]')} data-confirm-slider>
          <GlassSlideToConfirm
            key={confirmKey}
            size={roomy ? 'md' : 'sm'}
            disabled={disabled}
            pendingLabel="Confirming"
            successLabel="Marked sent"
            onConfirm={async () => {
              await onConfirm();
            }}
            onConfirmError={(error) => {
              if (isQuietError?.(error)) return;
              toast.error('Not confirmed', {
                description: error instanceof Error && error.message ? error.message : 'Try again in a moment.',
              });
            }}
          >
            Slide after sending
          </GlassSlideToConfirm>
        </div>
      </div>
    </div>
  );
}
