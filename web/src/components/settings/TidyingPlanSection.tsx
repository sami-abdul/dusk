import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, RefreshCw, Sparkles } from 'lucide-react';
import {
  BRAND,
  samePlan,
  TIDYING_ASK,
  LOOKING_DISCLOSURE, tidyingDisclosure,
  type AutomationSettingsState,
  type MaintenanceModelConfig,
  type TidyingPlans,
} from '@dusk/shared';
import { CheckLine, useChecks } from '@/components/tidying/CheckLine';
import { LeftOutPlans } from '@/components/tidying/LeftOutPlans';
import { NoPlans } from '@/components/tidying/NoPlans';
import { PlanCards } from '@/components/tidying/PlanCards';
import { fitPick, LEFT_OUT_TITLE, leftOutRow, planOffer, planOnScreen, type PlanOffer } from '@/components/tidying/plans';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { useAgainWhenBack } from '@/lib/away';
import { useUnsentWork } from '@/lib/chunk-recovery';
import { pr11Api } from '@/lib/pr11-api';

const ASK_ID = 'tidying-plan-ask';
/** A plan's name can be long, so the label may take more lines rather than run out of the card. */
const SAVE_BUTTON = 'mt-3 h-auto min-h-9 pointer-coarse:min-h-11 max-w-full shrink-0 whitespace-normal py-2 [overflow-wrap:anywhere] sm:mt-0 sm:max-w-1/2';

/** A pick as Settings saves it, with the T3 profile its list was read under and what the page said it does. */
export interface PlanChange {
  provider: string;
  model: string;
  effort: string | null;
  profile: string;
  sorting?: true;
  discovery?: true;
  looking?: true;
}

function planOf(settings: AutomationSettingsState): MaintenanceModelConfig | null {
  return settings.provider && settings.model
    ? { providerInstanceId: settings.provider, model: settings.model, effort: settings.effort }
    : null;
}

/**
 * What to say when no card shows the plan the person picked before, or null when one does, or when there is no T3 to
 * have it. A list with notes did not come from T3 just now, so it proves nothing against that plan, its model or its effort.
 */
function missingText(offer: PlanOffer, inUse: MaintenanceModelConfig | null): string | null {
  if (!inUse || offer.kind === 'no_t3') return null;
  const left = leftOutRow(offer, inUse.providerInstanceId);
  if (left) return `Tidying cannot use ${left.displayName}, the plan you picked. The reason is below.`;
  if (offer.kind === 'unread') return 'Tidying stays on the plan you picked before.';
  if (offer.kind === 'none') return 'The plan you picked before is no longer in T3.';
  const old = offer.plans.notes.length > 0;
  const plan = offer.plans.candidates.find((c) => c.providerInstanceId === inUse.providerInstanceId);
  if (!plan) {
    return old
      ? 'The plan you picked before stays. It is not in this list.'
      : 'The plan you picked before is no longer in T3. Pick another one here.';
  }
  const offered = fitPick(plan, inUse);
  if (samePlan(offered, inUse)) return null;
  const what = `The ${offered ? 'effort' : 'model'} you picked on ${plan.displayName}`;
  if (old) return `${what} stays. It is not in this list.`;
  return offered ? `${what} is not in this list. Pick the plan here again.` : `${what} is no longer in T3. Pick a plan here again.`;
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
  onSave,
  onReload,
}: {
  settings: AutomationSettingsState;
  saving: boolean;
  /** Said for a moment once a change is saved. */
  saved?: string;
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
    // A pick from another profile's list goes with that list, also when the settings still name the old one.
    if (next.profile !== listed.current) setPick(null);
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
    setFailed(false);
    setPick(null);
    void read(false);
  }, [read, settings.profile]);
  useEffect(() => () => { newestRead.current += 1; }, []);
  useAgainWhenBack(failed, () => void read(false));
  // Whoever has no T3 yet sets it up in another window, and comes back to this one.
  const noT3 = Boolean(plans?.noT3);
  useEffect(() => {
    if (!noT3 || typeof window === 'undefined') return;
    const again = () => void read(true);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [noT3, read]);
  // A plan picked in another window may be newer in T3 than this list, which then says nothing about it.
  useEffect(() => {
    const now = planOf(settings);
    if (!now || !plans || reading || plans.profile !== settings.profile || samePlan(now, plans.inUse)) return;
    if (!plans.candidates.some((plan) => fitPick(plan, now))) void read(false);
  }, [read, settings.provider, settings.model]);

  // The list says which plan was in use when it was read. The settings know of a change since.
  const inUse = plans && plans.profile !== settings.profile ? plans.inUse : planOf(settings);
  // Once it is in use, a pick is no longer a change to make.
  useEffect(() => {
    if (pick && samePlan(pick, inUse)) setPick(null);
  });

  const offer = plans || failed ? planOffer(plans, failed) : null;
  const list = offer?.kind === 'plans' ? { ...offer.plans, inUse } : null;
  // A pick that the newest list no longer offers is none, so the plan in use shows as picked again.
  const shown = planOnScreen(list, pick) ? pick : inUse;
  useUnsentWork(pick !== null && shown === pick);
  const picked = planOnScreen(list, shown);
  // The plan in use tidies already. Whether it may sort too was never asked by an earlier build.
  const sortToo = picked !== null && samePlan(picked.consent.plan, inUse) && !settings.sorting;
  const change = picked && (sortToo || !samePlan(picked.consent.plan, inUse)) ? picked : null;
  // While tidying is paused the server gives the reason here and in place of the cards. Once is enough.
  const why = offer?.kind === 'unread' ? offer.why : null;
  const ran = why ? settings.providerNote?.replace(why, '').trim() : settings.providerNote;
  // The server's note may already say that the plan or its model is gone, or that it cannot tidy, or why
  // nothing could be read. Any other note leaves the missing plan to be said here.
  const told = Boolean(ran) && (offer?.kind === 'unread' || /no longer|cannot tidy/.test(ran!));
  // A list read before the plan in use was picked says nothing about it while a newer one is on its way.
  const older = reading && plans !== null && !samePlan(inUse, plans.inUse);
  const missing = offer && !told && !older ? missingText(offer, inUse) : null;
  const notes = [ran, missing, ...(list?.notes ?? [])].filter((note): note is string => Boolean(note));

  const checks = useChecks(reading);
  const busy = reading || checks.checking;
  const checkAgain = () => {
    if (busy) return;
    checks.press();
    void read(true);
    onReload();
  };
  // Not disabled while T3 is checked: the keyboard would lose its place on it.
  const checkButton = (variant: 'secondary' | 'tertiary') => (
    <Button type="button" size="compact" variant={variant} leadingIcon={RefreshCw} aria-disabled={busy || undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-60" data-check-plans onClick={checkAgain}>
      Check again
    </Button>
  );
  // Beside a new pick stands all that it agrees to, and that is asked only where a connected tool can be searched.
  const saysLooking = settings.looking !== undefined && Boolean(change && !sortToo);
  const save = () => {
    if (!change) return;
    const { plan, profile, sorting } = change.consent;
    onSave({ provider: plan.providerInstanceId, model: plan.model, effort: plan.effort, profile, sorting, ...(!sortToo && { discovery: true }), ...(saysLooking && { looking: true }) });
    // The button goes away once the plan is in use, so the keyboard moves to its card.
    section.current?.querySelector<HTMLElement>('[data-plan][aria-checked="true"]')?.focus();
  };

  return (
    <div ref={section} className="px-5 py-4" data-tidying-plan aria-busy={reading}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[13px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
          <Sparkles className="size-3.5 text-[var(--brand-ink)]" aria-hidden />
          Tidying plan
        </h3>
        {list && (
          <div className="plan-check">
            <CheckLine checking={checks.checking} at={checks.at} />
            {checkButton('tertiary')}
          </div>
        )}
      </div>
      <p id={ASK_ID} className="mb-3 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
        {TIDYING_ASK}
      </p>
      {inUse && !settings.discovery && plans?.profile === settings.profile && samePlan(inUse, shown) && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          <p className="min-w-0 flex-1 basis-52">Your plan can also look for questions that {BRAND.name} misses. It then reads the last message of each finished run.</p>
          <Button type="button" variant="secondary" size="compact" data-discover disabled={saving}
            onClick={() => onSave({ provider: inUse.providerInstanceId, model: inUse.model, effort: inUse.effort, profile: settings.profile, discovery: true })}>
            Turn on
          </Button>
        </div>
      )}
      {inUse && settings.looking === false && plans?.profile === settings.profile && samePlan(inUse, shown) && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          <p className="min-w-0 flex-1 basis-52">{LOOKING_DISCLOSURE.replace(' it can ', ' your plan can ')}</p>
          <Button type="button" variant="secondary" size="compact" data-look disabled={saving}
            onClick={() => onSave({ provider: inUse.providerInstanceId, model: inUse.model, effort: inUse.effort, profile: settings.profile, looking: true })}>
            Turn on
          </Button>
        </div>
      )}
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
        <>
          <PlanCards plans={list} pick={shown} onPick={setPick} labelledBy={ASK_ID} disabled={saving} wide />
          <LeftOutPlans plans={list.leftOut} title={LEFT_OUT_TITLE} />
        </>
      )}
      {offer && offer.kind !== 'plans' && <NoPlans offer={offer} checks={checks}>{checkButton('secondary')}</NoPlans>}

      <div className="mt-3 flex flex-col sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <p data-tidy-disclosure className="text-[12px] leading-[17px] text-[var(--ink-secondary)]">
          {tidyingDisclosure(!inUse || settings.discovery || Boolean(change && !sortToo), settings.looking || saysLooking)}
        </p>
        {/* Said where the button was that saved it. */}
        <span role="status" data-plan-saved className="shrink-0">
          {saved && !change && (
            <span className="mt-3 inline-flex sm:mt-0">
              <ToneBadge tone="ok" icon={<Check className="size-2.5" strokeWidth={2.5} aria-hidden />}>
                {saved}
              </ToneBadge>
            </span>
          )}
        </span>
        {list && (change || !inUse) && (
          <Button type="button" size="default" variant="primary" className={SAVE_BUTTON} data-save-plan disabled={!change} loading={saving} onClick={save}>
            {!change ? 'Pick a plan first' : sortToo ? `Let ${change.plan.displayName} sort your work too` : `Tidy with ${change.plan.displayName}`}
          </Button>
        )}
      </div>
    </div>
  );
}
