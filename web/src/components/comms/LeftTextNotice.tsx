import type { HTMLAttributes, ReactNode } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { LeftText } from '@/lib/comms-begun-replies';
import { copyText } from '@/lib/copy-text';
import { cn } from '@/lib/utils';
import type { OpenView } from './useOpenConversation';
import { Button } from './controls';

const REPLY: Record<LeftTextNoticeProps['status'], string> = {
  answerable: 'You began this reply to an earlier message. Nobody waits for that one any more.',
  open: 'You began a reply here. Nobody waits for it any more, so it cannot go out from here.',
  archived: 'You began a reply here. The conversation was put away, so it cannot go out from here.',
  gone: 'You began a reply here. The conversation is not stored here any more, so it cannot go out from here.',
};
const LABEL: Record<LeftText['kind'], string> = { reply: 'A reply you began', draft: 'A draft you changed', note: 'A note you began' };

/** Puts words on the clipboard, and says so. */
export async function copyWords(text: string): Promise<void> {
  if (await copyText(text)) toast.success('Copied');
  else toast.error('Could not copy it', { description: 'Select the text and copy it yourself.' });
}

export interface LeftNoticeProps extends HTMLAttributes<HTMLDivElement> {
  /** What a screen reader calls it. */
  label: string;
  why: string;
  text: string;
  /** They may have arrived already, or they did not go out. */
  warn?: boolean;
  /** What can be done with them. */
  children: ReactNode;
}

/** Words whose field is gone, and why that is. */
export function LeftNotice({ label, why, text, warn = false, children, className, ...rest }: LeftNoticeProps) {
  return (
    <div
      {...rest}
      role="group"
      aria-label={label}
      className={cn(
        'grid gap-x-4 gap-y-1 rounded-xl border px-3 py-2.5 text-[12px] leading-[17px] sm:grid-cols-[minmax(0,1fr)_auto]',
        warn
          ? 'border-[var(--u-high-edge)] bg-[var(--u-high-soft)] text-[var(--u-high-ink)]'
          : 'border-[var(--hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
        className
      )}
    >
      <p>{why}</p>
      <div className="scroll-divider [--scroll-divider-size:20px]! sm:col-span-2">
        <p className="scroll-fade max-h-24 overflow-auto text-[13px] leading-[19px] break-words whitespace-pre-wrap text-[var(--ink)] [--scroll-fade-size:20px]!">{text}</p>
      </div>
      <div className="-ml-1 flex items-center gap-1 sm:col-start-2 sm:row-start-1 sm:-mt-1 sm:-mr-1.5 sm:ml-0">{children}</div>
    </div>
  );
}

export interface LeftTextNoticeProps {
  left: LeftText;
  /** `answerable`: another message of this conversation can be answered below. */
  status: OpenView['status'] | 'answerable';
  busy?: boolean;
  /** Puts the words into the field below. Null when there is none, or when they may have arrived already. */
  onUse: (() => void | Promise<void>) | null;
  onDrop: () => void | Promise<void>;
}

/** Words that were typed here and whose field is gone: it was answered, closed or put away meanwhile. */
export function LeftTextNotice({ left, status, busy = false, onUse, onDrop }: LeftTextNoticeProps) {
  const { kind, item, text, lockedAt, back } = left;
  const inOutlook = item.linkedReply?.connectorId === 'outlook-zoho';
  const isBack = back?.state === 'back';
  const isUnsure = Boolean(lockedAt || back?.state === 'unsure');
  const warn = isBack || isUnsure;
  const why = isBack ? (back.why ? `Your reply did not go out. ${back.why}` : 'Your reply did not go out.')
    : kind === 'draft' ? 'The draft you changed is closed now. Your words are kept here.'
    : kind === 'note' ? 'You began a note about a draft that is closed now.'
    : isUnsure ? `Your reply may ${inOutlook ? 'be in Outlook' : 'have arrived'} already. Look in ${item.channel} before you use it again.`
    : REPLY[status];
  return (
    <LeftNotice
      label={isBack ? 'A reply that did not go out' : back?.state === 'unsure' ? 'A reply that may have arrived' : LABEL[kind]}
      why={why}
      text={text}
      warn={warn}
      data-left-text={kind}
      data-left-status={isBack ? 'back' : isUnsure ? 'unsure' : status}
      className="mb-2"
    >
      {onUse && <Button type="button" variant="secondary" data-use-left disabled={busy} onClick={onUse}>Use it below</Button>}
      <Button type="button" variant={onUse ? 'ghost' : 'secondary'} data-copy-left onClick={() => void copyWords(text)}>Copy it</Button>
      <Button type="button" variant="ghost" data-drop-left disabled={busy} onClick={onDrop}>Drop it</Button>
    </LeftNotice>
  );
}
