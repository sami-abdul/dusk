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
