import { z } from 'zod';

export const routeOrder = ['local', 'lan', 'tailscale', 't3_connect'] as const;
export const routeKind = z.enum(routeOrder);
export type RouteKind = z.infer<typeof routeKind>;
export const routeLabels = { local: 'This device', lan: 'LAN', tailscale: 'Tailscale', t3_connect: 'T3 Connect' };
export const environmentId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
export const threadId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:%._/-]{0,511}$/);
const displayName = z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]+$/);
export const machineKind = z.enum(['desktop', 'server', 'cloud']);
export const descriptor = z.object({
  environmentId, label: displayName, serverVersion: z.string().max(100).optional(), platform: z.object({ machine: z.string().optional() }),
  orchestrationProtocolVersion: z.literal(2).optional(),
});
export type Descriptor = z.infer<typeof descriptor>;
export const route = z.object({
  kind: routeKind, origin: z.string().url().nullable(), health: z.enum(['unknown', 'healthy', 'offline', 'unauthorized']),
  latencyMs: z.number().nonnegative().nullable(), checkedAt: z.string().nullable(),
  lastSuccessAt: z.string().nullable(), successes: z.number().int().nonnegative(), mode: z.enum(['rpc', 'compatibility']),
});
export type Route = z.infer<typeof route>;
export const environment = z.object({
  id: environmentId, name: displayName, kind: machineKind, enabled: z.boolean(), localFallback: z.boolean(),
  linkOut: z.enum(['app', 'web']), preferredRoute: routeKind.nullable(), activeRoute: routeKind.nullable(),
  addedAt: z.string(), t3Version: z.string().nullable(), switchedAt: z.number(), routes: z.array(route),
});
export type Environment = z.infer<typeof environment>;
export const patchRequest = environment.pick({
  name: true, enabled: true, preferredRoute: true, linkOut: true, localFallback: true,
}).partial().strict().refine((patch) => Object.keys(patch).length > 0);
export type Patch = z.infer<typeof patchRequest>;
const pairingFields = { name: displayName.optional(), environmentId: environmentId.optional(), kind: machineKind.optional() };
export const pairingCredential = z.string().trim().min(6).max(4096).regex(/^[a-zA-Z0-9_.~-]+$/);
export const pairRequest = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('local'), ...pairingFields, compatibility: z.boolean().optional() }).strict(),
  z.object({
    mode: z.literal('direct'), ...pairingFields, route: routeKind.optional(),
    link: z.string().trim().max(8192).optional(), url: z.string().trim().max(2048).optional(),
    code: pairingCredential.optional(),
  }).strict(),
  z.object({ mode: z.literal('connect'), ...pairingFields, flowId: z.string().uuid(), environmentId }).strict(),
]);
export type PairRequest = z.infer<typeof pairRequest>;
const token = z.string().min(1).max(16384).regex(/^[!-~]+$/);
export const authSession = z.object({
  token, expiresAt: z.number(), scopes: z.array(z.string()), proofKey: z.string().optional(),
});
export type AuthSession = z.infer<typeof authSession>;
export const ticket = z.object({ ticket: token, expiresAt: z.string().datetime() });
export const dispatchPayload = z.object({
  environmentId, threadId, text: z.string().trim().min(1).max(64000),
  requestId: z.string().uuid(), confirmed: z.literal(true),
}).strict();
export type Dispatch = z.infer<typeof dispatchPayload>;

// Pick fields at the wire boundary. Server config also contains private paths and account metadata.
export const pending = z.object({
  id: threadId, kind: z.string().max(100), createdAt: z.string(), userOnly: z.boolean().optional(),
});
export const message = z.object({
  id: threadId, text: z.string(), role: z.enum(['user', 'assistant', 'system']), updatedAt: z.string(),
  createdAt: z.string().optional(), createdBy: z.string().optional(), runId: z.string().nullish(),
  streaming: z.boolean().optional(),
});
export const shellThread = z.object({
  id: threadId, title: z.string(), updatedAt: z.string(), status: z.string(),
  providerInstanceId: z.string(), modelSelection: z.object({ model: z.string() }),
  activeRunId: threadId.nullish(), latestRunStartedAt: z.string().nullish(),
  latestVisibleMessage: message.nullish(), pendingRuntimeRequest: pending.nullish(),
  itemCount: z.number().optional(), runningSubagentCount: z.number().optional(),
  archivedAt: z.string().nullish(), settledAt: z.string().nullish(), snoozedUntil: z.string().nullish(),
});
export type ShellThread = z.infer<typeof shellThread>;
export const provider = z.object({
  instanceId: z.string(), driver: z.string(), displayName: z.string().optional(),
  enabled: z.boolean(), status: z.string(), auth: z.object({ status: z.string() }).optional(),
  models: z.array(z.object({ slug: z.string(), name: z.string() })).default([]),
});
export type Provider = z.infer<typeof provider>;
export const runtimeRequest = pending.extend({ status: z.string() });
export const run = z.object({ id: threadId, status: z.string(), startedAt: z.string().nullish() });
export const projection = z.object({
  thread: shellThread.pick({ id: true, title: true, archivedAt: true, settledAt: true }).optional(),
  messages: z.array(message).default([]), runtimeRequests: z.array(runtimeRequest).default([]),
  runs: z.array(run).default([]),
});
export const streamEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), threads: z.array(shellThread) }),
  z.object({ type: z.literal('thread.updated'), thread: shellThread }),
  z.object({ type: z.literal('thread.removed'), threadId }),
  z.object({ type: z.literal('catalog'), providers: z.array(provider) }),
  z.object({ type: z.literal('message.updated'), threadId, message }),
  z.object({ type: z.literal('runtime-request.updated'), threadId, request: runtimeRequest }),
  z.object({ type: z.literal('run.updated'), threadId, run }),
  z.object({ type: z.literal('queue.updated'), threadId, run }),
  z.object({ type: z.literal('projection'), threadId, projection }),
]);
export type StreamEvent = z.infer<typeof streamEvent>;
export type Health = Route['health'];
export type HostStatus = 'online' | 'connecting' | 'degraded' | 'disabled' | 'sign_in' | 'compatibility';
export class HostError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export class AuthError extends HostError {
  constructor() { super('T3 rejected the session. Pair this machine again.', 403); }
}
