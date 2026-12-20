import type { WorkspaceDefinition } from '@dusk/shared/types';

// The API contracts live in the shared package. Only host settings are defined here.
export type * from '@dusk/shared/types';

export interface PrReviewerRule {
  repoPattern: string;
  label: string;
}

export interface RuntimeConfig {
  port: number;
  host: string;
  tailscaleUrl: string;
  apiToken: string | null;
  t3EnvironmentId: string;
  t3DataDir?: string;
  t3HistoryBin: string;
  t3CliBin: string;
  t3WatchEntry: string;
  wattsonDir: string;
  vaultDir: string;
  linearEnvFile: string;
  linearEnvVar: string;
  planeEnvFile: string;
  planeBaseUrl: string;
  planeWorkspaceSlug: string;
  operatorNames: string[];
  operatorEmail: string;
  excludeThreadTitlePatterns: string[];
  metaThreadTitlePatterns: string[];
  prReviewerRules: PrReviewerRule[];
  quietHoursPkt: { start: number; end: number };
  mediaRoots?: string[];
  workspaces: WorkspaceDefinition[];
}
