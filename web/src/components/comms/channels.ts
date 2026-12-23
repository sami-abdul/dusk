import { Hash, Mail, MessageCircle, MessageSquare, Phone, type LucideIcon } from 'lucide-react';
import { normalizeChannelGroup, type CommsChannelGroup } from '@/lib/comms-people';

const ICONS: Record<CommsChannelGroup, LucideIcon> = {
  WhatsApp: MessageCircle,
  Missive: MessageSquare,
  Email: Mail,
  Slack: Hash,
  Calls: Phone,
  Other: MessageSquare,
};

export const channelIcon = (channel: string): LucideIcon => ICONS[normalizeChannelGroup(channel)];

/** How a channel reads inside "by …": "by email", "by WhatsApp". */
export function channelWord(channel: string): string {
  return channel.trim().toLowerCase() === 'email' ? 'email' : channel.trim();
}
