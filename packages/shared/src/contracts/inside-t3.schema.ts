import { z } from 'zod';
import type { InsideT3Window } from './inside-t3.js';

/** Such as 0.1.18 or 0.1.19-nightly.20261228.6952. */
const version = z.string().max(79).regex(/^\d+\.\d+\.\d+(-[\w.]+)?$/).nullable().catch(null);

export const insideT3WindowSchema: z.ZodType<InsideT3Window, z.ZodTypeDef, unknown> = z.object({
  app: version, next: version, interface: version,
  key: z.string().min(1).max(100),
  opened: z.number().finite().nonnegative().nullable().catch(null),
});
export const insideT3LeavingSchema = z.object({ leaving: z.boolean() });
