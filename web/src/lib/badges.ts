// The badge math lives in the shared package. This path stays for existing imports.
export {
  isActionableHealthCheck,
  isNonOkConnectorCheck,
  getActionableHealthSummary,
  isSnapshotStale,
  computeRailBadges,
  computeViewBadges,
} from '@dusk/shared';
export type {
  BadgeTone,
  RailBadge,
  RailBadges,
  HealthSeverity,
  ActionableHealthSummary,
} from '@dusk/shared';

/** Explains the "Needs you" badge count (which counts only cards that need the person by today). */
export function needsYouBadgeTip(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count === 1 ? '1 needs you by today' : `${count} need you by today`;
}
