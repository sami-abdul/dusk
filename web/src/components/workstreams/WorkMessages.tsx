import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { channelMark } from '@/components/comms/channels';
import { Button } from '@/components/comms/controls';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import { changeWorkMessage, readWorkMessages } from '@/lib/found-workstreams-api';
import { subscribeWorkstreamsFound } from '@/lib/live-events';
import type { WorkBuild, WorkMessage, WorkMessagesAnswer } from '@/lib/types';
import { forBuild, headingsOf, reasonWords, saidBy, saidWhere, waitsOnWords, type Heading } from '@/lib/work-messages';
import { PanelFailed } from './PanelFailed';
import { RemindButton } from './RemindButton';

interface Log {
  workstream: string;
  nowMs: number;
  onOpen: (id: string) => void;
  headings: Heading[];
  failed: boolean;
  refresh: () => void;
}

const CurrentLog = createContext<Log | null>(null);

/** The open panel alone reads the log. A delayed answer belongs only to the panel that requested it. */
export function WorkLog({ workstream, nowMs, onOpen, children }: Pick<Log, 'workstream' | 'nowMs'> & { onOpen?: Log['onOpen']; children: ReactNode }) {
  const [answer, setAnswer] = useState<WorkMessagesAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    void readWorkMessages(workstream, signal).then((read) => {
      if (signal.aborted) return;
      setAnswer(read);
      setFailed(false);
    }, () => {
      if (signal.aborted) return;
      setAnswer(null);
      setFailed(true);
    });
  }, [workstream]);
  useEffect(() => {
    if (!onOpen) return;
    refresh();
    const stop = subscribeWorkstreamsFound(refresh);
    return () => {
      request.current?.abort();
      stop();
    };
  }, [onOpen, refresh]);
  const headings = useMemo(() => answer ? headingsOf(answer) : [], [answer]);
  return <CurrentLog.Provider value={onOpen ? { workstream, nowMs, onOpen, headings, refresh, failed } : null}>{children}</CurrentLog.Provider>;
}

function Message({ message, log }: { message: WorkMessage; log: Log }) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { id, channel, conversation, at, link, text } = message;
  const Mark = channelMark(channel);
  const decide = async (choice: 'confirmed' | 'not_about_it') => {
    setSaving(true);
    try {
      await changeWorkMessage(id, { link: choice });
      log.refresh();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <li data-said={id} data-link={link} className="flex items-start gap-2 py-1.5">
      <Mark size={14} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          {conversation
            ? <button type="button" title="Open in Comms" className="truncate font-medium hover:underline" onClick={() => log.onOpen(conversation)}>{saidBy(message)}</button>
            : <span className="truncate font-medium">{saidBy(message)}</span>}
          <time className="text-[var(--ink-muted)]" title={fullMoment(at)} dateTime={at}>{saidWhere(message, log.nowMs)}</time>
        </div>
        <p className="break-words text-[var(--ink-secondary)]">{text}</p>
        <p className="mt-0.5 text-[11.5px] text-[var(--ink-muted)]">{reasonWords(message)}</p>
        {link === 'proposed' && (
          <div className="mt-1 flex flex-wrap gap-1">
            <Button variant="secondary" data-said-yes disabled={saving} onClick={() => void decide('confirmed')}>Yes, about this</Button>
            <Button variant="ghost" data-said-no disabled={saving} onClick={() => void decide('not_about_it')}>Not about this</Button>
            {failed && <p role="status">Could not save your answer. Try again.</p>}
          </div>
        )}
      </div>
    </li>
  );
}

// About collects sibling pulls under one task. Show a message naming several of them once.
// Each proposed link still needs its own answer.
function historyOf(messages: WorkMessage[]) {
  const seen = new Set<string>();
  return messages.filter(({ link, conversation, channel, person, direction, at, text }) => {
    if (link !== 'certain') return true;
    const key = JSON.stringify([conversation, channel, person, direction, at, text]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function Conversation({ log, heading, label }: { log: Log; heading: Heading; label?: boolean }) {
  const { matter } = heading;
  const said = label ? historyOf(heading.said) : heading.said;
  const [all, setAll] = useState(false);
  const href = safeHttpUrl(matter.url);
  const name = [matter.ref, matter.title].filter(Boolean).join(' · ');
  return (
    <section data-said-about={matter.abouts.join(' ')} className="relative mt-2 border-t border-[var(--hairline)] pt-1 text-[12px] leading-[17px] text-[var(--ink)]">
      {label && <h4 className="pt-1 font-medium">{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="hover:underline">{name}</a> : name}</h4>}
      {!all && said.length > 3 && <button type="button" className="py-1 text-[var(--ink-muted)] hover:underline" onClick={() => setAll(true)}>Show {said.length - 3} earlier</button>}
      <ul>{(all ? said : said.slice(-3)).map((message) => <Message key={message.id} log={log} message={message} />)}</ul>
      {matter.waits.map((wait) => (
        <div key={`${wait.about}:${wait.on}`} className="flex flex-wrap items-center justify-between gap-1 text-[var(--ink-secondary)]">
          {label && <span>{matter.waits.length > 1 && wait.ref && `${wait.ref} · `}{waitsOnWords(wait, log.nowMs)}</span>}
          <RemindButton workstream={log.workstream} wait={wait} onOpen={log.onOpen} />
        </div>
      ))}
    </section>
  );
}

/** Under a build, show its messages and the ones about its task. */
export function MessagesFor({ build }: { build: WorkBuild }) {
  const log = useContext(CurrentLog);
  if (!log) return null;
  return forBuild(log.headings, build).map((heading) => (
    <Conversation key={heading.matter.abouts[0]} heading={heading} log={log} />
  ));
}

/** In About, the history stays under the task or build after the wait is over. */
export function MessageHistory() {
  const log = useContext(CurrentLog);
  if (!log) return null;
  if (log.failed) return <PanelFailed onRetry={log.refresh}>Could not read the messages.</PanelFailed>;
  if (!log.headings.length) return null;
  return (
    <section className="px-2 pt-4">
      <h3 className="text-[12px] font-semibold">Messages</h3>
      {log.headings.map((heading) => <Conversation key={heading.matter.abouts[0]} heading={heading} log={log} label />)}
    </section>
  );
}
