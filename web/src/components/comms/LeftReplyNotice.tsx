import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import type { LeftReply } from '@/lib/comms-begun-replies';
import { unlockReply } from '@/lib/comms-reply-lock';
import { writeReply } from '@/lib/comms-typed';
import { cn } from '@/lib/utils';
import type { OpenView } from './useOpenConversation';

const WHY: Record<LeftReplyNoticeProps['status'], string> = {
  answerable: 'You began this reply to an earlier message. Nobody waits for that one any more.',
  open: 'You began a reply here. Nobody waits for it any more, so it cannot go out from here.',
  archived: 'You began a reply here. The conversation was put away, so it cannot go out from here.',
  gone: 'You began a reply here. The conversation is not stored here any more, so it cannot go out from here.',
};

export interface LeftReplyNoticeProps {
  left: LeftReply;
  /** `answerable`: another message of this conversation can be answered below. */
  status: OpenView['status'] | 'answerable';
  onDropped: () => void;
}

/** Text that was typed for a reply whose field is gone: it was answered or put away meanwhile. */
export function LeftReplyNotice({ left, status, onDropped }: LeftReplyNoticeProps) {
  const { item, text, lockedAt } = left;
  const inOutlook = item.linkedReply?.connectorId === 'outlook-zoho';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Copied');
    } catch {
      toast.error('Could not copy it', { description: 'Select the text and copy it yourself.' });
    }
  };
  const drop = () => {
    writeReply(item, '');
    unlockReply(item.id);
    onDropped();
  };
  return (
    <div
      role="group"
      aria-label="A reply you began"
      data-left-reply={lockedAt ? 'unsure' : status}
      className={cn(
        'mb-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-2 rounded-xl border px-3 py-2.5 text-[12px] leading-[17px]',
        lockedAt
          ? 'border-[var(--u-high-edge)] bg-[var(--u-high-soft)] text-[var(--u-high-ink)]'
          : 'border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]'
      )}
    >
      <div className="min-w-[220px] flex-1">
        <p>
          {lockedAt
            ? `Your reply may ${inOutlook ? 'be in Outlook' : 'have arrived'} already. Look in ${item.channel} before you use it again.`
            : WHY[status]}
        </p>
        <p className="mt-1 max-h-24 overflow-auto text-[13px] leading-[19px] break-words whitespace-pre-wrap text-[var(--ink)]">{text}</p>
      </div>
      <div className="flex items-center gap-1.5">
        <Button type="button" size="compact" variant="secondary" data-copy-left onClick={() => void copy()}>Copy it</Button>
        <Button type="button" size="compact" variant="ghost" data-drop-left onClick={drop}>Drop it</Button>
      </div>
    </div>
  );
}
