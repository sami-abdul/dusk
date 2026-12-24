/** Runtime schemas for `needed.ts`. */

import { z } from 'zod';
import { NEEDED_IS, type Needed, type NextNeeded } from './needed.js';

export const neededSchema = z.object({
  day: z.string(),
  at: z.string().nullable(),
  is: z.enum(NEEDED_IS),
  quote: z.string(),
  messageId: z.string().nullable(),
  saidBy: z.enum(['agent', 'person']),
}) satisfies z.ZodType<Needed>;

export const nextNeededSchema = neededSchema.extend({ what: z.string() }) satisfies z.ZodType<NextNeeded>;
