import { useEffect, useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { PhoneSheet } from '@/components/PhoneSheet';
import { Button } from '@/components/ui/button';
import { ChatMessage } from '@/components/ui/chat-message';
import { useFinger } from '@/hooks/useMediaQuery';
import { isOverlayTarget, isTypingTarget } from '@/lib/key-scope';
import { keysHere } from '@/lib/keys';
import { modalDialogOpen } from '@/lib/shortcut-guard';
import { cn } from '@/lib/utils';

export interface DockSendRowProps {
  /** On a phone each button has the size of a thumb, and the preview is a sheet of its own. */
  roomy: boolean;
  /** What sending does to the card, or what is still missing. */
  outcome: string;
  /** The words that go out, or how many answers. Null while nothing can go. */
  sends: string | null;
  sendLabel: string;
  /** The exact message the agent will receive. */
  previewText: string;
  canPreview: boolean;
  canSend: boolean;
  keysEnabled?: boolean;
  onSend: () => void;
}

/** The chosen answers where they stand in the conversation, right above the reply field: what happens, the exact text, and Send. */
export function DockSendRow({ roomy, outcome, sends, sendLabel, previewText, canPreview, canSend, keysEnabled = true, onSend }: DockSendRowProps) {
  const [open, setOpen] = useState(false);
  const previewRef = useRef<HTMLButtonElement>(null);
  const touch = useFinger();
  const shown = open && canPreview;
  // Escape closes the preview, and only the next one leaves the card
  useEffect(() => {
    if (!shown || roomy || !keysEnabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        isTypingTarget(event.target) ||
        isOverlayTarget(event.target) ||
        modalDialogOpen() ||
        document.querySelector('[role="menu"], [role="listbox"]')
      ) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [shown, roomy, keysEnabled]);
  const send = (
    <Button
      type="button"
      variant="primary"
      size={roomy ? 'default' : 'compact'}
      className={cn('min-w-0', roomy ? 'h-11 flex-1' : 'ml-auto')}
      data-send-decisions
      disabled={!canSend}
      shortcut={roomy || touch ? undefined : keysHere('⌘↵')}
      onClick={() => { setOpen(false); onSend(); }}
    >
      <span className="truncate">{sendLabel}</span>
    </Button>
  );
  const preview = (
    <ChatMessage from="user" size={roomy ? undefined : 'compact'}>
      <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{previewText}</span>
    </ChatMessage>
  );
  return (
    <div data-decision-footer className="pb-2">
      {shown && !roomy && (
        <div data-reply-preview role="group" aria-label="Reply preview" className="mb-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] p-2.5">
          <p className="mb-1.5 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">The agent receives exactly this.</p>
          <div className="max-h-[180px] overflow-y-auto">{preview}</div>
        </div>
      )}
      {sends && (
        <p data-send-summary className={cn('truncate px-1 pb-0.5 text-[var(--ink)]', roomy ? 'text-[13px] leading-[18px]' : 'text-[12px] leading-[16px]')}>{sends}</p>
      )}
      <p data-decision-outcome role="status" className="px-1 pb-1.5 text-[12px] leading-[16px] text-[var(--ink-secondary)]">
        {outcome}
      </p>
      <div className="flex items-center gap-2">
        <Button
          ref={previewRef}
          type="button"
          variant="secondary"
          size={roomy ? 'default' : 'compact'}
          className={roomy ? 'h-11 shrink-0 px-3.5' : 'shrink-0'}
          leadingIcon={Eye}
          data-preview-toggle
          aria-haspopup={roomy ? 'dialog' : undefined}
          aria-expanded={open}
          disabled={!canPreview}
          onClick={() => setOpen(roomy || !open)}
        >
          Preview
        </Button>
        {send}
      </div>
      {roomy && (
        <PhoneSheet open={shown} title="The agent receives exactly this" from={previewRef} onClose={() => setOpen(false)}>
          <div data-reply-preview className="pt-2">
            {preview}
            <div className="flex pt-4">{send}</div>
          </div>
        </PhoneSheet>
      )}
    </div>
  );
}
