import type { ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { CheckLine, type useChecks } from './CheckLine';
import { LeftOutPlans } from './LeftOutPlans';
import { LEFT_OUT_TITLE, type PlanOffer } from './plans';
import './plan-cards.css';

/**
 * In the place of the cards, in setup and in Settings: no plan that can tidy, with what is wrong with those
 * T3 has, or a list that could not be read. `children` is the button that checks again.
 */
export function NoPlans({ offer, checks, children }: {
  offer: Exclude<PlanOffer, { kind: 'plans' }>;
  checks: Pick<ReturnType<typeof useChecks>, 'checking' | 'at'>;
  children: ReactNode;
}) {
  const none = offer.kind === 'none';
  // What keeps every plan from running is said once, in the text above them.
  const listed = none ? offer.leftOut : offer.leftOut.filter((plan) => !offer.why?.includes(plan.reason.slice(0, -1)));
  return (
    <div className="plan-none" data-no-plan={offer.kind}>
      <strong>{!none ? 'Your plans could not be read' : listed.length ? 'None of your plans can tidy yet' : 'No plan to pick yet'}</strong>
      <p>
        {none
          ? `${BRAND.name} runs this on a Claude, Codex or Antigravity plan that is signed in on this computer. ${
            listed.some((plan) => plan.advice) ? 'See below what helps, then' : 'Set one up in T3, under Settings, Providers. Then'} press Check again.`
          : offer.why ?? 'The list did not arrive. Press Check again in a moment.'}
      </p>
      <LeftOutPlans plans={listed} title={none ? undefined : LEFT_OUT_TITLE} />
      <div className="plan-check">
        {/* First, since on a phone the bar at the bottom covers what is below the button that was pressed. */}
        <CheckLine checking={checks.checking} at={checks.at} found={none ? 'No plan can tidy yet.' : undefined} />
        {children}
      </div>
    </div>
  );
}
