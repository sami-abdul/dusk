import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { BRAND, TIDYING_ASK, TIDYING_DISCLOSURE } from '@dusk/shared';
import { NoPlans } from '../tidying/NoPlans';
import { PlanCards } from '../tidying/PlanCards';
import { tidyingAnswer, tidyingOffer, TIDYING_STEP, type FlowState, type TidyingAnswer, type TidyingOffer } from './flow-state';
import type { MaintenanceModelConfig } from './onboarding-types';
import { StepLayout } from './StepLayout';

const ASK_ID = 'onb-tidy-ask';

/** What the main button says: the plan it agrees to, or what is missing while it is off. */
function buttonLabel(answer: TidyingAnswer, reading: boolean): string {
  switch (answer?.kind) {
    case 'agree':
      return `Tidy with ${answer.plan.displayName}`;
    case 'keep':
      return 'Continue';
    case 'later':
      return 'Pick a plan later';
    default:
      return reading ? 'Reading your plans' : 'Pick a plan first';
  }
}

/** What another window decided about the plan, and what can be done about it here. Null when none did. */
function elsewhereText(elsewhere: FlowState['elsewhere'], offer: TidyingOffer, answer: TidyingAnswer): string | null {
  if (!elsewhere) return null;
  const listed = offer.kind === 'plans' ? offer.plans.candidates : [];
  const here = answer?.kind === 'agree' ? answer.plan : null;
  if (elsewhere.plan === null) {
    const next = here ? ` Press the button below to use ${here.displayName}.` : listed.length ? ' Pick one here to use it.' : '';
    return `You went on without a plan in another window.${next}`;
  }
  const theirs = listed.find((plan) => plan.providerInstanceId === elsewhere.plan);
  const picked = `You picked ${theirs?.displayName ?? 'another plan'} in another window.`;
  if (here && here.providerInstanceId !== elsewhere.plan) return `${picked} Press the button below to use ${here.displayName} instead.`;
  if (answer?.kind === 'keep') return `${picked} Continue keeps it.`;
  if (theirs) return `${picked} ${here ? 'Keep it with the button below, or pick another plan.' : 'Pick a plan here to go on.'}`;
  return offer.kind === 'reading' ? picked : `${picked} Press Check again to see it here.`;
}

/** What the foot says by the button: what tidying sends, or what happens without a pick here. */
function footText(answer: TidyingAnswer, scan: FlowState['scan']): string {
  if (answer?.kind === 'keep') return 'The plan you picked before stays.';
  if (answer?.kind !== 'later') return TIDYING_DISCLOSURE;
  // No read has come through yet, so whether tidying runs on a plan already is not known here.
  if (!scan.result) return `You can go on. If tidying has no plan yet, ${BRAND.name} asks you in Needs You.`;
  return scan.result.maintenance.inUse
    ? 'You can go on. Tidying stays on the plan it uses now.'
    : `You can go on without one. ${BRAND.name} asks you in Needs You as soon as there is a plan.`;
}

/** Tells the styles how high the foot is, so a picked card stops above it, however many lines its sentence takes. */
function useFootHeight() {
  const float = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const tell = useCallback(() => float.current?.style.setProperty('--foot-height', `${foot.current?.offsetHeight ?? 0}px`), []);
  // A pick can change the sentence, and its card scrolls in an effect that comes after this one.
  useLayoutEffect(tell);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !foot.current) return;
    const observer = new ResizeObserver(tell);
    observer.observe(foot.current);
    return () => observer.disconnect();
  }, [tell]);
  return { float, foot };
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
  onBack,
}: {
  flow: Pick<FlowState, 'scan' | 'prefs' | 'pick' | 'elsewhere'>;
  touch: boolean;
  onPick: (pick: MaintenanceModelConfig) => void;
  onCheckAgain: () => void;
  onContinue: () => void;
  onBack: () => void;
}) {
  const offer = tidyingOffer(flow.scan);
  const answer = tidyingAnswer(flow);
  const reading = offer.kind === 'reading';
  const missing = offer.kind === 'none' || offer.kind === 'unread' ? offer : null;
  const elsewhere = elsewhereText(flow.elsewhere, offer, answer);
  const label = buttonLabel(answer, reading);
  const said = footText(answer, flow.scan);
  const { float, foot } = useFootHeight();

  return (
    <StepLayout
      step={TIDYING_STEP}
      title={`Let ${BRAND.name} tidy up`}
      copy={<span id={ASK_ID} data-onb-tidy-ask>{TIDYING_ASK}</span>}
      extra={
        missing ? undefined : (
          <button type="button" className="onb-link" data-onb-check-again aria-disabled={reading || undefined} onClick={() => !reading && onCheckAgain()}>
            <RefreshCw className="size-3" aria-hidden="true" /> Check again
          </button>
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

          {reading && (
            <div className="flex flex-col gap-2 py-2" role="status" aria-label="Reading your plans">
              {[0, 1, 2].map((i) => (
                <div key={i} className="onb-skeleton" style={{ height: 92, borderRadius: 14 }} />
              ))}
            </div>
          )}

          {offer.kind === 'plans' && (
            <div className="py-2">
              <PlanCards plans={offer.plans} pick={flow.pick} onPick={onPick} labelledBy={ASK_ID} />
            </div>
          )}

          {missing && (
            <NoPlans offer={missing}>
              <button type="button" className="onb-btn" data-size="xs" data-onb-check-again onClick={onCheckAgain}>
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
            disabled={!answer}
            title={answer?.kind === 'agree' ? label : undefined}
            onClick={onContinue}
          >
            <span className="onb-btn-label">{label}</span> {answer && !touch && <kbd className="onb-cap" aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </div>
    </StepLayout>
  );
}
