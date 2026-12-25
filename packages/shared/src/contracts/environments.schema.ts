import { z } from 'zod';
import {
  LINKED_ENVIRONMENT_STATUSES, LINK_OUT_TARGETS, MACHINE_KINDS, MACHINE_STATES, ROUTE_HEALTHS, ROUTE_KINDS, ROUTE_MODES,
  T3_LINK_STATES,
  type EnvironmentPatch, type EnvironmentRoute, type LinkedEnvironment, type MachineConnection, type PairRequest,
  type RouteHint, type T3Environment, type T3Health,
} from './environments.js';

export const routeKindSchema = z.enum(ROUTE_KINDS);

/** T3's own environment identifier. */
export const environmentIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);

/** A machine name the operator sees: one line with no control characters. */
export const environmentNameSchema = z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]+$/);

export const machineKindSchema = z.enum(MACHINE_KINDS);

/** An origin cannot smuggle a credential: no user name, password, path, query or fragment. */
const routeOrigin = z.string().url().regex(
  /^https?:\/\/[^\s/?#@\\]+$/i,
  'Use an http or https origin without a user name, password, path, query or fragment'
);

/** An address a machine's T3 gave. Only an origin: no user name, path, query or fragment. */
export const routeHintSchema = z.object({
  kind: routeKindSchema,
  origin: routeOrigin,
}) satisfies z.ZodType<RouteHint>;

export const machineConnectionSchema = z.object({
  state: z.enum(MACHINE_STATES),
  route: routeKindSchema.nullable(),
  reserve: z.array(routeKindSchema).optional(),
  better: routeKindSchema.optional(),
  reason: z.string().max(400).nullable(),
  fix: z.enum(['press', 'link']).nullable(),
}) satisfies z.ZodType<MachineConnection>;

/** A machine another paired machine links to in T3. Unknown fields, such as its access, are dropped. */
export const linkedEnvironmentSchema = z.object({
  environmentId: environmentIdSchema,
  label: environmentNameSchema,
  status: z.enum(LINKED_ENVIRONMENT_STATUSES),
  routeHints: z.array(routeHintSchema).max(8),
  connection: machineConnectionSchema,
}) satisfies z.ZodType<LinkedEnvironment>;

export const environmentRouteSchema = z.object({
  kind: routeKindSchema,
  origin: routeOrigin.nullable(),
  health: z.enum(ROUTE_HEALTHS),
  latencyMs: z.number().nonnegative().nullable(),
  checkedAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  successes: z.number().int().nonnegative(),
  mode: z.enum(ROUTE_MODES),
  unencrypted: z.literal(true).optional(),
}) satisfies z.ZodType<EnvironmentRoute>;

export const t3EnvironmentSchema = z.object({
  id: environmentIdSchema,
  name: environmentNameSchema,
  kind: machineKindSchema,
  enabled: z.boolean(),
  localFallback: z.boolean(),
  linkOut: z.enum(LINK_OUT_TARGETS),
  preferredRoute: routeKindSchema.nullable(),
  activeRoute: routeKindSchema.nullable(),
  addedAt: z.string(),
  firstAddedAt: z.string().optional(),
  refusedAt: z.string().optional(),
  t3Version: z.string().nullable(),
  switchedAt: z.number(),
  routes: z.array(environmentRouteSchema),
}) satisfies z.ZodType<T3Environment>;

/** How T3 stands, with the state of each machine. Its only addresses are those of T3's own pages. */
export const t3HealthSchema = z.object({
  state: z.enum(T3_LINK_STATES),
  otherProfile: z.boolean(),
  machines: z.array(z.object({
    id: environmentIdSchema,
    name: environmentNameSchema,
    kind: machineKindSchema,
    thisDevice: z.boolean(),
    ...machineConnectionSchema.pick({ state: true, route: true, reason: true }).shape,
    silent: z.boolean(),
    refused: z.literal(true).optional(),
    lastSuccessAt: z.string().nullable(),
  })),
  openIn: z.object({
    here: environmentIdSchema,
    app: z.boolean(),
    machines: z.record(environmentIdSchema, z.object({ linkOut: z.enum(LINK_OUT_TARGETS), pages: z.array(routeHintSchema), linked: z.boolean() })),
  }).optional(),
}) satisfies z.ZodType<T3Health>;

export const environmentPatchSchema = t3EnvironmentSchema
  .pick({ name: true, enabled: true, preferredRoute: true, linkOut: true, localFallback: true })
  .partial()
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, 'Change at least one setting') satisfies z.ZodType<EnvironmentPatch>;

/** A pairing secret in T3's own token alphabet. */
export const pairingCredentialSchema = z.string().trim().min(6).max(4096).regex(/^[a-zA-Z0-9_.~-]+$/);

const pairingFields = {
  name: environmentNameSchema.optional(),
  environmentId: environmentIdSchema.optional(),
  kind: machineKindSchema.optional(),
};

export const pairRequestSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('local'), ...pairingFields, compatibility: z.boolean().optional() }).strict(),
  z.object({
    mode: z.literal('direct'),
    ...pairingFields,
    route: routeKindSchema.optional(),
    link: z.string().trim().max(8192).optional(),
    url: z.string().trim().max(2048).optional(),
    code: pairingCredentialSchema.optional(),
    unencrypted: z.literal(true).optional(),
  }).strict(),
]) satisfies z.ZodType<PairRequest>;
