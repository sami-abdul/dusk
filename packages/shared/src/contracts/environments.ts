/**
 * T3 environments and the routes that reach them. Phase 2 owns this file.
 *
 * None of these records has a field for a credential. Tokens and pairing secrets stay in
 * server-side storage, and the schemas drop any field that is not listed here.
 */

/** Ways to reach a T3 server, in the default order of preference. */
export const ROUTE_KINDS = ['local', 'lan', 'tailscale', 't3_connect'] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export const ROUTE_LABELS: Readonly<Record<RouteKind, string>> = {
  local: 'This device',
  lan: 'LAN',
  tailscale: 'Tailscale',
  t3_connect: 'T3 Connect',
};

/**
 * A route's name on one machine. The loopback route is "This device" only on the machine the server
 * marks as this device. Another T3 reached over the loopback, such as a profile the server read
 * before, is on a local address.
 */
export function routeLabel(kind: RouteKind, thisDevice: boolean): string {
  return kind === 'local' && !thisDevice ? 'Local address' : ROUTE_LABELS[kind];
}

export const ROUTE_HEALTHS = ['unknown', 'healthy', 'offline', 'unauthorized'] as const;
export type RouteHealth = (typeof ROUTE_HEALTHS)[number];

/** `rpc` talks to T3's own interface. `compatibility` reads this device's local T3 history. */
export const ROUTE_MODES = ['rpc', 'compatibility'] as const;
export type RouteMode = (typeof ROUTE_MODES)[number];

export const MACHINE_KINDS = ['desktop', 'server', 'cloud'] as const;
export type MachineKind = (typeof MACHINE_KINDS)[number];

/** Where a thread opens: the T3 desktop app or T3 on the web. */
export const LINK_OUT_TARGETS = ['app', 'web'] as const;
export type LinkOutTarget = (typeof LINK_OUT_TARGETS)[number];

export interface EnvironmentRoute {
  kind: RouteKind;
  /** The server's origin, or null for local history. It never holds a user name, path or token. */
  origin: string | null;
  health: RouteHealth;
  latencyMs: number | null;
  checkedAt: string | null;
  lastSuccessAt: string | null;
  /** Good checks in a row. Moving back to a better route waits for several of them. */
  successes: number;
  mode: RouteMode;
}

export interface T3Environment {
  /** T3's own environment identifier. Two routes that report the same one are one environment. */
  id: string;
  name: string;
  kind: MachineKind;
  enabled: boolean;
  /** Read this device's local history when no route answers. */
  localFallback: boolean;
  linkOut: LinkOutTarget;
  preferredRoute: RouteKind | null;
  /** The route in use, or null while none works. */
  activeRoute: RouteKind | null;
  addedAt: string;
  t3Version: string | null;
  /** When the active route last changed, in milliseconds since the epoch. */
  switchedAt: number;
  routes: EnvironmentRoute[];
}

/** What the operator may change on an environment. */
export interface EnvironmentPatch {
  name?: string;
  enabled?: boolean;
  preferredRoute?: RouteKind | null;
  linkOut?: LinkOutTarget;
  localFallback?: boolean;
}

/** Pair the T3 server on this device, found through the configured T3 folder. */
export interface PairLocalRequest {
  mode: 'local';
  name?: string;
  environmentId?: string;
  kind?: MachineKind;
  compatibility?: boolean;
}

/** Pair another machine with a pairing link, or with its address and a pairing code. */
export interface PairDirectRequest {
  mode: 'direct';
  name?: string;
  environmentId?: string;
  kind?: MachineKind;
  route?: RouteKind;
  link?: string;
  url?: string;
  code?: string;
}

/** Pair a machine chosen after a T3 Connect sign-in. */
export interface PairConnectRequest {
  mode: 'connect';
  name?: string;
  kind?: MachineKind;
  flowId: string;
  environmentId: string;
}

export type PairRequest = PairLocalRequest | PairDirectRequest | PairConnectRequest;

export const HOST_STATUSES = ['online', 'connecting', 'degraded', 'disabled', 'sign_in', 'compatibility'] as const;
export type HostStatus = (typeof HOST_STATUSES)[number];

/** An address a paired machine reported for itself. It earns its own session before use. */
export interface RouteSuggestion {
  kind: RouteKind;
  origin: string;
}

/** How the source machine last found a linked environment. `unknown` when it only named it. */
export const LINKED_ENVIRONMENT_STATUSES = ['reachable', 'unreachable', 'expired', 'unknown'] as const;
export type LinkedEnvironmentStatus = (typeof LINKED_ENVIRONMENT_STATUSES)[number];

/**
 * An environment that a paired machine links to in T3 and that is not paired here yet. Its
 * addresses come from that machine, so they are hints: pairing still needs the target's own code.
 */
export interface LinkedEnvironment {
  environmentId: string;
  label: string;
  status: LinkedEnvironmentStatus;
  routeHints: RouteSuggestion[];
}

/** An environment as `GET /api/environments` shows it. */
export interface EnvironmentView extends T3Environment {
  status: HostStatus;
  suggestedRoutes: RouteSuggestion[];
  lastSyncedAt: string | null;
  /** Environments this machine links to in T3 that are not paired here. */
  linkedEnvironments: LinkedEnvironment[];
  /**
   * True for this device's own T3: the one whose history this server reads and whose `t3` command
   * it runs. Decided by T3's environment ID alone, never by a route, so another T3 on this device
   * is a machine like any other.
   */
  thisDevice: boolean;
}

/** A machine in Connections, as Health names it. */
export interface MachineHealth {
  id: string;
  name: string;
  kind: MachineKind;
  /** The computer the server runs on. */
  thisDevice: boolean;
  status: HostStatus;
  /** How it is reached now, or null while it is not. */
  route: RouteKind | null;
  /** It has had no connection for a minute or more, so this is more than a short break. */
  silent: boolean;
  /** When it last answered, for a machine that does not answer now. */
  lastSuccessAt: string | null;
}

export const T3_LINK_STATES = ['connected', 'connecting', 'offline', 'missing'] as const;
export type T3LinkState = (typeof T3_LINK_STATES)[number];

/** How T3 stands, for Health, its badge and the strip over the other pages. */
export interface T3Health {
  /**
   * `connected` while a machine answers, or while this computer's T3 is read through its history.
   * `connecting` while the server still looks for T3 after a start, or a machine is on its way back.
   * `offline` when there are machines and none answers. `missing` when no T3 is connected.
   */
  state: T3LinkState;
  /** The T3 on this computer is another profile than this inbox's, so nothing is read from it. */
  otherProfile: boolean;
  /** This computer first, then the others by name. */
  machines: MachineHealth[];
}

export interface EnvironmentLink {
  environmentId: string;
  route: RouteKind;
  active: boolean;
  health: RouteHealth;
}

/**
 * `unbound` until this device's first local pairing, `bound` while the T3 on this computer is the
 * inbox's profile, `mismatch` when it is another, and `unreadable` when its profile cannot be read.
 */
export const T3_PROFILE_STATES = ['unbound', 'bound', 'mismatch', 'unreadable'] as const;
export type T3ProfileState = (typeof T3_PROFILE_STATES)[number];

/** The profile this inbox serves. Setup and Connections show `message` as the server wrote it. */
export interface T3Profile {
  state: T3ProfileState;
  /** The environment ID of this device's first local pairing, or null before it. */
  boundEnvironmentId: string | null;
  /** What to tell the operator on a mismatch, and what to do about it. Null otherwise. */
  message: string | null;
}

/** `GET /api/environments`. */
export interface EnvironmentList {
  environments: EnvironmentView[];
  links: EnvironmentLink[];
  /** False when this server has no T3 Connect client ID, so only direct pairing works. */
  connectAvailable: boolean;
  /** How the T3 on this computer stands against the profile this inbox is bound to. */
  profile: T3Profile;
  /** `discovered` counts distinct linked environments that are not paired here. */
  summary: { total: number; links: number; online: number; degraded: number; disabled: number; discovered: number };
}

/** `POST /api/environments/discover-local`. */
export interface LocalDiscovery {
  detected: true;
  environmentId: string;
  name: string;
  mode: RouteMode;
}

/** The device-code prompt for a T3 Connect sign-in. The browser never receives a token. */
export interface ConnectSignIn {
  flowId: string;
  userCode: string;
  verificationUrl: string;
  retryMs: number;
}

export interface ConnectedMachine {
  environmentId: string;
  label: string;
}

/** `POST /api/environments/connect/poll`: the account's machines once sign-in finishes. */
export interface ConnectPoll {
  machines?: ConnectedMachine[];
  retryMs?: number;
}

/** Where a card came from. The server puts it in `metadata.environment`. */
export interface EnvironmentSource {
  environmentId: string;
  environmentName: string;
  environmentKind: MachineKind;
  activeRoute: RouteKind | null;
  /** The environment is unreachable, so the card may be out of date and takes no reply. */
  stale: boolean;
  linkOut: LinkOutTarget;
  threadId?: string;
  /** The assistant message, runtime request or failed run the card answers. */
  askId?: string;
  /**
   * For a failed run, T3's ID of that run. Until the agent's own report on it arrives, its card has the
   * ID `<thread>/failed:<run>`, and the run's one alert may link to that.
   */
  runId?: string;
  /** The thread waits on a T3 request the operator answers in T3. */
  request?: boolean;
  /** The environment rejected its session and needs pairing again. */
  signIn?: boolean;
}

/** How a machine on setup's map was found. */
export const SETUP_MAP_SOURCES = ['this_device', 'paired', 'linked', 'tailnet'] as const;
export type SetupMapSource = (typeof SETUP_MAP_SOURCES)[number];

/** One route to a machine on setup's map. The origin never holds a user name, path or token. */
export interface SetupMapRoute {
  kind: RouteKind;
  origin: string | null;
}

/** One T3 machine on setup's map, listed once per T3 environment ID. */
export interface SetupMapMachine {
  environmentId: string;
  label: string;
  source: SetupMapSource;
  paired: boolean;
  /** Null when nothing says whether it answers, such as a machine T3 only names. */
  online: boolean | null;
  routes: SetupMapRoute[];
  /** The paired machine whose T3 links to this one, for a linked machine. */
  via?: string;
  /** True when this device's T3 links to it, so Dusk can pair it through T3 with no code. */
  pairThroughT3?: boolean;
}

/** `GET /api/environments/setup-map`. */
export interface SetupMap {
  machines: SetupMapMachine[];
  /** When the last tailnet scan ran, or null when none has. */
  scannedAt: string | null;
}
