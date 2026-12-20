import { z } from 'zod';

export const ventureVisibilityEntrySchema = z.object({
  ventureId: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  workspaceIds: z.array(z.string()),
  hidden: z.boolean(),
  /** Always true. Hiding a venture changes what the app shows and never what it collects. */
  backgroundSyncActive: z.literal(true),
  /** Open cards plus conversations waiting on a reply: what hiding this venture takes out of view. */
  activeItemCount: z.number().int().nonnegative(),
  /** When the venture was last hidden or shown. Null if it never was. */
  updatedAt: z.string().nullable(),
});
export type VentureVisibilityEntry = z.infer<typeof ventureVisibilityEntrySchema>;

export const ventureVisibilityStateSchema = z.object({
  ventures: z.array(ventureVisibilityEntrySchema),
  hiddenVentureIds: z.array(z.string()),
  hiddenWorkspaceIds: z.array(z.string()),
});
export type VentureVisibilityState = z.infer<typeof ventureVisibilityStateSchema>;

/** Change one venture, or name the full set of hidden ventures. */
export const ventureVisibilityUpdateSchema = z.union(
  [
    z.object({ ventureId: z.string(), hidden: z.boolean() }).strict(),
    z.object({ hiddenVentureIds: z.array(z.string()) }).strict(),
  ],
  { errorMap: () => ({ message: 'Send { ventureId, hidden } or { hiddenVentureIds }.' }) }
);
export type VentureVisibilityUpdate = z.infer<typeof ventureVisibilityUpdateSchema>;
