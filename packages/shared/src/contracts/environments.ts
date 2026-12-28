import type { T3InstallState } from './onboarding.js';

/**
 * T3 environments and the routes that reach them. Phase 2 owns this file.
 *
 * None of these records has a field for a credential. Tokens and pairing secrets stay in
 * server-side storage, and the schemas drop any field that is not listed here.
 */

/** Ways to reach a T3 server, in the default order of preference. */
export const ROUTE_KINDS = ['local', 'tailscale', 'lan', 't3_connect'] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export const ROUTE_LABELS: Readonly<Record<RouteKind, string>> = {
  local: 'This device',
  tailscale: 'Tailscale',
  lan: 'LAN',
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

/** Where a thread opens: in T3's app or on T3's own page, whichever is there, or on T3's page on the web. */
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
  /** Plain http on a home network. The person said yes to it for this one address. */
  unencrypted?: true;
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
  /** When the person last connected it. */
  addedAt: string;
  /** When they connected it for the first time, where that is known. */
  firstAddedAt?: string;
  /** When T3 first refused this machine's pairing. Missing while T3 takes it, or was never heard to refuse it. */
  refusedAt?: string;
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
  /**
   * The person said yes to an address on a home network that is not encrypted. Without it the server refuses one before it
   * sends anything there, and says `unencrypted: true` with the reason.
   */
  unencrypted?: true;
}

export type PairRequest = PairLocalRequest | PairDirectRequest;

export const HOST_STATUSES = ['online', 'connecting', 'degraded', 'disabled', 'sign_in', 'compatibility'] as const;
export type HostStatus = (typeof HOST_STATUSES)[number];

/**
 * Where a machine stands, as setup and Connections show it:
 * - `ready`: it can be connected, and is not yet;
 * - `connecting`: a press, or a connection that dropped, is being worked on;
 * - `connected`: its threads are read and can be answered;
 * - `read_only`: its threads are read, and its T3 does not let this app answer them;
 * - `history`: this device alone, while this app has no connection to its T3: its threads are read
 *   from T3's own history, and none can be answered;
 * - `asleep`: nothing answers at any of its addresses;
 * - `refused`: T3, here or there, said no;
 * - `off`: the person turned it off in Connections;
 * - `absent`: this device alone, which has no T3 and was never connected to one. That is no fault.
 */
export const MACHINE_STATES = ['ready', 'connecting', 'connected', 'read_only', 'history', 'asleep', 'refused', 'off', 'absent'] as const;
export type MachineState = (typeof MACHINE_STATES)[number];

/** A machine's state, with what the person needs to know and can do about it. */
export interface MachineConnection {
  state: MachineState;
  /** The route in use, or null while none is. */
  route: RouteKind | null;
  /** The routes that answer too and take over when the one in use stops, best first. Missing when none does. */
  reserve?: RouteKind[];
  /** The better route it switches to by itself, once that answers steadily. It may answer already. Missing when none is better. */
  better?: RouteKind;
  /** Why it is not connected, or what is missing, in words the person can act on. Null when nothing is. */
  reason: string | null;
  /**
   * What puts it right: one `press`, a pairing `link` from that machine's own T3, or nothing here.
   */
  fix: 'press' | 'link' | null;
}

/** An address a machine's T3 gave, with the route it is. */
export interface RouteHint {
  kind: RouteKind;
  origin: string;
}

/** How the source machine last found a linked environment. `unknown` when it only named it. */
export const LINKED_ENVIRONMENT_STATUSES = ['reachable', 'unreachable', 'expired', 'unknown'] as const;
export type LinkedEnvironmentStatus = (typeof LINKED_ENVIRONMENT_STATUSES)[number];

/**
 * An environment that a paired machine links to in T3 and that is not paired here yet. One this
 * device's T3 links to connects with one press. Any other takes a pairing link from its own T3.
 */
export interface LinkedEnvironment {
  environmentId: string;
  label: string;
  status: LinkedEnvironmentStatus;
  /** The addresses this app can use. */
  routeHints: RouteHint[];
  connection: MachineConnection;
}

/** An environment as `GET /api/environments` shows it. */
export interface EnvironmentView extends T3Environment {
  status: HostStatus;
  connection: MachineConnection;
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

/** A machine in Connections, as Health names it, in the same state. It has a reason only when that says more than the state. */
export interface MachineHealth extends Pick<MachineConnection, 'state' | 'route' | 'reason'> {
  id: string;
  name: string;
  kind: MachineKind;
  /** The computer the server runs on. */
  thisDevice: boolean;
  /** It has had no connection for a minute or more and none is on its way, so this is more than a short break. */
  silent: boolean;
  /** With `history`: T3 there ended the connection, and does not let this app in again before the person connects it. */
  refused?: true;
  /** When it last answered, for a machine that does not answer now. */
  lastSuccessAt: string | null;
}

export const T3_LINK_STATES = ['connected', 'connecting', 'offline', 'missing', 'absent'] as const;
export type T3LinkState = (typeof T3_LINK_STATES)[number];

/** T3's page on the web. It leads on to T3's app, and shows a thread itself where the browser is connected to its machine there. */
export const T3_ON_THE_WEB = 'https://app.t3.codes';
/** Where T3's desktop app serves its own window. No page of the web and no other program has this address. */
export const T3_WINDOW = 't3code://app';
/** Where a person gets T3 Code. The page picks the file for the computer it is opened on. README and `docs/t3.md` name it too. */
export const T3_DOWNLOAD = 'https://t3.codes/download';

/** Where the threads of one machine open in a browser. */
export interface ThreadPages {
  /** What the person chose in Connections. */
  linkOut: LinkOutTarget;
  /** The addresses of this machine's own T3 page, the one in use first. None while it has not answered for a minute or more. */
  pages: RouteHint[];
  /** T3 on this computer links to the machine and reached it when it looked last, so its page shows the machine's threads too. */
  linked: boolean;
}

/** What a page has to know to open a thread in T3, on this computer or on another. */
export interface OpenInT3 {
  /** T3's own ID of the T3 on this computer. */
  here: string;
  /** T3's desktop app is installed on this computer and takes links to threads. */
  app: boolean;
  /** By the ID of the machine. The T3 on this computer is always one of them. */
  machines: Record<string, ThreadPages>;
}

/** How T3 stands, for Health, its badge and the strip over the other pages, and how a thread opens there. */
export interface T3Health {
  /**
   * `connected` while a machine answers, or while this computer's T3 is read through its history.
   * `connecting` while the server still looks for T3 after a start, or a machine is on its way back.
   * `offline` when there are machines and none answers. `missing` when no T3 is connected, and `absent` when
   * this computer never had one either. That is no fault, so nothing asks for it.
   */
  state: T3LinkState;
  /** The T3 on this computer is another profile than this inbox's, so nothing is read from it. */
  otherProfile: boolean;
  /** This computer first, then the others by name. */
  machines: MachineHealth[];
  /** Missing in a state from a server that did not say it yet. */
  openIn?: OpenInT3;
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
  /** How the T3 on this computer stands against the profile this inbox is bound to. */
  profile: T3Profile;
  /** `discovered` counts distinct linked environments that are not paired here. */
  summary: { total: number; links: number; online: number; degraded: number; disabled: number; discovered: number };
}

/** `POST /api/environments/pair`. */
export interface EnvironmentPaired {
  environment: EnvironmentView;
  /** False when its T3 lets this app read it, and not answer its threads. */
  canReply: boolean;
}

/** `DELETE /api/environments/:id`. */
export interface EnvironmentDisconnected {
  disconnected: true;
  /** Where the person ends this app's access in T3 itself, or null when T3 has nothing left to end. */
  note: string | null;
}

/** `POST /api/environments/discover-local`. */
export interface LocalDiscovery {
  detected: true;
  environmentId: string;
  name: string;
  mode: RouteMode;
}

/** Where a card came from. The server puts it in `metadata.environment`. */
export interface EnvironmentSource {
  environmentId: string;
  environmentName: string;
  environmentKind: MachineKind;
  activeRoute: RouteKind | null;
  /** The environment is unreachable, so the card may be out of date. A reply waits in the browser until it is back. */
  stale: boolean;
  linkOut: LinkOutTarget;
  /** This computer's own T3, so the files an agent names are on this computer. */
  thisDevice?: boolean;
  threadId?: string;
  /** The assistant message, runtime request or failed run the card answers. */
  askId?: string;
  /** For a very long question, of which the card has only the start and the end: a hash of all its words. */
  textHash?: string;
  /**
   * For a failed run, T3's ID of that run. Until the agent's own report on it arrives, its card has the
   * ID `<thread>/failed:<run>`, and the run's one alert may link to that.
   */
  runId?: string;
  /** The thread waits on a T3 request the operator answers in T3. */
  request?: boolean;
  /** The environment rejected its session and needs pairing again. */
  signIn?: boolean;
  /** Its session may read and not reply, until the person allows replies in Connections. */
  readOnly?: boolean;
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
  connection: MachineConnection;
  routes: SetupMapRoute[];
  /** The paired machine whose T3 links to this one, when this device's own T3 does not. */
  via?: string;
  /** The person disconnected this device in Connections, so only their press connects it again. */
  disconnected?: boolean;
  /** This device's T3 has just started and has not answered or set up its command yet. */
  opening?: boolean;
}

/** `GET /api/environments/setup-map`. */
export interface SetupMap {
  machines: SetupMapMachine[];
  /** When the last tailnet scan ran, or null when none has. */
  scannedAt: string | null;
  /** T3 is still being asked which machines it links to, so more may come. */
  looking: boolean;
  /** Tailscale is on here, so a look through it can find more. */
  tailscale: boolean;
  /** How far T3 is set up on the computer this app runs on, as of this answer. */
  t3: T3InstallState;
}
