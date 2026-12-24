/** Runtime schemas for `comms.ts`. */

import { z } from 'zod';
import {
  COMMS_CHANNEL_GROUPS, COMMS_NEXT_MOVES, COMMS_SEND_WAYS,
  type CommsAbout, type CommsCall, type CommsOpenPoint, type CommsPerson, type CommsPersonConversation, type CommsSummary,
} from './comms.js';

const nullableText = z.string().nullable();

export const commsPersonConversationSchema = z.object({
  itemId: z.string(),
  kind: z.enum(['chat', 'draft', 'call']),
  channel: z.string(),
  channelGroup: z.enum(COMMS_CHANNEL_GROUPS),
  subject: nullableText,
  account: nullableText,
  lastActivityAt: nullableText,
  next: z.enum(COMMS_NEXT_MOVES),
  canSend: z.enum(COMMS_SEND_WAYS),
  groupId: nullableText.optional(),
  archived: z.literal(true).optional(),
}) satisfies z.ZodType<CommsPersonConversation>;

export const commsPersonSchema = z.object({
  id: z.string(),
  kind: z.enum(['person', 'group']),
  name: z.string(),
  workspace: z.string(),
  conversations: z.array(commsPersonConversationSchema),
  olderConversations: z.number().optional(),
  lastActivityAt: nullableText,
  lastLine: z.object({
    fromYou: z.boolean(),
    text: z.string(),
    sender: nullableText,
    unsent: z.boolean(),
  }).nullable(),
  next: z.enum(COMMS_NEXT_MOVES),
  waitingSince: nullableText,
}) satisfies z.ZodType<CommsPerson>;

export const commsOpenPointSchema = z.object({
  id: z.string(),
  text: z.string(),
  at: nullableText,
  itemId: z.string(),
  messageId: nullableText,
}) satisfies z.ZodType<CommsOpenPoint>;

const commsCallSchema = z.object({
  itemId: nullableText,
  title: z.string(),
  at: nullableText,
  line: nullableText,
}) satisfies z.ZodType<CommsCall>;

export const commsSummarySchema = z.object({
  text: z.string(),
  waitingOnYou: z.array(commsOpenPointSchema),
  waitingOnThem: z.array(commsOpenPointSchema),
  madeAt: z.string(),
  madeBy: z.string(),
  upToMessageId: z.string(),
}) satisfies z.ZodType<CommsSummary>;

export const commsAboutSchema = z.object({
  personId: z.string(),
  status: z.object({ line: z.string(), since: nullableText, tone: z.enum(['attention', 'calm']) }),
  facts: z.array(z.object({
    label: z.string(),
    value: z.string(),
    at: z.string().optional(),
    tone: z.literal('attention').optional(),
    href: z.string().optional(),
  })),
  waitingOnYou: z.array(commsOpenPointSchema),
  waitingOnThem: z.array(commsOpenPointSchema),
  draft: z.object({ itemId: z.string(), state: z.string(), madeAt: z.string(), line: z.string() }).nullable(),
  calls: z.object({ next: commsCallSchema.nullable(), last: commsCallSchema.nullable() }),
  work: z.array(z.object({
    kind: z.enum(['thread', 'issue', 'pull_request']),
    title: z.string(),
    state: z.string(),
    link: nullableText,
    at: nullableText,
    threadId: z.string().optional(),
  })),
  summary: commsSummarySchema.nullable(),
}) satisfies z.ZodType<CommsAbout>;
