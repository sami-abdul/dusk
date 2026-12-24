import { Button } from '@/components/comms/controls';
import { copyWords, LeftNotice } from '@/components/comms/LeftTextNotice';
import { leftWords } from '@/lib/workstreams-words';
import type { LeftWords } from './useWordsBack';

/** What the person wrote about something finished and nobody has. Its box is gone, so it waits here until it is copied or dropped. */
export function LeftWordsNote({ left, onDrop, className }: { left: LeftWords; onDrop: () => void; className?: string }) {
  return (
    <LeftNotice label="Words that were not sent" why={leftWords(left)} text={left.text} unsure={left.sent === 'maybe'} data-work-left={left.sent} className={className}>
      <Button type="button" variant="secondary" onClick={() => void copyWords(left.text)}>Copy it</Button>
      <Button type="button" variant="ghost" onClick={onDrop}>Drop it</Button>
    </LeftNotice>
  );
}
