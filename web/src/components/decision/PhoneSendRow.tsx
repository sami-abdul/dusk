import { useRef, useState } from 'react';
import { Eye } from 'lucide-react';
import { PhoneSheet } from '@/components/PhoneSheet';
import { Button } from '@/components/ui/button';
import { ChatMessage } from '@/components/ui/chat-message';

export interface PhoneSendRowProps {
  /** What sending does to the card, or what is still missing. */
  outcome: string;
  /** The words that go out, or how many answers. Null while nothing can go. */
  sends: string | null;
  sendLabel: string;
  /** The exact message the agent will receive. */
  previewText: string;
  canPreview: boolean;
  canSend: boolean;
  sending: boolean;
  onSend: () => void;
}

/** The chosen answers on a phone, right above the reply field: what happens, the exact text, and Send. */
export function PhoneSendRow({ outcome, sends, sendLabel, previewText, canPreview, canSend, sending, onSend }: PhoneSendRowProps) {
  const [open, setOpen] = useState(false);
  const previewRef = useRef<HTMLButtonElement>(null);
  const send = (
    <Button type="button" variant="primary" className="h-11 min-w-0 flex-1" data-send-decisions disabled={!canSend} loading={sending} onClick={() => { setOpen(false); onSend(); }}>
      <span className="truncate">{sendLabel}</span>
    </Button>
  );
  return (
    <div data-decision-footer className="pb-2">
      {sends && <p data-send-summary className="truncate px-1 pb-0.5 text-[13px] leading-[18px] text-[var(--ink)]">{sends}</p>}
      <p data-decision-outcome role="status" className="px-1 pb-1.5 text-[12px] leading-[16px] text-[var(--ink-secondary)]">
        {outcome}
      </p>
      <div className="flex items-center gap-2">
        <Button ref={previewRef} type="button" variant="secondary" className="h-11 shrink-0 px-3.5" leadingIcon={Eye} data-preview-toggle aria-haspopup="dialog" aria-expanded={open} disabled={!canPreview} onClick={() => setOpen(true)}>
          Preview
        </Button>
        {send}
      </div>
      <PhoneSheet open={open && canPreview} title="The agent receives exactly this" from={previewRef} onClose={() => setOpen(false)}>
        <div data-reply-preview className="pt-2">
          <ChatMessage from="user">
            <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{previewText}</span>
          </ChatMessage>
          <div className="flex pt-4">{send}</div>
        </div>
      </PhoneSheet>
    </div>
  );
}
