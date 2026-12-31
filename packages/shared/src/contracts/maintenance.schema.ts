/** Runtime schemas for `maintenance.ts`. */

import { z } from 'zod';
import {
  MAINTENANCE_ANSWER_STATES, MAINTENANCE_THINGS, MAINTENANCE_WORDS_MAX, REMEMBERED_MAX, STARTED_AGENT_STATES,
  type MaintenanceAbout, type MaintenanceAgent, type MaintenanceAnswer, type MaintenanceChange, type MaintenanceChat, type MaintenanceDoor,
  type MaintenanceEvent, type MaintenanceMessage, type MaintenanceNew, type MaintenancePlan, type MaintenancePrevious, type MaintenanceQuestion,
  type MaintenanceSay, type MaintenanceStop, type MaintenanceThing, type MaintenanceUndo, type MaintenanceWords, type RememberedAnswer, type RememberedNew,
  type RememberedSentence,
} from './maintenance.js';

const nullableText = z.string().nullable();
/** That of a place has an address in it. */
const id = z.string().min(1).max(1_400);

export const maintenanceThingSchema = z.object({
  kind: z.enum(MAINTENANCE_THINGS),
  id,
  within: id.optional(),
}) satisfies z.ZodType<MaintenanceThing>;

export const maintenanceAboutSchema = maintenanceThingSchema.extend({ name: z.string(), exact: z.boolean().optional() }) satisfies z.ZodType<MaintenanceAbout>;

export const maintenanceDoorSchema = z.union([
  maintenanceThingSchema, z.object({ kind: z.enum(['settings', 'comms']), id }),
]) satisfies z.ZodType<MaintenanceDoor>;

export const maintenanceWordsSchema = z.object({
  from: z.literal('you'),
  id: z.string(),
  at: z.string(),
  text: z.string(),
  about: maintenanceAboutSchema.nullable(),
}) satisfies z.ZodType<MaintenanceWords>;

export const maintenanceChangeSchema = z.object({
  id: z.string(),
  text: z.string().min(1),
  until: nullableText,
  name: nullableText,
  to: maintenanceDoorSchema.nullable(),
  state: z.enum(['done', 'undone', 'kept', 'refused']),
  why: nullableText,
}) satisfies z.ZodType<MaintenanceChange>;

export const maintenanceQuestionSchema = z.object({
  options: z.array(z.object({ id: z.string(), label: z.string().min(1), hint: nullableText })).min(1),
  picked: nullableText,
  open: z.boolean(),
}) satisfies z.ZodType<MaintenanceQuestion>;

export const maintenanceAgentSchema = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(STARTED_AGENT_STATES),
  cardId: nullableText,
  threadLink: z.string().startsWith('t3-thread://v2/').nullable(),
}) satisfies z.ZodType<MaintenanceAgent>;

export const maintenanceAnswerSchema = z.object({
  from: z.literal('agent'),
  id: z.string(),
  to: z.string(),
  at: z.string(),
  state: z.enum(MAINTENANCE_ANSWER_STATES),
  text: z.string(),
  task: z.string().min(1).optional(),
  done: z.array(maintenanceChangeSchema),
  question: maintenanceQuestionSchema.nullable(),
  agents: z.array(maintenanceAgentSchema),
  opens: z.array(z.object({ label: z.string().min(1), to: maintenanceDoorSchema })),
  canRetry: z.boolean().optional(),
}) satisfies z.ZodType<MaintenanceAnswer>;

export const maintenanceMessageSchema = z.discriminatedUnion('from', [
  maintenanceWordsSchema, maintenanceAnswerSchema,
]) satisfies z.ZodType<MaintenanceMessage>;

export const maintenancePlanSchema = z.object({
  state: z.enum(['ready', 'none', 'room', 'away']),
  name: nullableText,
  provider: nullableText,
  model: nullableText,
  line: nullableText,
}) satisfies z.ZodType<MaintenancePlan>;

export const maintenanceChatSchema = z.object({
  id: z.string(),
  revision: z.number().int().nonnegative(),
  messages: z.array(maintenanceMessageSchema),
  plan: maintenancePlanSchema,
  examples: z.array(z.string()),
  previous: z.boolean(),
  elsewhere: z.array(z.object({ chat: z.string(), answer: maintenanceAnswerSchema })).optional(),
}) satisfies z.ZodType<MaintenanceChat>;

export const maintenancePreviousSchema = z.object({
  revision: z.number().int().nonnegative(),
  chats: z.array(z.object({ id: z.string(), text: z.string(), at: z.string(), state: z.enum(['asks', 'works']).nullable() })),
}) satisfies z.ZodType<MaintenancePrevious>;

export const rememberedSentenceSchema = z.object({ id: z.string(), text: z.string(), at: z.string() }) satisfies z.ZodType<RememberedSentence>;

export const rememberedAnswerSchema = z.object({ sentences: z.array(rememberedSentenceSchema) }) satisfies z.ZodType<RememberedAnswer>;

export const maintenanceEventSchema = z.object({ revision: z.number().int().nonnegative() }) satisfies z.ZodType<MaintenanceEvent>;

// ---- What the page sends ----

/** A name the page makes for something of its own. */
const pageId = z.string().uuid();
const givenId = z.string().min(1).max(200);

/** Whether this computer knows a time zone by that name. */
export function isZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const maintenanceSaySchema = z.object({
  chat: givenId,
  id: pageId,
  text: z.string().trim().min(1, 'Type something first.')
    .max(MAINTENANCE_WORDS_MAX, `Keep it to ${MAINTENANCE_WORDS_MAX.toLocaleString('en')} characters.`),
  about: maintenanceThingSchema.strict().nullable(),
  picks: z.object({ answer: givenId, option: givenId }).strict().optional(),
  saw: givenId.optional(),
  timeZone: z.string().max(100).refine(isZone, 'This time zone is not known here.'),
}).strict() satisfies z.ZodType<MaintenanceSay>;

/** `GET /api/maintenance?asked=<id>&asked=<id>` */
export const maintenanceAskedSchema = z.object({ asked: z.preprocess((value) => (typeof value === 'string' ? [value] : value), z.array(givenId).max(50).optional()) });

export const maintenanceStopSchema = z.object({ answer: givenId }).strict() satisfies z.ZodType<MaintenanceStop>;

export const maintenanceUndoSchema = z.object({
  answer: givenId,
  // All of an answer that the person said yes to can be more than one message makes by itself.
  changes: z.array(givenId).min(1).max(2_000),
}).strict() satisfies z.ZodType<MaintenanceUndo>;

export const maintenanceNewSchema = z.object({ chat: givenId }).strict() satisfies z.ZodType<MaintenanceNew>;

/** A sentence as it is kept: on one line, and otherwise as the person wrote it. */
const sentence = z.string().transform((value) => value.replace(/\s+/gu, ' ').trim()).pipe(z.string()
  .min(1, 'Type a sentence first.').max(REMEMBERED_MAX, `Keep it to ${REMEMBERED_MAX} characters.`));

export const rememberedTextSchema = z.object({ text: sentence }).strict();

export const rememberedNewSchema = rememberedTextSchema.extend({ id: pageId }) satisfies z.ZodType<RememberedNew, z.ZodTypeDef, unknown>;
