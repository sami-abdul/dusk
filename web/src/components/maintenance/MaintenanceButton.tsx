import type { ComponentProps } from 'react';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { useFinger } from '@/hooks/useMediaQuery';
import { toggleChat, useMaintenanceChat } from '@/lib/maintenance-chat';
import { AGENT } from './maintenance-words';

/** Opens the chat with the maintenance agent, in the sidebar and at the top of a phone. A dot says that an answer came. */
export function MaintenanceButton(props: Omit<ComponentProps<typeof Button>, 'onClick' | 'children' | 'size'>) {
  const open = useMaintenanceChat((chat) => chat.open);
  const news = useMaintenanceChat((chat) => chat.news);
  const touch = useFinger();
  return (
    <Tooltip content={AGENT} shortcut={touch ? undefined : 'T'}>
      <Button
        {...props}
        type="button"
        size="icon-compact"
        active={open}
        aria-label={news ? `${AGENT}, a new answer` : AGENT}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-maintenance-button
        onClick={toggleChat}
      >
        <MessageCircle />
        {news && <span aria-hidden data-maintenance-news className="absolute -top-px -right-px size-2 rounded-full bg-[var(--brand)] ring-2 ring-[var(--canvas)]" />}
      </Button>
    </Tooltip>
  );
}
