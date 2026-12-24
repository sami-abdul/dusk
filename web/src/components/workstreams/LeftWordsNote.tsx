import { Button } from '@/components/comms/controls';
import { copyWords, LeftNotice } from '@/components/comms/LeftTextNotice';
import { leftWords } from '@/lib/workstreams-words';
import type { LeftWords } from './useWordsBack';

/** What the person wrote about something finished and nobody has. Its box is gone, so it waits here until it is copied or dropped. */
export function LeftWordsNote({ left, onDrop, className }: { left: LeftWords; onDrop: (cardId: string) => void; className?: string }) {
  const { cardId, text, files, sent } = left;
  const withFiles = files.length > 0 && `${files.length === 1 ? 'File' : 'Files'}: ${files.join(', ')}`;
  return (
    <LeftNotice label="Words that were not sent" why={leftWords(left)} text={[text, withFiles].filter(Boolean).join('\n\n')} unsure={sent === 'maybe'} data-work-left={sent} className={className}>
      {text && <Button type="button" variant="secondary" onClick={() => void copyWords(text)}>Copy it</Button>}
      <Button type="button" variant="ghost" onClick={() => onDrop(cardId)}>Drop it</Button>
    </LeftNotice>
  );
}
