import { Logo } from './logos/Logo';
import { planLogo } from './logos/marks';

/**
 * A plan's logo in a round chip. A plan with no known logo keeps the letter circle, drawn from the
 * badge T3 gives it. Outside setup, use `PlanLogo` from `./logos/Logo`.
 */
export function ProviderLogo({
  driver,
  fallbackText,
  fallbackColor,
  className = 'onb-avatar',
  size = 13,
}: {
  driver: string;
  fallbackText: string;
  fallbackColor?: string | null;
  className?: string;
  size?: number;
}) {
  const logo = planLogo(driver);
  if (!logo) {
    return (
      <span className={className} style={{ background: fallbackColor ?? '#3F5F9A' }} aria-hidden="true">
        {fallbackText.slice(0, 2)}
      </span>
    );
  }
  return (
    <span className={className} data-provider-logo={driver} aria-hidden="true">
      <Logo id={logo} size={size} />
    </span>
  );
}
