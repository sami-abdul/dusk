import type { QuietHoursConfig, WorkspaceDefinition } from '@dusk/shared/types';
import type { Me } from './comms/own-messages.js';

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
  /**
   * Tailscale logins of other people whose devices may open a copy that has no access token. The owner's
   * own devices need no entry, unless this machine carries a tag. Then they need one too, except on a
   * tailnet that carries the owner's login as its name and lists nobody else.
   */
  tailscaleUsers?: string[];
  apiToken: string | null;
  t3EnvironmentId: string;
  flowThreads?: import('./flow/threads.js').FlowThreads;
  /**
   * Lets a LAN or Tailscale route use plain http. Off unless set: a pairing code and a bearer token
   * then never cross the network in the clear. Plain http is always allowed on this device itself.
   */
  allowInsecureLan?: boolean;
  t3DataDir?: string;
  /**
   * The T3 profile this inbox's data folder is bound to: the environment ID of this device's first
   * local pairing. Unset until then. A T3 folder that names another profile is refused.
   */
  t3BoundEnvironmentId?: string;
  t3HistoryBin: string;
  t3CliBin: string;
  /** True when `T3_CLI_BIN` or the settings file named the `t3` command, so it is never looked up. */
  t3CliConfigured?: boolean;
  t3WatchEntry: string;
  wattsonDir: string;
  vaultDir: string;
  flowFile?: string;
  linearEnvFile: string;
  linearEnvVar: string;
  planeEnvFile: string;
  /**
   * True while the person has disconnected this tracker in Connectors: its settings-file key is then
   * not read. Unset means the file is read as always.
   */
  trackerFileKeyIgnored?: (tracker: 'linear' | 'plane') => boolean;
  /**
   * Whether an account the person connected by hand is still there, also while it waits for a new
   * sign-in. Its settings-file key is ignored too, and that is not a Disconnect.
   */
  trackerAccountLinked?: (tracker: 'linear' | 'plane') => boolean;
  /**
   * The connector's generation, which every connect and Disconnect moves on. A read or change that
   * sends more than one request checks it stayed the same before each one. Unset means 0.
   */
  trackerAccessGeneration?: (tracker: 'linear' | 'plane') => number;
  /**
   * How many times the person disconnected this tracker. A task reading with a settings-file key
   * stops when it moves, even if the same file was connected again. Unset means 0.
   */
  trackerDisconnects?: (tracker: 'linear' | 'plane') => number;
  /** Hashes a value with this install's secret, for the tracker account stored with each item. */
  trackerAccountHash?: (value: string) => string;
  planeBaseUrl: string;
  planeWorkspaceSlug: string;
  operatorNames: string[];
  operatorEmail: string;
  /** Who the person is, besides those two: `WhoIsMe` fills this in while Dusk runs. */
  me?: Me;
  excludeThreadTitlePatterns: string[];
  metaThreadTitlePatterns: string[];
  prReviewerRules: PrReviewerRule[];
  /** When only urgent cards alert, until the person saves hours of their own. */
  quietHours: QuietHoursConfig;
  mediaRoots?: string[];
  workspaces: WorkspaceDefinition[];
}
