import { inOneDirection } from '@dusk/shared/t3-sign-ins';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bot, Check, ChevronRight, CircleAlert, Loader2, RotateCcw, Undo2, X, type LucideIcon } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { InlineMarkdown } from '@/components/MarkdownText';
import { AsWritten, RichContent } from '@/components/rich/RichContent';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { failedWords } from '@/lib/access-api';
import { sayAbout, undoChanges, useMaintenanceChat } from '@/lib/maintenance-chat';
import { useOpenInT3 } from '@/lib/open-in-t3';
import type { MaintenanceAgent, MaintenanceAnswer, MaintenanceChange, MaintenanceDoor } from '@/lib/types';
import { cn } from '@/lib/utils';
import { AGENT_STATE, changeWords } from './maintenance-words';

/** After this long the ring says that it can take a while. */
const SLOW_MS = 12_000;

/** While the plan reads. Nothing else moves in the chat meanwhile. */
export function Reading({ since, waits }: { since: string; waits: boolean }) {
  const [slow, setSlow] = useState(() => Date.now() - Date.parse(since) > SLOW_MS);
  useEffect(() => {
    if (slow) return;
    const timer = setTimeout(() => setSlow(true), Math.max(0, SLOW_MS - (Date.now() - Date.parse(since))));
    return () => clearTimeout(timer);
  }, [slow, since]);
  return (
    <span role="status" data-maintenance-reading className="flex items-center gap-2 text-[13px] leading-[20px] text-[var(--ink-secondary)]">
      <Loader2 className="size-3.5 shrink-0 text-[var(--brand-ink)] motion-safe:animate-spin" aria-hidden />
      {waits ? 'Comes after the one above' : slow ? 'Reading, this can take a minute' : 'Reading'}
    </span>
  );
}

/** How a line shows what became of it. A word at its end says it too, where there is no Undo. */
const CHANGE_LOOK: Record<MaintenanceChange['state'], { icon: LucideIcon; plate: string; end: string | null }> = {
  done: { icon: Check, plate: 'bg-[var(--ok-soft)] text-[var(--ok-ink)]', end: null },
  kept: { icon: Check, plate: 'bg-[var(--ok-soft)] text-[var(--ok-ink)]', end: null },
  undone: { icon: Undo2, plate: 'bg-[var(--hover)] text-[var(--ink-tertiary)]', end: 'Taken back' },
  refused: { icon: X, plate: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]', end: 'Not done' },
};

/** Undo goes away with its press. Then the line has the focus, and says what became of it. */
const FOCUS = 'rounded-[6px] outline-none focus-visible:outline-2 focus-visible:outline-[var(--brand)]';

function ChangeLine({ change, busy, onUndo, onOpen }: { change: MaintenanceChange; busy: boolean; onUndo: () => void; onOpen: (to: MaintenanceDoor) => void }) {
  const line = useRef<HTMLLIElement>(null);
  const { state, why, to } = change;
  const { icon: Icon, plate, end } = CHANGE_LOOK[state];
  const head = changeWords({ ...change, name: null });
  const text = change.name ? <>{head}: <InlineMarkdown plainLinks text={change.name} /></> : head;
  return (
    <li ref={line} tabIndex={-1} data-maintenance-change={state} className={cn('flex items-start gap-2 py-1 pointer-coarse:py-3', FOCUS)}>
      <span className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full', plate)}>
        <Icon className="size-2.5" strokeWidth={3} aria-hidden />
      </span>
      <span className="min-w-0 flex-1 text-[13px] leading-[20px] [overflow-wrap:anywhere]">
        {to && state !== 'undone' ? (
          <button type="button" className="relative cursor-pointer rounded-[5px] text-left text-[var(--ink)] underline-offset-2 outline-none after:absolute after:-inset-x-1 after:-inset-y-1 hover:underline focus-visible:outline-2 focus-visible:outline-[var(--brand)]" onClick={() => onOpen(to)}>{text}</button>
        ) : <span className={state === 'undone' ? 'text-[var(--ink-tertiary)] line-through' : 'text-[var(--ink)]'}>{text}</span>}
        {why && <span className="block text-[12px] leading-[17px] text-[var(--ink-secondary)]">{why}</span>}
      </span>
      {state === 'done' && (
        <Button
          type="button"
          size="compact"
          variant="ghost"
          loading={busy}
          data-maintenance-undo
          className="-my-1 -mr-1.5 shrink-0 px-2 text-[var(--brand-ink)] pointer-coarse:-my-3"
          onClick={() => {
            line.current?.focus({ preventScroll: true });
            onUndo();
          }}
        >
          Undo
        </Button>
      )}
      {end && <span className={cn('shrink-0 text-[12px] leading-[20px]', state === 'refused' ? 'text-[var(--u-high-ink)]' : 'text-[var(--ink-tertiary)]')}>{end}</span>}
    </li>
  );
}

/** What was done, line by line, each with a way to take it back, and all of them together. */
function Changes({ answer, onOpen }: { answer: MaintenanceAnswer; onOpen: (to: MaintenanceDoor) => void }) {
  const lines = useRef<HTMLUListElement>(null);
  const [busy, setBusy] = useState<readonly string[]>([]);
  const left = answer.done.filter(({ state }) => state === 'done').map(({ id }) => id);
  const undo = async (ids: string[]) => {
    setBusy((now) => [...now, ...ids]);
    try {
      await undoChanges(answer.id, ids);
    } catch (err) {
      toast.error('Not taken back', { description: failedWords(err) });
    } finally {
      setBusy((now) => now.filter((id) => !ids.includes(id)));
    }
  };
  return (
    <div data-maintenance-done={answer.done.length}>
      <ul ref={lines} tabIndex={-1} className={FOCUS}>
        {answer.done.map((change) => <ChangeLine key={change.id} change={change} busy={busy.includes(change.id)} onUndo={() => void undo([change.id])} onOpen={onOpen} />)}
      </ul>
      {left.length > 1 && (
        <Button
          type="button"
          size="compact"
          variant="tertiary"
          leadingIcon={RotateCcw}
          disabled={busy.length > 0}
          data-maintenance-undo-all={left.length}
          className="mt-1.5 mb-1"
          onClick={() => {
            lines.current?.focus({ preventScroll: true });
            void undo(left);
          }}
        >
          {left.length === 2 ? 'Undo both' : `Undo all ${left.length}`}
        </Button>
      )}
    </div>
  );
}

/** What an agent would get, as plain words. Marks stand there as they were written, so that nothing in it is hidden or left out. */
function Task({ text }: { text: string }) {
  return (
    <section aria-label="Task for the agent" data-maintenance-task className="min-w-0 rounded-xl border border-[var(--hairline)] bg-[var(--surface)] px-3 py-2">
      <p aria-hidden className="mb-0.5 text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">Task for the agent</p>
      {/* The font draws some signs in a row, such as those that end a comment, as an arrow */}
      <div className="typeset ci-prose min-w-0 [font-variant-ligatures:none]"><AsWritten text={inOneDirection(text)} /></div>
    </section>
  );
}

/** A question back. One press answers it. */
function Question({ answer }: { answer: MaintenanceAnswer }) {
  const { options, picked, open } = answer.question!;
  // One that was refused, or did not get through and was taken away again, can be pressed once more
  const onItsWay = useMaintenanceChat(({ unsent }) => unsent.find(({ picks, stopped }) => picks?.answer === answer.id && !stopped)?.picks?.option);
  const chosen = picked ?? onItsWay ?? null;
  const over = !open || chosen !== null;
  return (
    <div role="group" aria-label="Answers" data-maintenance-question={over ? 'answered' : 'open'} className="flex flex-wrap gap-1.5">
      {options.map(({ id, label, hint }) => (
        <Button
          key={id}
          type="button"
          size="compact"
          variant={chosen === id ? 'primary' : 'tertiary'}
          aria-pressed={chosen === id}
          disabled={over && chosen !== id}
          data-maintenance-option={id}
          className={cn('h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal [overflow-wrap:anywhere]', over && 'pointer-events-none')}
          onClick={() => {
            if (!over) sayAbout(label, null, { answer: answer.id, option: id });
          }}
        >
          {label}
          {hint && <span className={cn('ml-1 font-normal', chosen === id ? 'opacity-70' : 'text-[var(--ink-tertiary)]')}>{hint}</span>}
        </Button>
      ))}
    </div>
  );
}

/** An agent that was started, with how it stands. A press leads to its card, and to T3 until it has one. */
function AgentLine({ agent: { title, state, cardId, threadLink }, onOpen }: { agent: MaintenanceAgent; onOpen: (to: MaintenanceDoor) => void }) {
  const { label, tone } = AGENT_STATE[state];
  const { link } = useOpenInT3()(cardId ? null : threadLink);
  const look = 'relative flex w-full items-center gap-2.5 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 py-2 text-left outline-none';
  const press = 'cursor-pointer transition-colors hover:border-[var(--brand)]/45 focus-visible:outline-2 focus-visible:outline-[var(--brand)]';
  const body = (
    <>
      <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"><Bot className="size-4" strokeWidth={1.8} aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="mb-0.5 flex items-center justify-between gap-2">
          <span className="truncate text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">Agent in T3</span>
          <ToneBadge tone={tone} className="shrink-0" icon={state === 'starting' || state === 'working' ? <Loader2 className="size-2.5 motion-safe:animate-spin" aria-hidden /> : undefined}>{label}</ToneBadge>
        </span>
        <span className="line-clamp-3 text-[13px] leading-[18px] text-[var(--ink)] [overflow-wrap:anywhere]">{title}</span>
      </span>
      {cardId ? <ChevronRight className="-mr-0.5 size-4 shrink-0 text-[var(--ink-tertiary)]" aria-hidden /> : link && <ArrowUpRight className="-mr-0.5 size-4 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />}
    </>
  );
  if (cardId) return <button type="button" data-maintenance-agent={state} className={cn(look, press)} onClick={() => onOpen({ kind: 'card', id: cardId })}>{body}</button>;
  if (link) return <a {...link} data-maintenance-agent={state} className={cn(look, press)}>{body}</a>;
  return <div data-maintenance-agent={state} className={look}>{body}</div>;
}

/** An answer of the agent: its words, and under them what was done, what it asks and what it started. */
export function Answer({ answer, onOpen, onAskAgain }: { answer: MaintenanceAnswer; onOpen: (to: MaintenanceDoor) => void; onAskAgain: (() => void) | null }) {
  const { state, text, task, done, question, agents, opens, at } = answer;
  const reads = state === 'reading' || state === 'waits';
  const failed = state === 'failed';
  return (
    <div data-maintenance-answer={state} className="flex flex-col gap-2">
      {text && (failed ? (
        <p role="alert" className="flex items-start gap-2 text-[13px] leading-[20px] text-[var(--ink)]">
          <CircleAlert className="mt-[3px] size-3.5 shrink-0 text-[var(--u-high-ink)]" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
        </p>
      ) : <RichContent content={text} />)}
      {done.length > 0 && <Changes answer={answer} onOpen={onOpen} />}
      {agents.map((agent) => <AgentLine key={agent.id} agent={agent} onOpen={onOpen} />)}
      {task && <Task text={task} />}
      {question && <Question answer={answer} />}
      {opens.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {opens.map(({ label, to }) => <Button key={`${to.kind}:${to.id}:${label}`} type="button" size="compact" variant="tertiary" trailingIcon={ChevronRight} onClick={() => onOpen(to)}>{label}</Button>)}
        </div>
      )}
      {state === 'stopped' && <p className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">{answer.agents.length || done.some(({ state: how }) => how !== 'refused') ? 'You stopped it here.' : 'You stopped it. Nothing was changed.'}</p>}
      {failed && onAskAgain && <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCcw} data-maintenance-again className="self-start" onClick={onAskAgain}>Ask again</Button>}
      {reads && <Reading since={at} waits={state === 'waits'} />}
    </div>
  );
}
