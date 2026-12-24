import { useEffect, useRef } from 'react';
import { toast } from '@/components/liquid-glass/glass-toast';
import type { FoundWorkstream, WorkGroup, WorkstreamsAnswer } from '@/lib/types';
import { shownWork } from '@/lib/workstreams-list';
import type { FoundWork } from './useFoundWork';

export interface WorkJump {
  /** One that was picked in another place, such as the search of the whole app: a workstream, or a group. */
  jump?: { id: string; kind?: 'group' } | null;
  /** Lets go of it, so that it happens once. */
  onJumped?: () => void;
}

export const groupIdOf = (to: FoundWorkstream | WorkGroup): string => ('groupId' in to ? to.groupId : to.id);

/** Goes to a workstream or a group that was picked in another place. */
export function useWorkJump(
  { answer, reading, failed, again }: Pick<FoundWork, 'reading' | 'failed' | 'again'> & { answer: WorkstreamsAnswer }, { jump, onJumped }: WorkJump, goTo: (to: FoundWorkstream | WorkGroup) => void,
): void {
  const what = jump?.kind ?? 'workstream';
  const shown = jump ? shownWork(answer) : null;
  const list: readonly (FoundWorkstream | WorkGroup)[] = (what === 'group' ? shown?.groups : shown?.rows) ?? [];
  const to = list.find(({ id }) => id === jump?.id);
  /** Where the list at hand had it. */
  const went = useRef<{ jump: WorkJump['jump']; groupId: string } | null>(null);
  /** The one for which the list was read anew. */
  const read = useRef<WorkJump['jump']>(null);
  useEffect(() => {
    if (!jump) return;
    if (to && (went.current?.jump !== jump || went.current.groupId !== groupIdOf(to))) {
      went.current = { jump, groupId: groupIdOf(to) };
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
    if (failed) toast.error(`This ${what} could not be opened`, { description: 'Your list could not be read.' });
    else toast(`This ${what} is not in your list`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, to, reading]);
}
