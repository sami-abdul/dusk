import { useEffect } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { FoundWorkstream, WorkstreamsAnswer } from '@/lib/types';

export interface WorkJump {
  /** One that was picked in another place, such as the search of the whole app. */
  jump?: { id: string } | null;
  /** Lets go of it, so that it happens once. */
  onJumped?: () => void;
}

/** Goes to a workstream that was picked in another place. */
export function useWorkJump(
  { answer, reading }: { answer: WorkstreamsAnswer; reading: boolean }, { jump, onJumped }: WorkJump, goTo: (to: FoundWorkstream) => void,
): void {
  const to = jump ? answer.workstreams.find(({ id }) => id === jump.id) : undefined;
  useEffect(() => {
    // The list here can be from before it was found, and is being read again then
    if (!jump || (!to && reading)) return;
    onJumped?.();
    if (to) goTo(to);
    else toast('This workstream is not in your list');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, to, reading]);
}
