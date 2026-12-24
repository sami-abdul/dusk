import type { ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { CheckLine, type useChecks } from './CheckLine';
import { LeftOutPlans } from './LeftOutPlans';
import type { PlanOffer } from './plans';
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
  return (
    <div className="plan-none" data-no-plan={offer.kind}>
      <strong>{none ? 'No plan to pick yet' : 'Your plans could not be read'}</strong>
      <p>
        {none
          ? `${BRAND.name} runs this on a Claude or Codex plan that is signed in on this computer. Set one up in T3, under Settings, Providers. Then press Check again.`
          : offer.why ?? 'The list did not arrive. Press Check again in a moment.'}
      </p>
      {none && <LeftOutPlans plans={offer.leftOut} />}
      <div className="plan-check">
        {children}
        <CheckLine checking={checks.checking} at={checks.at} found={none ? 'T3 has no plan that can tidy yet.' : undefined} />
      </div>
    </div>
  );
}
