import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, RefreshCw, Sparkles } from 'lucide-react';
import {
  samePlan,
  TIDYING_ASK,
  TIDYING_DISCLOSURE,
  type AutomationSettingsState,
  type MaintenanceModelConfig,
  type TidyingPlans,
} from '@dusk/shared';
import { NoPlans } from '@/components/tidying/NoPlans';
import { PlanCards } from '@/components/tidying/PlanCards';
import { fitPick, planOffer, planOnScreen } from '@/components/tidying/plans';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { pr11Api } from '@/lib/pr11-api';

const ASK_ID = 'tidying-plan-ask';

/** A pick as Settings saves it, with the T3 profile its list was read under. */
export interface PlanChange {
  provider: string;
  model: string;
  effort: string | null;
  profile: string;
}

function planOf(settings: AutomationSettingsState): MaintenanceModelConfig | null {
  return settings.provider && settings.model
    ? { providerInstanceId: settings.provider, model: settings.model, effort: settings.effort }
    : null;
}

/** What to say when no card shows the plan the person picked before, or null when one does. */
function missingText({ candidates, notes }: TidyingPlans, inUse: MaintenanceModelConfig | null): string | null {
  const plan = candidates.find((c) => c.providerInstanceId === inUse?.providerInstanceId);
  if (!inUse || (plan && fitPick(plan, inUse))) return null;
  if (plan) return `The model you picked on ${plan.displayName} is no longer in T3. Pick a plan here again.`;
  return notes.length
    ? 'The plan you picked before stays. It is not in this list.'
    : 'The plan you picked before is no longer in T3. Pick another one here.';
}

/**
 * The plan that runs tidying, asked for with the words and cards of setup's tidying step. The plan in
 * use is the one picked. A change is saved only by the button, which names the plan and has the
 * sentence on what tidying sends beside it.
 */
export function TidyingPlanSection({
  settings,
  saving,
  saved,
  focus = false,
  onSave,
  onReload,
}: {
  settings: AutomationSettingsState;
  saving: boolean;
  /** Said for a moment once a change is saved. */
  saved?: string;
  /** Bring the cards into view once they are read, as the Needs You card asks. */
  focus?: boolean;
  onSave: (change: PlanChange) => void;
  /** Reads the settings again: another window, or another T3 profile, may have another plan. */
  onReload: () => void;
}) {
  const [plans, setPlans] = useState<TidyingPlans | null>(null);
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [pick, setPick] = useState<MaintenanceModelConfig | null>(null);
  const section = useRef<HTMLDivElement>(null);
  const newestRead = useRef(0);
  const listed = useRef<string | null>(null);
  const latest = useRef({ profile: settings.profile, onReload });
  latest.current = { profile: settings.profile, onReload };

  const read = useCallback(async (fresh: boolean) => {
    const id = ++newestRead.current;
    setReading(true);
    const next = await pr11Api.getTidyingPlans(fresh).catch(() => null);
    if (id !== newestRead.current) return;
    setReading(false);
    setFailed(!next);
    if (!next) return;
    listed.current = next.profile;
    setPlans(next);
    // T3 has moved to another profile since these settings were read, so they are read again too.
    if (next.profile !== latest.current.profile) latest.current.onReload();
  }, []);

  // Another T3 profile has other plans, so a list read under the old one goes.
  useEffect(() => {
    if (listed.current === settings.profile) return;
    listed.current = null;
    setPlans(null);
    setPick(null);
    void read(false);
  }, [read, settings.profile]);
  useEffect(() => () => { newestRead.current += 1; }, []);

  // The list says which plan was in use when it was read. The settings know of a change since.
  const inUse = plans && plans.profile !== settings.profile ? plans.inUse : planOf(settings);
  // Once it is in use, a pick is no longer a change to make.
  useEffect(() => {
    if (pick && samePlan(pick, inUse)) setPick(null);
  });

  const focused = useRef(false);
  const settled = plans !== null || failed;
  useEffect(() => {
    if (!focus || focused.current || !settled) return;
    focused.current = true;
    section.current?.scrollIntoView?.({ block: 'start' });
  }, [focus, settled]);

  const offer = plans ? planOffer(plans) : failed ? { kind: 'unread' as const, why: null } : null;
  const list = offer?.kind === 'plans' ? { ...offer.plans, inUse } : null;
  const picked = list && planOnScreen(list, pick ?? inUse);
  const change = picked && !samePlan(picked.consent.plan, inUse) ? picked : null;
  const notes = [
    settings.providerNote ?? (list && missingText(list, inUse)),
    ...(list?.notes ?? []),
    list && failed ? 'The list could not be read again, so it may be out of date. Press Check again in a moment.' : null,
  ].filter((note): note is string => Boolean(note));

  const checkAgain = () => {
    void read(true);
    onReload();
  };
  const save = () => {
    if (!change) return;
    const { plan, profile } = change.consent;
    onSave({ provider: plan.providerInstanceId, model: plan.model, effort: plan.effort, profile });
    // The button goes away once the plan is in use, so the keyboard moves to its card.
    section.current?.querySelector<HTMLElement>('[data-plan][aria-checked="true"]')?.focus();
  };

  return (
    <div ref={section} className="scroll-mt-4 px-5 py-4" data-tidying-plan aria-busy={reading}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[13px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
          <Sparkles className="size-3.5 text-[var(--brand-ink)]" aria-hidden />
          Tidying plan
        </h3>
        <div className="flex items-center gap-2">
          <span role="status">
            {saved && (
              <ToneBadge tone="ok" icon={<Check className="size-2.5" strokeWidth={2.5} aria-hidden />}>
                {saved}
              </ToneBadge>
            )}
          </span>
          {list && (
            <Button type="button" size="compact" variant="tertiary" leadingIcon={RefreshCw} loading={reading} data-check-plans onClick={checkAgain}>
              Check again
            </Button>
          )}
        </div>
      </div>
      <p id={ASK_ID} className="mb-3 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
        {TIDYING_ASK}
      </p>
      {notes.map((note) => (
        <p key={note} role="status" data-plan-list-note className="mb-3 text-[12px] leading-[17px] text-[var(--ink)]">
          {note}
        </p>
      ))}

      {!offer && (
        <div className="plan-cards" data-wide role="status" aria-label="Reading your plans">
          {[0, 1].map((i) => <div key={i} className="ci-skeleton h-[92px] rounded-[14px]" />)}
        </div>
      )}
      {list && (
        <PlanCards plans={list} pick={pick ?? inUse} onPick={setPick} labelledBy={ASK_ID} disabled={saving} wide />
      )}
      {offer && offer.kind !== 'plans' && (
        <NoPlans offer={offer}>
          <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} loading={reading} data-check-plans onClick={checkAgain}>
            Check again
          </Button>
        </NoPlans>
      )}

      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p data-tidy-disclosure className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          {TIDYING_DISCLOSURE}
        </p>
        {list && (change || !inUse) && (
          <Button type="button" size="default" variant="primary" className="shrink-0" data-save-plan disabled={!change} loading={saving} onClick={save}>
            {change ? `Tidy with ${change.plan.displayName}` : 'Pick a plan first'}
          </Button>
        )}
      </div>
    </div>
  );
}
