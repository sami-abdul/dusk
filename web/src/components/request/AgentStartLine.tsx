import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { ModelEffortPicker } from '@/components/composer/ModelEffortPicker';
import { usePlanRooms } from '@/components/composer/usePlanRooms';
import { cn } from '@/lib/utils';
import type { AgentStartChoice } from './useAgentStart';

const LINE = 'mb-1.5 px-1 text-[12px] leading-[18px] text-[var(--ink-secondary)]';

/** A choice inside a sentence, as wide as what is chosen. The phone brings its own list. */
function InlineSelect({ label, shown, value, onPick, children }: {
  label: string; shown: string; value: string; onPick: (value: string) => void; children: ReactNode;
}) {
  return (
    <span className="relative inline-flex h-6 max-w-[min(100%,220px)] min-w-0 items-center gap-1 rounded-full border border-[var(--hairline)] bg-[var(--surface)] px-2 text-[var(--ink)] transition-colors hover:border-[var(--hairline-strong)] has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-[var(--brand)] pointer-coarse:h-9 pointer-coarse:px-3">
      <span aria-hidden className="truncate">{shown}</span>
      <ChevronDown size={11} aria-hidden className="shrink-0 opacity-70" />
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onPick(event.target.value)}
        className="absolute inset-0 w-full cursor-pointer appearance-none text-[16px] opacity-0 pointer-coarse:-inset-y-1 pointer-coarse:h-11"
      >
        {children}
      </select>
    </span>
  );
}

/** Says above the reply box where the words start an agent, and lets the person change it. */
export function AgentStartLine({ at, files, onPickPlan }: { at: AgentStartChoice; files: boolean; onPickPlan?: () => void }) {
  const { places, place, project, isRead } = at;
  if (places.every(({ closed }) => closed)) {
    return (
      <p data-agent-start="none" className={LINE}>
        {places.length === 1 ? places[0].closed!.line : 'No connected computer can start an agent now.'}{' '}
        {isRead && 'You can still write when to show this again, or to close or hide it. '}
        <a className="text-brand-ink" href="?view=settings&tab=connections">Open Connections</a>
      </p>
    );
  }
  return (
    <div data-agent-start className={cn(LINE, 'flex flex-wrap items-center gap-x-1.5 gap-y-1')}>
      <span>{isRead ? 'If this needs an agent, it starts on' : 'Starts an agent on'}</span>
      {places.length > 1 || !place ? (
        <InlineSelect label="Computer" shown={place?.name ?? 'Pick a computer'} value={place?.id ?? ''} onPick={at.pickMachine}>
          {!place && <option value="" disabled>Pick a computer</option>}
          {places.map(({ id, name, closed }) => {
            const isFar = files && id !== place?.id;
            return <option key={id} value={id} disabled={closed !== null || isFar}>{closed ? `${name} · ${closed.state}` : isFar ? `${name} · Takes no files` : name}</option>;
          })}
        </InlineSelect>
      ) : <span className="min-w-0 truncate font-medium text-[var(--ink)]">{place.name}</span>}
      {place && !place.closed && (
        <>
          <span>in</span>
          {place.projects.length > 1 || !project ? (
            <InlineSelect label="Project" shown={project?.title ?? 'Pick a project'} value={project?.id ?? ''} onPick={at.pickProject}>
              {!project && <option value="" disabled>Pick a project</option>}
              {place.projects.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
            </InlineSelect>
          ) : <span className="min-w-0 truncate font-medium text-[var(--ink)]">{project.title}</span>}
        </>
      )}
      {place?.closed && <span className="basis-full text-[var(--u-high-ink)]">{place.closed.line}</span>}
      {!isRead && onPickPlan && (
        <span className="basis-full">
          It cannot put this card off, close it or hide it. <button type="button" className="text-brand-ink pointer-coarse:py-2" onClick={onPickPlan}>Pick a plan for tidying</button> to write that here too.
        </span>
      )}
    </div>
  );
}

/** The plan, the model and the effort that the agent gets, in the row under the text. */
export function AgentPlan({ at }: { at: AgentStartChoice }) {
  const [open, setOpen] = useState(false);
  const rooms = usePlanRooms(open, at.place?.id);
  if (!at.place || at.place.closed || (!at.reading && at.plans.length === 0)) return null;
  const { plan, plans, byT3, reading, readPlans, pickPlan } = at;
  return (
    <ModelEffortPicker
      entries={plans}
      providerId={plan?.providerId ?? ''}
      model={plan?.model ?? ''}
      effort={plan?.effort ?? null}
      mode="popover"
      triggerVariant="pill"
      side="top"
      align="start"
      open={open}
      onOpenChange={setOpen}
      rooms={rooms}
      reading={reading}
      onRefreshCatalog={readPlans}
      t3Default={{ picked: byT3, onPick: () => pickPlan(null) }}
      onSelect={pickPlan}
    />
  );
}
