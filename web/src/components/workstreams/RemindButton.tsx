import { useState, type MouseEvent } from 'react';
import { PenLine } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { toast } from '@/components/liquid-glass/glass-toast';
import { errorWords } from '@/lib/comms-words';
import { writeReminder } from '@/lib/found-workstreams-api';
import type { WorkstreamWait } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface RemindButtonProps {
  /** The ID of the workstream that waits. */
  workstream: string;
  wait: Pick<WorkstreamWait, 'about' | 'on'>;
  /** Opens a conversation in Comms. There the person reads the draft, changes it, and sends it. */
  onOpen: (conversation: string) => void;
  /** The sign alone, at the end of a line that says already who it waits on. */
  small?: boolean;
  className?: string;
}

/** Has the draft of a reminder written to somebody the work waits on, and goes to it. Nothing is sent. */
export function RemindButton({ workstream, wait: { about, on }, onOpen, small = false, className }: RemindButtonProps) {
  const [writing, setWriting] = useState(false);
  if (!about || on === 'you') return null;
  const write = async (event: MouseEvent) => {
    // The line that it stands in leads somewhere else
    event.stopPropagation();
    setWriting(true);
    try {
      onOpen((await writeReminder(workstream, { about, to: on })).conversation);
    } catch (error) {
      toast.error('The reminder could not be written', { description: errorWords(error) });
    }
    setWriting(false);
  };
  const what = `Write a reminder to ${on}`;
  const button = { type: 'button', variant: 'ghost', loading: writing, 'aria-label': what, 'data-work-remind': on, onClick: (event: MouseEvent) => void write(event) } as const;
  return small
    ? <Button {...button} size="icon-compact" title={what} className={cn('relative z-10', className)}><PenLine /></Button>
    : <Button {...button} leadingIcon={PenLine} className={cn('relative z-10', className)}>Write a reminder</Button>;
}
