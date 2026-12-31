/** The checked list and answers that cross the API. The file itself can be incomplete. */
import { z } from 'zod';
import {
  FLOW_ANSWER_STATES, FLOW_STATES, type FlowAnswer, type FlowAnswerFate, type FlowAnswerRequest,
  type FlowAsk, type FlowChange, type FlowEntry, type FlowGroup, type FlowList, type FlowPart, type FlowPoint,
  type FlowProduct, type FlowQuestion, type FlowReading, type FlowStandardQuestion, type FlowState, type FlowUnread,
} from './flow.js';

const text = z.string().min(1);
const yes = z.literal(true).optional();

export const flowQuestionSchema = z.object({
  question: text, advice: text.optional(), answers: z.array(z.object({ label: text, recommended: yes })), to: text.optional(),
}) satisfies z.ZodType<FlowQuestion>;

export const flowAskSchema = flowQuestionSchema.extend({ id: text, since: text.optional() }) satisfies z.ZodType<FlowAsk>;
export const flowStandardQuestionSchema = flowQuestionSchema.extend({ reason: text }) satisfies z.ZodType<FlowStandardQuestion>;

export const flowEntrySchema = z.object({
  id: text, title: text, number: text.optional(), since: text.optional(),
  why: z.object({ reason: text.optional(), text: text.optional() }).optional(),
  link: text.url().startsWith('https://').optional(), ask: flowAskSchema.optional(),
}) satisfies z.ZodType<FlowEntry>;

export const flowPointSchema = flowEntrySchema.extend({
  state: z.enum(FLOW_STATES), part: text.optional(), product: text.optional(), at: text.optional(),
}).refine((row) => !!row.part !== !!row.product) satisfies z.ZodType<FlowPoint>;

export const flowChangeSchema = flowEntrySchema.extend({ group: text, gaveUp: yes }) satisfies z.ZodType<FlowChange>;

export const flowPartSchema = z.object({
  id: text, name: text, asks: z.array(flowAskSchema).optional(),
}) satisfies z.ZodType<FlowPart>;

export const flowProductSchema = flowPartSchema.extend({
  steps: z.array(text), parts: z.array(flowPartSchema),
}) satisfies z.ZodType<FlowProduct>;

export const flowGroupSchema = z.object({ id: text, name: text, advice: z.string() }) satisfies z.ZodType<FlowGroup>;

export const flowListSchema = z.object({
  made: text, from: text.optional(), threads: z.array(z.object({ name: text, id: text })),
  products: z.array(flowProductSchema), points: z.array(flowPointSchema), questions: z.array(flowStandardQuestionSchema),
  changesMade: text.optional(), groups: z.array(flowGroupSchema), changes: z.array(flowChangeSchema),
}) satisfies z.ZodType<FlowList>;

export const flowUnreadSchema = z.object({ id: text, why: text }) satisfies z.ZodType<FlowUnread>;

export const flowReadingSchema = z.object({
  rev: text, list: flowListSchema, unread: z.array(flowUnreadSchema), unreadCount: z.number().int().nonnegative(),
}) satisfies z.ZodType<FlowReading>;

const press = z.object({
  id: text, ask: text.optional(), entry: text.optional(), answer: text.optional(), words: text.optional(),
});

export const flowAnswerRequestSchema = press.extend({ id: text.max(100), reason: text.optional(), asRead: z.string().regex(/^[a-f0-9]{64}$/).optional() }).refine((row) =>
  !!row.ask !== !!row.entry && !!(row.answer?.trim() || row.words?.trim())) satisfies z.ZodType<FlowAnswerRequest>;

export const flowAnswerSchema = press.extend({
  at: text, state: z.enum(FLOW_ANSWER_STATES), reason: text.optional(), why: text.optional(), unsure: yes,
}) satisfies z.ZodType<FlowAnswer>;

export const flowStateSchema = z.object({
  made: text, rev: text, answers: z.array(flowAnswerSchema),
}) satisfies z.ZodType<FlowState>;

export const flowAnswerFateSchema = z.enum(['undone', 'going', 'sent', 'back']) satisfies z.ZodType<FlowAnswerFate>;
