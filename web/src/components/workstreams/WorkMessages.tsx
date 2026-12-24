import { useEffect, useState } from 'react';
import { channelMark } from '@/components/comms/channels';
import { fullMoment, momentWords } from '@/lib/comms-words';
import { readWorkMessages } from '@/lib/found-workstreams-api';
import type { WorkMessage } from '@/lib/types';
import { FirstFew } from './WorkItems';

const FEW_MESSAGES = 3;

/** What was written about the matters of a workstream. Undefined until it is read. */
export function useWorkMessages(id: string | undefined): readonly WorkMessage[] | undefined {
  const [kept, keep] = useState<{ id: string; messages: readonly WorkMessage[] }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    readWorkMessages(id, controller.signal).then(({ messages }) => keep({ id, messages }), () => {});
    return () => controller.abort();
  }, [id]);
  return kept?.id === id ? kept?.messages : undefined;
}

/** What was written about one matter, the newest first. */
export function WorkMessages({ messages, nowMs }: { messages: readonly WorkMessage[]; nowMs: number }) {
  if (messages.length === 0) return null;
  return (
    <div className="work-messages">
      <FirstFew of={messages} few={FEW_MESSAGES}>
        {(shown) => (
          <ol>
            {shown.map(({ id, channel, direction, person, text, at, why }) => {
              const Mark = channelMark(channel);
              return (
                <li key={id} data-work-message={direction} title={why}>
                  <Mark size={13} className="work-fact-mark" />
                  <p>
                    <span>{direction === 'out' ? `You to ${person}` : person}</span>
                    <time dateTime={at} title={fullMoment(at)}>{`${channel}, ${momentWords(at, nowMs)}`}</time>
                    <q>{text}</q>
                  </p>
                </li>
              );
            })}
          </ol>
        )}
      </FirstFew>
    </div>
  );
}
