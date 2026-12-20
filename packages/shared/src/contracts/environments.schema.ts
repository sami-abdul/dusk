import { z } from 'zod';
import {
  ENVIRONMENT_AUTH_METHODS, ENVIRONMENT_AUTH_STATES, ROUTE_KINDS, ROUTE_STATES,
  type EnvironmentRoute, type T3Environment,
} from './environments.js';

/** An address cannot smuggle a credential: no user name, password, query or fragment. */
const routeUrl = z.string().max(2048).regex(
  /^https?:\/\/[^\s/?#@]+(?:\/[^\s?#@]*)?$/i,
  'Use an http or https address without a user name, password, query or fragment'
);

export const environmentRouteSchema = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(ROUTE_KINDS),
  url: routeUrl,
  priority: z.number().int().min(0),
  state: z.enum(ROUTE_STATES),
  latencyMs: z.number().min(0).nullable(),
  consecutiveSuccesses: z.number().int().min(0),
  lastCheckedAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  problem: z.string().max(500).nullable(),
}) satisfies z.ZodType<EnvironmentRoute>;

export const t3EnvironmentSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  authState: z.enum(ENVIRONMENT_AUTH_STATES),
  authMethod: z.enum(ENVIRONMENT_AUTH_METHODS).nullable(),
  activeRouteId: z.string().nullable(),
  routes: z.array(environmentRouteSchema).max(32),
  t3Version: z.string().max(100).nullable(),
  addedAt: z.string(),
  lastSyncedAt: z.string().nullable(),
}).superRefine((env, ctx) => {
  const ids = new Set(env.routes.map((route) => route.id));
  if (ids.size !== env.routes.length) {
    ctx.addIssue({ code: 'custom', path: ['routes'], message: 'Two routes share an id' });
  }
  if (env.activeRouteId !== null && !ids.has(env.activeRouteId)) {
    ctx.addIssue({ code: 'custom', path: ['activeRouteId'], message: 'Not a route of this environment' });
  }
}) satisfies z.ZodType<T3Environment>;
