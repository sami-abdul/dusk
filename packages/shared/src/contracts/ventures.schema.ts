/** Runtime schemas for `ventures.ts`. */

import { z } from 'zod';
import type { VentureVisibilityEntry, VentureVisibilityState, VentureVisibilityUpdate } from './ventures.js';

export const ventureVisibilityEntrySchema = z.object({
  ventureId: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  workspaceIds: z.array(z.string()),
  hidden: z.boolean(),
  backgroundSyncActive: z.literal(true),
  activeItemCount: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
}) satisfies z.ZodType<VentureVisibilityEntry>;

export const ventureVisibilityStateSchema = z.object({
  ventures: z.array(ventureVisibilityEntrySchema),
  hiddenVentureIds: z.array(z.string()),
  hiddenWorkspaceIds: z.array(z.string()),
}) satisfies z.ZodType<VentureVisibilityState>;

/** `PATCH /api/settings/ventures`. */
export const ventureVisibilityUpdateSchema = z.union(
  [
    z.object({ ventureId: z.string(), hidden: z.boolean() }).strict(),
    z.object({ hiddenVentureIds: z.array(z.string()) }).strict(),
  ],
  { errorMap: () => ({ message: 'Send { ventureId, hidden } or { hiddenVentureIds }.' }) }
) satisfies z.ZodType<VentureVisibilityUpdate>;
