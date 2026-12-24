import type { ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { CheckLine, type useChecks } from './CheckLine';
import { LeftOutPlans } from './LeftOutPlans';
import { LEFT_OUT_TITLE, type PlanOffer } from './plans';
import './plan-cards.css';

/**
 * In the place of the cards, in setup and in Settings: no plan that can tidy, with what is wrong with those
 * T3 has, no T3 to have one, or a list that could not be read. `children` is the button that checks again.
 */
export function NoPlans({ offer, checks, children }: {
  offer: Exclude<PlanOffer, { kind: 'plans' }>;
  checks: Pick<ReturnType<typeof useChecks>, 'checking' | 'at'>;
  children: ReactNode;
}) {
  const unread = offer.kind === 'unread';
  // What keeps every plan from running is said once, in the text above them.
  const listed = unread ? offer.leftOut.filter((plan) => !offer.why?.includes(plan.reason.slice(0, -1))) : offer.leftOut;
  return (
    <div className="plan-none" data-no-plan={offer.kind}>
      <strong>{unread ? 'Your plans could not be read' : listed.length ? 'None of your plans can tidy yet' : 'No plan to pick yet'}</strong>
      <p>
        {offer.kind === 'no_t3'
          ? `${BRAND.name} runs this on a plan that T3 on this computer has, and there is no T3 here yet. A plan on another computer cannot do it.`
          : offer.kind === 'none' ? `${BRAND.name} runs this on a Claude, Codex or Antigravity plan that is signed in on this computer. ${
            listed.some((plan) => plan.advice) ? 'See below what helps, then' : 'Set one up in T3, under Settings, Providers. Then'} press Check again.`
          : offer.why ?? 'The list did not arrive. Press Check again in a moment.'}
      </p>
      <LeftOutPlans plans={listed} title={unread ? LEFT_OUT_TITLE : undefined} />
      <div className="plan-check">
        {/* First, since on a phone the bar at the bottom covers what is below the button that was pressed. */}
        <CheckLine checking={checks.checking} at={checks.at} found={unread ? undefined : offer.kind === 'no_t3' ? 'There is no T3 here yet.' : 'No plan can tidy yet.'} />
        {children}
      </div>
    </div>
  );
}
