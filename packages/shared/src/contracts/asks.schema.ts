/** Runtime schemas for `asks.ts`. */

import { z } from 'zod';
import {
  ANSWER_EFFECTS, ASK_ITEM_KINDS, BROUGHT_NAMES,
  type AskItem, type AskReading, type Brought, type BroughtKind, type Looked, type MissingThing, type OfferedAnswer, type OfferedDefault,
} from './asks.js';

const what = z.enum(Object.keys(BROUGHT_NAMES) as [BroughtKind, ...BroughtKind[]]);
const press = z.object({ says: z.string(), effect: z.enum(ANSWER_EFFECTS), confirm: z.boolean(), recommended: z.literal(true).optional() });

export const offeredAnswerSchema = press.extend({
  label: z.string(), sent: z.literal(true).optional(), asDefault: z.literal(true).optional(),
}) satisfies z.ZodType<OfferedAnswer>;
export const offeredDefaultSchema = press.extend({ does: z.string(), waits: z.boolean(), source: z.string().optional() }) satisfies z.ZodType<OfferedDefault>;
export const broughtSchema = z.object({
  what,
  to: z.string().nullable(),
  via: z.string().nullable(),
  text: z.string(),
  messageId: z.string().nullable(),
  writtenAt: z.string().nullable(),
  draftId: z.string().nullish(),
  commsId: z.string().nullish(),
  who: z.string().optional(),
  from: z.object({ place: z.string(), title: z.string().nullable(), url: z.string().nullable() }).optional(),
  isNotes: z.literal(true).optional(),
}) satisfies z.ZodType<Brought>;
export const lookedSchema = z.object({
  searched: z.array(z.string()), unread: z.array(z.string()), incomplete: z.array(z.object({ entry: z.string(), what: z.string() })),
}) satisfies z.ZodType<Looked>;
export const missingThingSchema = z.object({
  what, to: z.string().nullable(), says: z.string(), looked: lookedSchema.optional(), isLookedFor: z.literal(true).optional(),
}) satisfies z.ZodType<MissingThing>;

export const askItemSchema = z.object({
  kind: z.enum(ASK_ITEM_KINDS),
  isPrivate: z.literal(true).optional(),
  number: z.number().nullable(),
  sharesNumber: z.literal(true).optional(),
  oneOfSeveral: z.boolean(),
  about: z.string(),
  quote: z.string(),
  wrote: z.string().optional(),
  nth: z.number().int().positive().optional(),
  place: z.number().int().min(0).optional(),
  apart: z.string().optional(),
  open: z.boolean(),
  answers: z.array(offeredAnswerSchema),
  default: offeredDefaultSchema.nullable(),
  brings: z.array(broughtSchema),
  missing: missingThingSchema.nullable(),
  priority: z.enum(['urgent', 'high', 'normal', 'low']),
}) satisfies z.ZodType<AskItem>;

export const askReadingSchema = z.object({
  id: z.string(),
  title: z.string(),
  isPrivate: z.literal(true).optional(),
  needsYou: z.boolean(),
  by: z.string(),
  at: z.string(),
}) satisfies z.ZodType<AskReading>;
