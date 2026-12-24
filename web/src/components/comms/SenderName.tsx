import { useCallback } from 'react';
import { UserRound, UserRoundX } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { MenuContent } from '@/components/Menu';
import { DropdownTrigger } from '@/components/ui/dropdown';
import { commsApi } from '@/lib/comms-api';
import { errorWords } from '@/lib/comms-words';
import type { DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Menu, MenuItem, useFingers } from './controls';

/** Says whether a name is the operator's own. */
export type SayWhose = (name: string, mine: boolean) => void;

/** Keeps "This is me" and "This is not me" on the server, for every conversation, and offers the way back. */
export function useSayWhose(onChanged: (snapshot: DashboardSnapshot) => void): SayWhose {
  return useCallback((name, mine) => {
    const failed = (error: unknown) => void toast.error('Not kept', { description: errorWords(error) });
    const put = async (whose: boolean | null) => {
      const { before, snapshot } = await commsApi.sayWhose(name, whose);
      onChanged(snapshot);
      return before;
    };
    put(mine).then((before) => {
      toast(mine ? 'This is you' : 'This is not you', {
        description: `In every conversation, messages from ${name} now stand on the ${mine ? 'right' : 'left'}.`,
        action: { label: 'Undo', onAction: () => void put(before).catch(failed) },
      });
    }, failed);
  }, [onChanged]);
}

/** The name on a message. A press on it asks whether that is the operator. */
export function SenderName({ name, mine, onSay }: { name: string; mine: boolean; onSay: SayWhose }) {
  const fingers = useFingers();
  return (
    <Menu>
      <DropdownTrigger
        render={
          <button
            type="button"
            data-chat-sender
            data-whose={mine ? 'mine' : 'theirs'}
            className={cn(
              'relative flex min-w-0 rounded text-left text-[12px] leading-4 font-semibold text-[var(--ink-secondary)] outline-none',
              'decoration-[var(--hairline-strong)] underline-offset-2 hover:text-[var(--ink)] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--brand)] data-[popup-open]:text-[var(--ink)]',
              // The finger hits the space around it too
              fingers && "after:absolute after:-inset-x-2 after:-inset-y-3.5 after:content-['']"
            )}
          >
            <span className="truncate">{name}</span>
          </button>
        }
      />
      <MenuContent align="start" className="w-56" collisionPadding={12}>
        <MenuItem index={0} icon={mine ? UserRoundX : UserRound} label={mine ? 'This is not me' : 'This is me'} onSelect={() => onSay(name, !mine)} />
      </MenuContent>
    </Menu>
  );
}
