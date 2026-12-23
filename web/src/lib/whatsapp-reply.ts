import { BRAND } from '@dusk/shared';
import { whatsappReplyTarget } from '@dusk/shared/whatsapp';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { CommsItem } from './types';

/**
 * A reply to a chat read from WhatsApp on the Mac. Nothing is sent from here: a person's chat opens
 * in WhatsApp with the reply typed in, and for a group the reply is copied to paste. The user
 * presses Send in WhatsApp.
 */
export async function openWhatsAppReply(
  item: Pick<CommsItem, 'conversationKey' | 'contact'>,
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
