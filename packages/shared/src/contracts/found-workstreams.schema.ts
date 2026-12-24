/** Runtime schemas for `found-workstreams.ts`. */

import { z } from 'zod';
import {
  WORK_NAME_MAX, WORK_PLACE_KINDS, WORKSTREAM_STANDINGS, WORKSTREAMS_WITHOUT_PLAN,
  type FoundWorkstream, type FoundWorkstreamDetail, type WorkGroup, type WorkGroupChange, type WorkGroupMake,
  type WorkPlace, type WorkPlaceMove, type WorkstreamChange, type WorkstreamMerge, type WorkstreamsAnswer,
  type WorkstreamsChanged, type WorkstreamsFoundEvent, type WorkstreamsUndo,
} from './found-workstreams.js';
import { trackerIssueSchema, trackerPullRequestSchema } from './workstreams.schema.js';

const count = z.number().int().nonnegative();

export const workGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  hidden: z.boolean(),
}) satisfies z.ZodType<WorkGroup>;

export const workPlaceSchema = z.object({
  id: z.string(),
  kind: z.enum(WORK_PLACE_KINDS),
  name: z.string(),
  url: z.string().nullable(),
}) satisfies z.ZodType<WorkPlace>;

export const foundWorkstreamSchema = z.object({
  id: z.string(),
  groupId: z.string(),
  name: z.string(),
  namedBy: z.enum(['person', 'plan', 'rule']),
  pinned: z.boolean(),
  hidden: z.boolean(),
  standing: z.enum(WORKSTREAM_STANDINGS),
  status: z.string().nullable(),
  next: z.string().nullable(),
  waitsOn: z.array(z.string()),
  asks: count,
  askCards: z.array(z.string()),
  counts: z.object({ threads: count, tasks: count, pullRequests: count }),
  places: z.array(workPlaceSchema),
  movedAt: z.string().nullable(),
}) satisfies z.ZodType<FoundWorkstream>;

export const foundWorkstreamDetailSchema = foundWorkstreamSchema.extend({
  tasks: z.array(trackerIssueSchema),
  pullRequests: z.array(trackerPullRequestSchema),
}) satisfies z.ZodType<FoundWorkstreamDetail>;

const state = z.enum(['never', 'reading', 'asking', 'done', 'failed']);

export const workstreamsFoundEventSchema = z.object({ state }) satisfies z.ZodType<WorkstreamsFoundEvent>;

export const workstreamsAnswerSchema = z.object({
  groups: z.array(workGroupSchema),
  workstreams: z.array(foundWorkstreamSchema),
  finding: z.object({
    state,
    by: z.enum(['plan', 'rules']).nullable(),
    plan: z.string().nullable(),
    reason: z.enum(WORKSTREAMS_WITHOUT_PLAN).nullable(),
    note: z.string().nullable(),
    foundAt: z.string().nullable(),
    missing: z.array(z.string()),
  }),
  unsorted: count,
}) satisfies z.ZodType<WorkstreamsAnswer>;

export const workstreamsChangedSchema = workstreamsAnswerSchema.extend({
  made: z.string().optional(),
  undo: z.string().optional(),
}) satisfies z.ZodType<WorkstreamsChanged>;

// ---- What the person sends ----

/** A name as it is kept: on one line, with single spaces, also when it was pasted with tabs or line breaks. */
const name = z.string()
  .transform((value) => value.replace(/\s+/gu, ' ').trim())
  .pipe(z.string().min(1, 'Type a name first.').max(WORK_NAME_MAX, `Keep the name to ${WORK_NAME_MAX} characters.`)
    .refine((value) => !/\p{Cc}/u.test(value), 'A name cannot hold control characters.'));
const id = z.string().min(1).max(200);

export const workstreamChangeSchema = z.object({
  name: name.nullable().optional(),
  groupId: id.optional(),
  pinned: z.boolean().optional(),
  hidden: z.boolean().optional(),
}).strict() satisfies z.ZodType<WorkstreamChange, z.ZodTypeDef, unknown>;

export const workstreamMergeSchema = z.object({ into: id }).strict() satisfies z.ZodType<WorkstreamMerge>;

export const workPlaceMoveSchema = z.union([
  z.object({ workstreamId: id }).strict(),
  z.object({ newName: name, groupId: id }).strict(),
]) satisfies z.ZodType<WorkPlaceMove, z.ZodTypeDef, unknown>;

export const workGroupMakeSchema = z.object({ name }).strict() satisfies z.ZodType<WorkGroupMake, z.ZodTypeDef, unknown>;

export const workGroupChangeSchema = z.object({
  name: name.optional(),
  hidden: z.boolean().optional(),
}).strict() satisfies z.ZodType<WorkGroupChange, z.ZodTypeDef, unknown>;

export const workstreamsUndoSchema = z.object({ undo: id }).strict() satisfies z.ZodType<WorkstreamsUndo>;
