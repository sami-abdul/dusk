/** Runtime schemas for `page-alerts.ts`. */

import { z } from 'zod';
import { PAGE_SOUNDS, type PageAlert, type PageAlertAnswer, type UnshownRequest } from './page-alerts.js';

export const pageAlertSchema = z.object({
  id: z.string(),
  cardIds: z.array(z.string()),
  days: z.record(z.string(), z.string()).optional(),
}) satisfies z.ZodType<PageAlert>;

export const pageAlertAnswerSchema = z.object({
  id: z.string().min(1).max(100),
  browser: z.string().min(1).max(2000),
  inUse: z.boolean(),
  sound: z.enum(PAGE_SOUNDS),
  inT3: z.boolean().optional(),
}) satisfies z.ZodType<PageAlertAnswer>;

export const unshownRequestSchema = pageAlertAnswerSchema.pick({ id: true, browser: true }) satisfies z.ZodType<UnshownRequest>;
