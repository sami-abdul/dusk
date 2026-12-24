import { useState } from 'react';
import { Mic, Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InputMessage } from '@/components/ui/input-message';

/** Tells the agent what to change in what it finished. */
export function ChangeField({ onSend }: { onSend: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <InputMessage
      data-composer-input
      value={text}
      onValueChange={setText}
      onSend={() => onSend(text)}
      placeholder="Say what to change"
      minRows={1}
      maxRows={6}
      sendLabel="Send to the agent"
      textareaProps={{ 'aria-label': 'Say what to change' }}
      leftSlot={() => (
        <span className="flex min-w-0 items-center gap-1">
          <Button type="button" size="icon-compact" variant="ghost" aria-label="Attach files"><Paperclip /></Button>
          <Button type="button" size="icon-compact" variant="ghost" aria-label="Record a voice note"><Mic /></Button>
        </span>
      )}
    />
  );
}
