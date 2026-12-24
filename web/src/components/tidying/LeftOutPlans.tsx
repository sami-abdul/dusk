import type { LeftOutPlan } from '@dusk/shared';
import { ProviderLogo } from '../ProviderLogo';
import './plan-cards.css';

/** The plans in T3 that tidying cannot use, each with the reason and what helps. There is nothing to pick on them. */
export function LeftOutPlans({ plans = [], title }: { plans?: readonly LeftOutPlan[]; title?: string }) {
  if (!plans.length) return null;
  return (
    <div className="plan-left" data-plans-left-out>
      {title && <p className="plan-left-title">{title}</p>}
      <ul>
        {plans.map((plan) => (
          <li key={plan.providerInstanceId} data-plan-left={plan.providerInstanceId}>
            <ProviderLogo driver={plan.driver} fallbackText={plan.shortBadge} fallbackColor={plan.accentColor} size={16} className="plan-logo" />
            <span className="plan-about">
              <span className="plan-left-name">{plan.displayName}</span>
              <span className="plan-left-why">{[plan.reason, plan.advice].filter(Boolean).join(' ')}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
