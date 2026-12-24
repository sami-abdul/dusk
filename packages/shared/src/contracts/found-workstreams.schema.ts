/** Runtime schemas for `found-workstreams.ts`. */

import { z } from 'zod';
import {
  WORK_CONTEXT_MAX, WORK_NAME_MAX, WORK_PLACE_KINDS, WORKSTREAM_DISMISSALS, WORKSTREAM_STANDINGS, WORKSTREAM_WAIT_KINDS, WORKSTREAMS_WITHOUT_PLAN,
  type DismissedWorkstream, type FoundTask, type FoundWorkstream, type FoundWorkstreamDetail, type WorkGroup, type WorkGroupChange,
  type WorkGroupDetail, type WorkGroupMake, type WorkPlace, type WorkPlaceMove, type WorkstreamChange, type WorkstreamDismiss, type WorkstreamMerge,
  type WorkstreamsAnswer, type WorkstreamsChanged, type WorkstreamsFoundEvent, type WorkstreamsUndo,
  type WorkstreamWait,
} from './found-workstreams.js';
import { trackerIssueSchema, trackerPullRequestSchema, trackerReadingSchema } from './workstreams.schema.js';

const count = z.number().int().nonnegative();

export const workGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  hidden: z.boolean(),
  context: z.string().nullable(),
  loose: z.object({ tasks: count, pullRequests: count }),
}) satisfies z.ZodType<WorkGroup>;

export const workPlaceSchema = z.object({
  id: z.string(),
  kind: z.enum(WORK_PLACE_KINDS),
  name: z.string(),
  url: z.string().nullable(),
  part: z.union([
    z.object({ by: z.enum(['start', 'name']), text: z.string().trim().min(1) }),
    z.object({ by: z.literal('chosen'), text: z.null() }),
  ]).nullable(),
  shared: z.boolean(),
}) satisfies z.ZodType<WorkPlace>;

export const foundWorkstreamSchema = z.object({
  id: z.string(),
  groupId: z.string(),
  name: z.string(),
  namedBy: z.enum(['person', 'plan', 'rule']),
  about: z.string().nullable(),
  context: z.string().nullable(),
  pinned: z.boolean(),
  backSince: z.string().nullable(),
  standing: z.enum(WORKSTREAM_STANDINGS),
  status: z.string().nullable(),
  next: z.object({ text: z.string(), url: z.string().nullable() }).nullable(),
  waitsOn: z.array(z.string()),
  asks: count,
  askCards: z.array(z.string()),
  counts: z.object({ threads: count, tasks: count, pullRequests: count }),
  places: z.array(workPlaceSchema),
  movedAt: z.string().nullable(),
}) satisfies z.ZodType<FoundWorkstream>;

export const workstreamWaitSchema = z.object({
  on: z.string(),
  kind: z.enum(WORKSTREAM_WAIT_KINDS),
  text: z.string(),
  ref: z.string().nullable(),
  since: z.string().nullable(),
  url: z.string().nullable(),
}) satisfies z.ZodType<WorkstreamWait>;

export const foundTaskSchema = trackerIssueSchema.extend({ mine: z.boolean() }) satisfies z.ZodType<FoundTask>;

export const foundWorkstreamDetailSchema = foundWorkstreamSchema.extend({
  waits: z.array(workstreamWaitSchema),
  tasks: z.array(foundTaskSchema),
  pullRequests: z.array(trackerPullRequestSchema),
}) satisfies z.ZodType<FoundWorkstreamDetail>;

export const workGroupDetailSchema = workGroupSchema.extend({
  waits: z.array(workstreamWaitSchema),
  tasks: z.array(foundTaskSchema),
  pullRequests: z.array(trackerPullRequestSchema),
}) satisfies z.ZodType<WorkGroupDetail>;

const state = z.enum(['never', 'reading', 'asking', 'done', 'failed']);

export const workstreamsFoundEventSchema = z.object({ state }) satisfies z.ZodType<WorkstreamsFoundEvent>;

export const dismissedWorkstreamSchema = z.object({
  id: z.string(),
  name: z.string(),
  groupId: z.string(),
  why: z.enum(WORKSTREAM_DISMISSALS),
  of: z.string().nullable(),
  at: z.string(),
}) satisfies z.ZodType<DismissedWorkstream>;

export const workstreamsAnswerSchema = z.object({
  groups: z.array(workGroupSchema),
  workstreams: z.array(foundWorkstreamSchema),
  dismissed: z.array(dismissedWorkstreamSchema),
  finding: z.object({
    state,
    by: z.enum(['plan', 'rules']).nullable(),
    plan: z.string().nullable(),
    reason: z.enum(WORKSTREAMS_WITHOUT_PLAN).nullable(),
    note: z.string().nullable(),
    foundAt: z.string().nullable(),
    missing: z.array(z.string()),
  }),
  tools: trackerReadingSchema,
  unsorted: count,
}) satisfies z.ZodType<WorkstreamsAnswer>;

export const workstreamsChangedSchema = workstreamsAnswerSchema.extend({
  made: z.string().optional(),
  undo: z.string().optional(),
}) satisfies z.ZodType<WorkstreamsChanged>;

// ---- What the person sends ----

/**
 * Characters that show nothing and that no script or emoji needs, as pages often have them in between letters. Tags can
 * spell a whole sentence that only a model reads, and so can the long row of variation selectors. The flag of Wales and
 * its like need a few tags, and a Chinese character one selector.
 */
const INVISIBLE = /[\u00AD\u200B\u200E\u200F\u2060-\u2064\uFEFF]|(?<!\p{Script=Han})[\u{E0100}-\u{E01EF}]|(?<!\u{1F3F4}[\u{E0061}-\u{E007A}]{0,6})[\u{E0000}-\u{E007F}]/gu;
/** Shows nothing either, or turns the letters after it around. */
const UNREADABLE = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;
/** At least one character that a person can see. The fillers of Hangul and the empty Braille cell count as letters and signs, but are blank. */
const READABLE = /(?![\u115F\u1160\u2800\u3164\uFFA0])[\p{L}\p{N}\p{P}\p{S}]/u;
/** A name as it is kept: on one line, with single spaces, also when it was pasted with tabs or line breaks. */
const name = z.string()
  .transform((value) => value.replace(INVISIBLE, '').replace(/\s+/gu, ' ').trim())
  .pipe(z.string()
    .refine((value) => READABLE.test(value), 'Type a name first.')
    .refine((value) => !UNREADABLE.test(value), 'This name holds characters that nobody can see. Type it instead of pasting it.')
    .refine((value) => value.length <= WORK_NAME_MAX, `Keep the name to ${WORK_NAME_MAX} characters.`));
const id = z.string().min(1).max(200);
/** Every way a program breaks a line, such as the soft break that slides paste as a vertical tab. */
const LINE_BREAK = /\r\n?|[\v\f\u0085\u2028\u2029]/gu;
/** A text as it is kept: with its lines, and without what nobody can see. One that shows nothing is no text. */
const context = z.string()
  .transform((value) => value.replace(LINE_BREAK, '\n').replace(INVISIBLE, '').replace(/[^\P{Cc}\n\t]|[\u202A-\u202E\u2066-\u2069]/gu, '').trim())
  .transform((value) => (READABLE.test(value) ? value : null))
  .refine((value) => (value?.length ?? 0) <= WORK_CONTEXT_MAX, `Keep it to ${WORK_CONTEXT_MAX.toLocaleString('en')} characters.`);
const contextChange = { context: context.nullable().optional(), contextWas: context.nullable().optional() };
/** Without the text that was there, one window could write over another and nobody would know. */
const saysWhatWas = (change: Pick<WorkGroupChange, 'context' | 'contextWas'>) => change.context === undefined || change.contextWas !== undefined;
const unsaid = { message: 'Send the context that was there before too.', path: ['contextWas'] };

export const workstreamChangeSchema = z.object({
  name: name.nullable().optional(),
  groupId: id.optional(),
  newGroup: name.optional(),
  pinned: z.boolean().optional(),
  ...contextChange,
}).strict().refine(({ groupId, newGroup }) => groupId === undefined || newGroup === undefined, {
  message: 'Send a group or the name of a new one, not both.', path: ['newGroup'],
}).refine(saysWhatWas, unsaid) satisfies z.ZodType<WorkstreamChange, z.ZodTypeDef, unknown>;

export const workstreamDismissSchema = z.discriminatedUnion('why', [
  z.object({ why: z.enum(['out_of_date', 'wrong']) }).strict(),
  z.object({ why: z.literal('duplicate'), of: id }).strict(),
]) satisfies z.ZodType<WorkstreamDismiss>;

export const workstreamMergeSchema = z.object({ into: id }).strict() satisfies z.ZodType<WorkstreamMerge>;

export const workPlaceMoveSchema = z.union([
  z.object({ workstreamId: id }).strict(),
  z.object({ newName: name, groupId: id }).strict(),
  z.object({ newName: name, newGroup: name }).strict(),
]) satisfies z.ZodType<WorkPlaceMove, z.ZodTypeDef, unknown>;

export const workGroupMakeSchema = z.object({ name }).strict() satisfies z.ZodType<WorkGroupMake, z.ZodTypeDef, unknown>;

export const workGroupChangeSchema = z.object({
  name: name.optional(),
  hidden: z.boolean().optional(),
  ...contextChange,
}).strict().refine(saysWhatWas, unsaid) satisfies z.ZodType<WorkGroupChange, z.ZodTypeDef, unknown>;

export const workstreamsUndoSchema = z.object({ undo: id }).strict() satisfies z.ZodType<WorkstreamsUndo>;
