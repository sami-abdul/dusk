/** Runtime schemas for `contexts.ts`. */

import { z } from 'zod';
import type { ContextVisibilityEntry, ContextVisibilityState, ContextVisibilityUpdate } from './contexts.js';

export const contextVisibilityEntrySchema = z.object({
  contextId: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  workspaceIds: z.array(z.string()),
  hidden: z.boolean(),
  backgroundSyncActive: z.literal(true),
  activeItemCount: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
}) satisfies z.ZodType<ContextVisibilityEntry>;

export const contextVisibilityStateSchema = z.object({
  contexts: z.array(contextVisibilityEntrySchema),
  hiddenContextIds: z.array(z.string()),
  hiddenWorkspaceIds: z.array(z.string()),
  movedGroups: z.record(z.string()).optional(),
}) satisfies z.ZodType<ContextVisibilityState>;

/** `PATCH /api/settings/contexts`. */
export const contextVisibilityUpdateSchema = z.union(
  [
    z.object({ contextId: z.string(), hidden: z.boolean() }).strict(),
    z.object({ hiddenContextIds: z.array(z.string()) }).strict(),
  ],
  { errorMap: () => ({ message: 'Send { contextId, hidden } or { hiddenContextIds }.' }) }
) satisfies z.ZodType<ContextVisibilityUpdate>;
