import { useRef } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { BRAND, TIDYING_ASK, TIDYING_DISCLOSURE } from '@dusk/shared';
import { CheckLine, useChecks } from '../tidying/CheckLine';
import { LeftOutPlans } from '../tidying/LeftOutPlans';
import { NoPlans } from '../tidying/NoPlans';
import { PlanCards } from '../tidying/PlanCards';
import { LEFT_OUT_TITLE, leftOutRow } from '../tidying/plans';
import { tidyingAnswer, tidyingOffer, withoutPlanAnswer, TIDYING_STEP, type FlowState, type TidyingAnswer, type TidyingOffer } from './flow-state';
import type { MaintenanceModelConfig } from './onboarding-types';
import { StepLayout } from './StepLayout';
import { useFootHeight } from './useFootHeight';

const ASK_ID = 'onb-tidy-ask';

/** What the main button says: the plan it agrees to, or what is missing while it is off. */
function buttonLabel(answer: TidyingAnswer): string {
  switch (answer?.kind) {
    case 'agree':
      return `Tidy with ${answer.plan.displayName}`;
    case 'keep':
      return 'Continue';
    case 'later':
      return 'Pick a plan later';
    default:
      return 'Pick a plan first';
  }
}

/** What another window decided about the plan, and what can be done about it here. Null when none did. */
function elsewhereText({ elsewhere, prefs }: Pick<FlowState, 'elsewhere' | 'prefs'>, offer: TidyingOffer, answer: TidyingAnswer): string | null {
  if (!elsewhere) return null;
  const listed = offer.kind === 'plans' ? offer.plans.candidates : [];
  const here = answer?.kind === 'agree' ? answer.plan : null;
  if (elsewhere.plan === null) {
    if (offer.kind === 'plans' && offer.plans.inUse) {
      return prefs.declinedPlan ? 'You went on without a plan in another window.' : 'You kept the plan in use in another window.';
    }
    const next = here ? ` Press Tidy with ${here.displayName} to use it.` : listed.length ? ' Pick one here to use it.' : '';
    return `You went on without a plan in another window.${next}`;
  }
  const theirs = listed.find((plan) => plan.providerInstanceId === elsewhere.plan);
  const row = offer.kind === 'reading' ? undefined : leftOutRow(offer, elsewhere.plan);
  const picked = `You picked ${(theirs ?? row)?.displayName ?? 'another plan'} in another window.`;
  if (here && here.providerInstanceId !== elsewhere.plan) return `${picked} Press Tidy with ${here.displayName} to use it instead.`;
  if (row) return `${picked} It cannot tidy. The reason is below.`;
  if (answer?.kind === 'keep') return `${picked} Continue keeps it.`;
  if (theirs) return `${picked} ${here ? `Press Tidy with ${here.displayName} to keep it, or pick another plan.` : 'You can pick another plan here.'}`;
  return offer.kind === 'reading' ? picked : `${picked} Press Check again to see it here.`;
}

/** What the foot says by the button: what tidying sends, or what happens without a pick here. */
function footText(answer: TidyingAnswer, scan: FlowState['scan']): string {
  if (answer?.kind === 'keep') return 'The plan you picked before stays.';
  if (answer?.kind !== 'later') return TIDYING_DISCLOSURE;
  // No read has come through yet, so whether tidying runs on a plan already is not known here.
  if (!scan.result) return `You can go on. If tidying has no plan yet, ${BRAND.name} asks you in Needs You.`;
  const { inUse, leftOut } = scan.result.maintenance;
  if (!inUse) return `You can go on without one. ${BRAND.name} asks you in Needs You as soon as there is a plan.`;
  return leftOut?.some((plan) => plan.providerInstanceId === inUse.providerInstanceId)
    ? `You can go on. ${BRAND.name} shows a card in Needs You until one of your plans can tidy.`
    : 'You can go on. Tidying goes on as it does now.';
}

/**
 * Which plan runs tidying. Every plan is listed and none is picked for the person. The
 * button stays off until one is, then names it, and pressing it is the agreement to that plan, with
 * the sentence on what tidying sends above it. Without a plan to list, the screen says why, and the
 * person can go on: the inbox asks once a plan appears. A list that may be out of date says so.
 */
export function TidyingStep({
  flow,
  touch,
  onPick,
  onCheckAgain,
  onContinue,
  onWithoutPlan,
  onBack,
}: {
  flow: Pick<FlowState, 'scan' | 'prefs' | 'pick' | 'elsewhere'>;
  touch: boolean;
  onPick: (pick: MaintenanceModelConfig) => void;
  onCheckAgain: () => void;
  onContinue: () => void;
  onWithoutPlan: () => void;
  onBack: () => void;
}) {
  const reading = tidyingOffer(flow.scan).kind === 'reading';
  // While T3 is checked again, what was read last stays on the screen, with only the button off.
  const settled = useRef(flow.scan);
  if (!reading) settled.current = flow.scan;
  const scan = settled.current;
  const offer = tidyingOffer(scan);
  const answer = tidyingAnswer({ ...flow, scan });
  const quiet = withoutPlanAnswer(flow);
  const missing = offer.kind === 'reading' || offer.kind === 'plans' ? null : offer;
  const checks = useChecks(reading, scan.result?.scannedAt ?? null);
  const busy = reading || checks.checking;
  const checkAgain = () => {
    if (busy) return;
    checks.press();
    onCheckAgain();
  };
  const elsewhere = elsewhereText(flow, offer, answer);
  const label = reading ? 'Reading your plans' : buttonLabel(answer);
  const said = footText(answer, scan);
  const { float, foot } = useFootHeight();

  return (
    <StepLayout
      step={TIDYING_STEP}
      title={`Let ${BRAND.name} tidy up`}
      copy={<span id={ASK_ID} data-onb-tidy-ask>{TIDYING_ASK}</span>}
      extra={
        missing ? undefined : (
          <div className="onb-check">
            <button type="button" className="onb-link" data-onb-check-again aria-disabled={busy || undefined} onClick={checkAgain}>
              <RefreshCw className="size-3" aria-hidden="true" /> Check again
            </button>
            <CheckLine checking={checks.checking} at={checks.at} />
          </div>
        )
      }
      foot={
        <button type="button" className="onb-link" onClick={onBack}>
          <ArrowLeft className="size-3" aria-hidden="true" /> Back
        </button>
      }
    >
      <div ref={float} className="onb-float" data-fit data-onb-tidying aria-busy={reading}>
        <div className="onb-float-head">
          <span className="onb-float-title">Your plans in T3</span>
        </div>

        <div className="onb-float-body">
          {elsewhere && <p className="onb-tidy-note" role="status" data-onb-picked-elsewhere>{elsewhere}</p>}
          {offer.kind === 'plans' && offer.plans.notes.map((note) => (
            <p key={note} className="onb-tidy-note" role="status" data-onb-list-note>{note}</p>
          ))}

          {offer.kind === 'reading' && (
            <div className="flex flex-col gap-2 py-2" role="status" aria-label="Reading your plans">
              {[0, 1, 2].map((i) => (
                <div key={i} className="onb-skeleton" style={{ height: 92, borderRadius: 14 }} />
              ))}
            </div>
          )}

          {offer.kind === 'plans' && (
            <div className="py-2">
              <PlanCards plans={offer.plans} pick={flow.pick} onPick={onPick} labelledBy={ASK_ID} />
              <LeftOutPlans plans={offer.plans.leftOut} title={LEFT_OUT_TITLE} />
            </div>
          )}

          {missing && (
            <NoPlans offer={missing} checks={checks}>
              <button type="button" className="onb-btn" data-size="xs" data-onb-check-again aria-disabled={busy || undefined} onClick={checkAgain}>
                <RefreshCw aria-hidden="true" /> Check again
              </button>
            </NoPlans>
          )}
        </div>

        <div ref={foot} className="onb-float-foot" data-has-plan data-stacked={said === TIDYING_DISCLOSURE || undefined}>
          {/* What tidying sends sits by the button that agrees to it, so both are on screen when it is pressed. */}
          <p className="onb-note onb-foot-plan" data-onb-tidy-foot={answer?.kind ?? 'off'}>
            {said}
          </p>
          <button
            type="button"
            className="onb-btn"
            data-variant="glow"
            data-onb-continue
            aria-keyshortcuts="Enter"
            disabled={!answer || reading}
            title={answer?.kind === 'agree' ? label : undefined}
            onClick={onContinue}
          >
            <span className="onb-btn-label">{label}</span> {answer && !reading && !touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
          {quiet?.kind === 'later' && (
            <div className="onb-without-plan">
              <button type="button" className="onb-link" data-onb-without-plan aria-describedby="onb-plan-later" onClick={onWithoutPlan}>
                {quiet.declinedPlan ? 'Go on without a plan' : 'Keep the plan in use'}
              </button>
              <span id="onb-plan-later" className="onb-note">
                {quiet.declinedPlan ? 'You can pick one later in Settings.' : 'Tidying goes on as it does now.'}
              </span>
            </div>
          )}
        </div>
      </div>
    </StepLayout>
  );
}
