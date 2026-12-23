import type { ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import type { PlanOffer } from './plans';
import './plan-cards.css';

/** In the place of the cards, in setup and in Settings: no plan in T3, or a list that could not be read, and what to do. */
export function NoPlans({ offer, children }: { offer: Exclude<PlanOffer, { kind: 'plans' }>; children: ReactNode }) {
  return (
    <div className="plan-none" data-no-plan={offer.kind}>
      <strong>{offer.kind === 'none' ? 'No plan to pick yet' : 'Your plans could not be read'}</strong>
      <p>
        {offer.kind === 'none'
          ? `${BRAND.name} runs this on a Claude or Codex plan you use in T3. Add one or sign in to one there, then press Check again.`
          : offer.why ?? 'The list did not arrive. Press Check again in a moment.'}
      </p>
      {children}
    </div>
  );
}
