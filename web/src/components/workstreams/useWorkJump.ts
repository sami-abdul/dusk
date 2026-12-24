import { useEffect, useRef } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { FoundWorkstream, WorkstreamsAnswer } from '@/lib/types';
import { shownWork } from '@/lib/workstreams-list';
import type { FoundWork } from './useFoundWork';

export interface WorkJump {
  /** One that was picked in another place, such as the search of the whole app. */
  jump?: { id: string } | null;
  /** Lets go of it, so that it happens once. */
  onJumped?: () => void;
}

/** Goes to a workstream that was picked in another place. */
export function useWorkJump(
  { answer, reading, failed, again }: Pick<FoundWork, 'reading' | 'failed' | 'again'> & { answer: WorkstreamsAnswer }, { jump, onJumped }: WorkJump, goTo: (to: FoundWorkstream) => void,
): void {
  const to = jump ? shownWork(answer).rows.find(({ id }) => id === jump.id) : undefined;
  /** Where the list at hand had it. */
  const went = useRef<{ jump: WorkJump['jump']; groupId: string } | null>(null);
  /** The one for which the list was read anew. */
  const read = useRef<WorkJump['jump']>(null);
  useEffect(() => {
    if (!jump) return;
    if (to && (went.current?.jump !== jump || went.current.groupId !== to.groupId)) {
      went.current = { jump, groupId: to.groupId };
      goTo(to);
    }
    // The list at hand can be from before it was found, moved or shown again
    if (reading || (!to && !failed && read.current !== jump)) {
      // This window can have missed that, so the list is asked for once more before anything is called gone
      if (!reading) again();
      read.current = jump;
      return;
    }
    onJumped?.();
    if (to) return;
    if (failed) toast.error('This workstream could not be opened', { description: 'Your list could not be read.' });
    else toast('This workstream is not in your list');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, to, reading]);
}
