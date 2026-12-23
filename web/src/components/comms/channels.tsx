import { Hash, Mail, MessageCircle, MessageSquare, Phone, type LucideIcon } from 'lucide-react';
import { Logo } from '@/components/logos/Logo';
import type { LogoId } from '@/components/logos/marks';
import type { IconComponent } from '@/lib/icon-context';
import { normalizeChannelGroup, type CommsChannelGroup } from '@/lib/comms-people';

const ICONS: Record<CommsChannelGroup, LucideIcon> = {
  WhatsApp: MessageCircle,
  Missive: MessageSquare,
  Email: Mail,
  Slack: Hash,
  Calls: Phone,
  Other: MessageSquare,
};

/** A quiet icon for the kind of channel, where its name does not stand beside it. */
export const channelIcon = (channel: string): LucideIcon => ICONS[normalizeChannelGroup(channel)];

/** The channels that are a tool, by name. "Email" is none. */
const TOOLS: ReadonlyMap<string, LogoId> = new Map<string, LogoId>(
  (['whatsapp', 'slack', 'missive', 'outlook', 'gmail'] as const).map((id) => [id, id])
);

const logos = new Map<LogoId, IconComponent>();

/** What stands before a channel's name: the logo of the tool it names, or else the icon of its kind. */
export function channelMark(channel: string): IconComponent {
  const id = TOOLS.get(channel.trim().toLowerCase());
  if (!id) return channelIcon(channel);
  let mark = logos.get(id);
  if (!mark) logos.set(id, (mark = function ChannelLogo({ size = 16, className }) {
    return <Logo id={id} size={size} className={className} />;
  }));
  return mark;
}
