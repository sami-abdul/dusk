import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { requestParts } from '@dusk/shared/card-requests';
import { InlineMediaSkeleton } from '@/components/LoadingSkeleton';
import type { ChatMessage } from '@/components/chat/grouping';
import { RichContent } from '@/components/rich/RichContent';

/** What an agent got with the person's words, such as the tasks of the card. It opens on a press. */
export function AlongWithWords({ message: { id, along }, load }: { message: ChatMessage; load?: (id: string) => Promise<string> }) {
  const [full, setFull] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (!along || (!along.text && !along.cut)) return null;
  const read = () => {
    if (!along.cut || full !== null || !load) return;
    setFailed(false);
    load(id).then((text) => setFull(requestParts(text)?.rest ?? text), () => setFailed(true));
  };
  const text = full ?? along.text;
  return (
    <details data-along-with-words className="group mt-1.5" onToggle={(event) => event.currentTarget.open && read()}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-[11.5px] leading-[16px] text-[var(--ink-tertiary)] outline-none hover:text-[var(--ink-secondary)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-coarse:min-h-9 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={12} aria-hidden className="shrink-0 group-open:rotate-90 motion-safe:transition-transform" />
        What else the agent got
      </summary>
      <div className="mt-1.5 max-h-80 overflow-y-auto border-t border-[var(--hairline)] pt-2">
        {text ? <RichContent content={text} /> : !failed && <InlineMediaSkeleton variant="message" label="Loading what the agent got" />}
        {failed && <p className="text-[11.5px] text-[var(--ink-tertiary)]">Could not load all of it.</p>}
      </div>
    </details>
  );
}
