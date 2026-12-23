import { ArrowLeft, RefreshCw } from 'lucide-react';
import { BRAND, TIDYING_ASK, TIDYING_DISCLOSURE } from '@dusk/shared';
import { PlanCards } from '../tidying/PlanCards';
import { tidyingAnswer, tidyingOffer, TIDYING_STEP, type FlowState } from './flow-state';
import type { MaintenanceModelConfig } from './onboarding-types';
import { StepLayout } from './StepLayout';

const ASK_ID = 'onb-tidy-ask';

/** What the main button says: the plan it agrees to, or what is missing while it is off. */
function buttonLabel(answer: ReturnType<typeof tidyingAnswer>, reading: boolean): string {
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

/**
 * Screen 4: which plan runs tidying. Every plan is listed and none is picked for the person. The
 * button stays off until one is, then names it, and pressing it is the agreement to that plan, with
 * the sentence on what tidying sends beside it. Without a plan to list, the screen says why, and the
 * person can go on: the inbox asks once a plan appears.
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
  const missing = offer.kind === 'none' || offer.kind === 'unread';
  const theirs = offer.kind === 'plans' && flow.elsewhere?.plan
    ? offer.plans.candidates.find((plan) => plan.providerInstanceId === flow.elsewhere?.plan) ?? null
    : null;
  const skippedElsewhere = flow.elsewhere?.plan === null;
  const label = buttonLabel(answer, reading);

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
      <div className="onb-float" data-fit data-onb-tidying aria-busy={reading}>
        <div className="onb-float-head">
          <span className="onb-float-title">Your plans in T3</span>
        </div>

        <div className="onb-float-body">
          {reading && (
            <div className="flex flex-col gap-2 py-2" role="status" aria-label="Reading your plans">
              {[0, 1, 2].map((i) => (
                <div key={i} className="onb-skeleton" style={{ height: 92, borderRadius: 14 }} />
              ))}
            </div>
          )}

          {offer.kind === 'plans' && (
            <div className="py-2">
              {theirs && (
                <p className="onb-tidy-note" role="status" data-onb-picked-elsewhere>
                  You picked {theirs.displayName} in another window.{' '}
                  {answer?.kind === 'agree' && answer.plan !== theirs
                    ? `Press the button below to use ${answer.plan.displayName} instead.`
                    : 'Keep it with the button below, or pick another plan.'}
                </p>
              )}
              {skippedElsewhere && (
                <p className="onb-tidy-note" role="status" data-onb-picked-elsewhere>
                  You went on without a plan in another window.{' '}
                  {answer?.kind === 'agree' ? `Press the button below to use ${answer.plan.displayName}.` : 'Pick one here to use it.'}
                </p>
              )}
              <PlanCards plans={offer.plans} pick={flow.pick} onPick={onPick} labelledBy={ASK_ID} />
            </div>
          )}

          {missing && (
            <div className="onb-tidy-none" data-onb-no-plan={offer.kind}>
              <strong>{offer.kind === 'none' ? 'No plan to pick yet' : 'Your plans could not be read'}</strong>
              <p>
                {offer.kind === 'none'
                  ? `${BRAND.name} runs this on a Claude or Codex plan you use in T3. Add one or sign in to one there, then press Check again.`
                  : offer.why ?? 'The list did not arrive. Press Check again in a moment.'}
              </p>
              <button type="button" className="onb-btn" data-size="xs" data-onb-check-again onClick={onCheckAgain}>
                <RefreshCw aria-hidden="true" /> Check again
              </button>
            </div>
          )}
        </div>

        <div className="onb-float-foot" data-has-plan>
          {/* What tidying sends sits by the button that agrees to it, so both are on screen when it is pressed. */}
          <p className="onb-note onb-foot-plan" data-onb-tidy-foot={answer?.kind ?? 'off'}>
            {missing
              ? answer?.kind === 'keep'
                ? 'The plan you picked before stays.'
                : `You can go on without one. ${BRAND.name} asks you in Needs You as soon as there is a plan.`
              : TIDYING_DISCLOSURE}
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
