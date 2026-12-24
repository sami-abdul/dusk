import { useEffect, useMemo, useState } from 'react';
import { channelMark } from '@/components/comms/channels';
import { Button } from '@/components/comms/controls';
import { fullMoment, momentWords } from '@/lib/comms-words';
import { readWorkMessages } from '@/lib/found-workstreams-api';
import type { FoundWorkstreamDetail, WorkMessage } from '@/lib/types';

const FEW_MESSAGES = 2;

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

/** What was written about one matter, as it was written: a question stands above its answer. */
function About({ title, number, messages, nowMs }: { title: string; number: number | undefined; messages: readonly WorkMessage[]; nowMs: number }) {
  const [all, setAll] = useState(false);
  const earlier = all ? 0 : Math.max(0, messages.length - FEW_MESSAGES);
  return (
    <section className="pt-3">
      <h3 className="flex items-baseline justify-between gap-2 px-2 text-[13px] leading-[18px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
        <span className="min-w-0 truncate">{title}</span>
        {number && <span className="shrink-0 text-[11.5px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 400' }}>{`#${number}`}</span>}
      </h3>
      {earlier > 0 && <Button type="button" variant="ghost" className="-ml-1 max-md:-ml-2 pointer-coarse:-ml-2" onClick={() => setAll(true)}>{`${earlier} earlier`}</Button>}
      <ol className="work-messages">
        {messages.slice(earlier).map(({ id, channel, direction, person, text, at, why }) => {
          const Mark = channelMark(channel);
          return (
            <li key={id} data-work-message={direction} title={why}>
              <Mark size={13} className="work-fact-mark" />
              <p>
                <span>{direction === 'out' ? `You to ${person}` : person}</span>
                <time dateTime={at} title={fullMoment(at)}>{momentWords(at, nowMs)}</time>
                <q>{text}</q>
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** What was written about each matter of a workstream, the one with the newest message first. */
export function WorkMessages({ messages, detail, nowMs }: { messages: readonly WorkMessage[]; detail: FoundWorkstreamDetail | undefined; nowMs: number }) {
  const matters = useMemo(() => [...new Set(messages.map(({ about }) => about))].map((about) => {
    const build = detail?.builds.find(({ id }) => id === about);
    const task = detail?.tasks.find(({ id }) => `task:${id}` === about);
    return { about, title: build?.title ?? task?.title ?? '', number: build?.pull?.number, messages: messages.filter((message) => message.about === about).reverse() };
  }), [messages, detail]);
  return <>{matters.map(({ about, ...matter }) => <About key={about} {...matter} nowMs={nowMs} />)}</>;
}
