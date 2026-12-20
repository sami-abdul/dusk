/**
 * T3 environments and the routes that reach them. Phase 2 owns this file.
 *
 * None of these records has a field for a credential. Tokens and pairing secrets stay in
 * server-side storage, and the schemas drop any field that is not listed here.
 */

/** Ways to reach a T3 server, in the default order of preference. */
export const ROUTE_KINDS = ['local', 'lan', 'tailscale', 't3_connect'] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export const ROUTE_STATES = ['unknown', 'healthy', 'degraded', 'down'] as const;
export type RouteState = (typeof ROUTE_STATES)[number];

export interface EnvironmentRoute {
  id: string;
  kind: RouteKind;
  /** An http(s) address with no user name, password, query or fragment. */
  url: string;
  /** Lower numbers are preferred. */
  priority: number;
  state: RouteState;
  latencyMs: number | null;
  /** Good checks in a row. Moving back to a better route waits for several of them. */
  consecutiveSuccesses: number;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  /** A plain sentence for the operator. Raw errors can carry addresses or tokens. */
  problem: string | null;
}

export const ENVIRONMENT_AUTH_STATES = ['signed_out', 'pairing', 'connected', 'expired'] as const;
export type EnvironmentAuthState = (typeof ENVIRONMENT_AUTH_STATES)[number];

export const ENVIRONMENT_AUTH_METHODS = ['local', 't3_connect', 'direct_pairing'] as const;
export type EnvironmentAuthMethod = (typeof ENVIRONMENT_AUTH_METHODS)[number];

export interface T3Environment {
  /** T3's own environment identifier. Two routes that report the same one are one environment. */
  id: string;
  label: string;
  authState: EnvironmentAuthState;
  authMethod: EnvironmentAuthMethod | null;
  /** The route in use, or null while none works. Always the `id` of an entry in `routes`. */
  activeRouteId: string | null;
  routes: EnvironmentRoute[];
  t3Version: string | null;
  addedAt: string;
  lastSyncedAt: string | null;
}
