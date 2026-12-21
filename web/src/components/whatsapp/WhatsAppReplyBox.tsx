import { BRAND } from '@dusk/shared';
import { whatsappReplyTarget } from '@dusk/shared/whatsapp';
import { useState } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { InputMessage } from '@/components/ui/input-message';
import type { CommsItem } from '@/lib/types';

export interface WhatsAppReplyBoxProps {
  item: Pick<CommsItem, 'conversationKey' | 'contact'>;
  /** Opens a `whatsapp:` link. Replaced in tests. */
  navigate?: (href: string) => void;
  /** Puts the reply on the clipboard. Replaced in tests. */
  copy?: (text: string) => Promise<void>;
  onInteractionStart?: () => void;
}

const defaultNavigate = (href: string) => window.location.assign(href);
const defaultCopy = (text: string) => navigator.clipboard.writeText(text);

/**
 * A reply to a chat read from WhatsApp on the Mac. Nothing is sent from here: a person's chat opens
 * in WhatsApp with the reply typed in, and for a group the reply is copied to paste. The user
 * presses Send in WhatsApp.
 */
export async function openWhatsAppReply(
  item: WhatsAppReplyBoxProps['item'],
  text: string,
  navigate: (href: string) => void,
  copy: (text: string) => Promise<void>
): Promise<'prefilled' | 'copied' | 'copy_failed' | null> {
  const target = whatsappReplyTarget(item.conversationKey, text);
  if (!target) return null;
  if (target.kind === 'prefilled') {
    navigate(target.href);
    toast.success('WhatsApp is open with your reply', {
      description: `Press Send in WhatsApp. ${BRAND.name} never sends it for you.`,
    });
    return 'prefilled';
  }
  try {
    await copy(text);
  } catch {
    toast.error('Could not copy', { description: 'Select the reply, copy it by hand, then open WhatsApp.' });
    return 'copy_failed';
  }
  navigate(target.href);
  toast.success('Reply copied', { description: `Open ${item.contact} in WhatsApp, paste it and press Send.` });
  return 'copied';
}

export function WhatsAppReplyBox({
  item,
  navigate = defaultNavigate,
  copy = defaultCopy,
  onInteractionStart,
}: WhatsAppReplyBoxProps) {
  const [text, setText] = useState('');
  const target = whatsappReplyTarget(item.conversationKey, '');
  if (!target) return null;
  return (
    <div data-whatsapp-reply={target.kind} className="space-y-1.5">
      <InputMessage
        value={text}
        onValueChange={setText}
        onSend={(value) => void openWhatsAppReply(item, value, navigate, copy)}
        minRows={1}
        maxRows={6}
        sendLabel="Open in WhatsApp"
        placeholder={`Reply to ${item.contact}`}
        textareaProps={{ 'aria-label': `Reply to ${item.contact} in WhatsApp`, onFocus: onInteractionStart }}
      />
      <p className="px-1 text-[12px] leading-[17px] text-[var(--ink-tertiary)]">
        {target.kind === 'prefilled'
          ? 'Opens WhatsApp with your reply typed in. You press Send.'
          : 'WhatsApp cannot fill in a group reply, so this copies it and opens WhatsApp. Paste it into the chat and press Send.'}
      </p>
    </div>
  );
}
