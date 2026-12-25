/** Runtime schemas for `found-workstreams.ts`. */

import { z } from 'zod';
import {
  WORK_BUILD_STAGES, WORK_CONTEXT_MAX, WORK_HOLD_KINDS, WORK_NAME_MAX, WORK_PLACE_KINDS, WORKSTREAM_DISMISSALS, WORKSTREAM_STANDINGS,
  WORKSTREAM_WAIT_KINDS, WORKSTREAMS_WITHOUT_PLAN, pullBuild,
  type DismissedWorkstream, type FinishedReport, type FinishedWork, type FoundPullRequest, type FoundTask, type FoundWorkstream, type FoundWorkstreamDetail,
  type WorkAgent, type WorkBuild, type WorkBuildChange, type WorkBuildCounts, type WorkBuildsAnswer, type WorkGroup, type WorkGroupChange, type WorkGroupDetail,
  type WorkGroupMake, type WorkHold, type WorkMatter,
  type WorkMessage, type WorkMessageChange, type WorkMessagesAnswer, type WorkModule, type WorkPersonChange, type WorkPersonMatch, type WorkPlace, type WorkPlaceMove, type WorkProgress,
  type WorkReminderMade, type WorkReminderMake, type WorkReview, type WorkstreamChange, type WorkstreamDismiss, type WorkstreamMerge, type WorkstreamNeed,
  type WorkstreamsAnswer, type WorkstreamsChanged, type WorkstreamsFoundEvent, type WorkstreamsUndo, type WorkstreamWait,
} from './found-workstreams.js';
import { NEEDED_IS } from './needed.js';
import { trackerIssueSchema, trackerPullRequestSchema, trackerReadingSchema } from './workstreams.schema.js';

const count = z.number().int().nonnegative();
/** An address out of a tool, which the page makes a link of. Any other kind could run something. */
const webUrl = z.string().max(2_000).regex(/^https?:\/\/[^\s/]/i, 'Only http and https open from here.');
/** One that has a thread or an address in it, as long as an address of this server takes it. */
const longId = z.string().min(1).max(1_400);
const oneLine = z.string().regex(/^[^\r\n\v\f\u0085\u2028\u2029]*$/u, 'This stands on one line.');
const threadLink = z.string().startsWith('t3-thread://v2/');
/** What a message or a reminder is about, as `WorkMessage.about` names it. A bare key could be a task of two accounts. */
const aboutId = longId.regex(/^(?:workstream$|(?:task|thread):[^\s]|pull:https?:\/\/[^\s])/, 'Say which task or build this is about by its ID.');

export const workstreamNeedSchema = z.object({
  what: oneLine.min(1),
  now: z.boolean(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A day is written as 2026-12-29.').nullable(),
  at: z.string().datetime().nullable(),
  is: z.enum(NEEDED_IS),
  card: z.string().nullable(),
  about: z.string().nullable(),
  url: webUrl.nullable(),
}).refine(({ now, day, at }) => (now ? day === null && at === null : at === null || day !== null), 'What waits now has no day, and a moment has its day.') satisfies z.ZodType<WorkstreamNeed>;

export const workGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  hidden: z.boolean(),
  context: z.string().nullable(),
  loose: z.object({ tasks: count, pullRequests: count }),
  askCards: z.array(z.string()),
  nextNeeded: workstreamNeedSchema.nullable(),
  thenNeeded: z.array(workstreamNeedSchema),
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

export const workProgressSchema = z.object({ all: count, done: count, review: count, moving: count })
  .refine(({ all, done, review, moving }) => done + review + moving <= all, 'More tasks stand somewhere than there are.') satisfies z.ZodType<WorkProgress>;

export const workBuildCountsSchema = z.object({
  running: count, held: count, review: count, ready: count, idle: count, landed: count,
}) satisfies z.ZodType<WorkBuildCounts>;

export const finishedWorkSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  thread: z.string(),
  link: threadLink,
  machine: z.string(),
  what: oneLine.min(1),
  look: oneLine.nullable(),
  url: webUrl.nullable(),
  at: z.string(),
  by: z.enum(['plan', 'rule']),
}) satisfies z.ZodType<FinishedWork>;

export const finishedReportSchema = finishedWorkSchema.extend({ report: z.string().nullable() }) satisfies z.ZodType<FinishedReport>;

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
  apart: z.enum(WORKSTREAM_STANDINGS).exclude(['needs_you']),
  nextNeeded: workstreamNeedSchema.nullable(),
  thenNeeded: z.array(workstreamNeedSchema),
  status: z.string().nullable(),
  next: z.object({ text: z.string(), url: z.string().nullable() }).nullable(),
  waitsOn: z.array(z.string()),
  asks: count,
  askCards: z.array(z.string()),
  finished: z.array(finishedWorkSchema),
  counts: z.object({ threads: count, tasks: count, pullRequests: count }),
  progress: workProgressSchema.nullable(),
  stages: workBuildCountsSchema,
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
  about: z.string().nullable(),
}) satisfies z.ZodType<WorkstreamWait>;

export const foundTaskSchema = trackerIssueSchema.extend({
  mine: z.boolean(),
  module: z.string().nullable(),
  parent: z.string().nullable(),
  createdAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  doneAt: z.string().nullable(),
}) satisfies z.ZodType<FoundTask>;

export const foundPullRequestSchema = trackerPullRequestSchema.extend({ movedAt: z.string().nullable() }) satisfies z.ZodType<FoundPullRequest>;

export const workHoldSchema = z.object({
  kind: z.enum(WORK_HOLD_KINDS),
  on: z.string().nullable(),
  since: z.string().nullable(),
  url: webUrl.nullable(),
  card: z.string().nullable(),
}) satisfies z.ZodType<WorkHold>;

export const workReviewSchema = z.object({
  by: z.string(),
  agent: z.boolean(),
  said: z.enum(['approved', 'changes', 'commented', 'rounds']),
  at: z.string().nullable(),
  url: webUrl.nullable(),
  rounds: z.object({ count: count.positive(), found: count, fixed: count }).nullable(),
}).refine(({ said, rounds }) => (said === 'rounds') === (rounds !== null), 'Rounds have their numbers, and nothing else has any.') satisfies z.ZodType<WorkReview>;

export const workAgentSchema = z.object({
  ref: z.string(),
  title: z.string(),
  link: threadLink,
  machine: z.string(),
  model: z.string().nullable(),
  running: z.boolean(),
  ranAt: z.string().nullable(),
}) satisfies z.ZodType<WorkAgent>;

export const workBuildSchema = z.object({
  id: longId.regex(/^(?:pull:https?:\/\/|thread:)[^\s]/, 'A build goes by its pull request or by its thread.'),
  title: z.string(),
  stage: z.enum(WORK_BUILD_STAGES),
  holds: z.array(workHoldSchema),
  pull: z.object({ repository: z.string(), number: z.number().int().positive(), url: webUrl, draft: z.boolean(), author: z.string().nullable() }).nullable(),
  checks: z.enum(['passing', 'failing', 'running']).nullable(),
  reviews: z.array(workReviewSchema),
  reviewers: z.array(z.string()),
  agents: z.array(workAgentSchema),
  task: z.string().nullable(),
  taskId: z.string().nullable(),
  taskBy: z.enum(['tool', 'name', 'person']).nullable(),
  module: z.string().nullable(),
  startedAt: z.string().nullable(),
  movedAt: z.string().nullable(),
  landedAt: z.string().nullable(),
}).refine(({ id, pull }) => (pull ? id === pullBuild(pull.url) : id.startsWith('thread:')), 'A build with a pull request goes by it, and no other one does.')
  // The person can say that it has no task, so `taskBy` can stand alone.
  .refine(({ task, taskId, taskBy }) => (task === null) === (taskId === null) && (task === null ? taskBy === null || taskBy === 'person' : taskBy !== null), 'A build says which task it has, and how that is known.') satisfies z.ZodType<WorkBuild>;

export const workModuleSchema = z.object({
  id: z.string(),
  kind: z.enum(['task', 'milestone', 'module', 'thread']),
  name: z.string(),
  ref: z.string().nullable(),
  url: webUrl.nullable(),
  progress: workProgressSchema.nullable(),
  stages: workBuildCountsSchema,
}) satisfies z.ZodType<WorkModule>;

export const workBuildsAnswerSchema = z.object({
  builds: z.array(workBuildSchema),
  older: z.object({ landed: count, before: z.string() }).nullable(),
}) satisfies z.ZodType<WorkBuildsAnswer>;

export const foundWorkstreamDetailSchema = foundWorkstreamSchema.merge(workBuildsAnswerSchema).extend({
  finished: z.array(finishedReportSchema),
  finishedBefore: z.array(finishedWorkSchema),
  waits: z.array(workstreamWaitSchema),
  tasks: z.array(foundTaskSchema),
  pullRequests: z.array(foundPullRequestSchema),
  modules: z.array(workModuleSchema),
}) satisfies z.ZodType<FoundWorkstreamDetail>;

export const workMessageSchema = z.object({
  id: z.string(),
  about: z.string(),
  channel: z.string(),
  direction: z.enum(['in', 'out']),
  person: z.string().nullable(),
  text: oneLine,
  at: z.string(),
  conversation: z.string().nullable(),
  url: webUrl.nullable(),
  link: z.enum(['certain', 'proposed', 'confirmed']),
  why: z.string(),
}) satisfies z.ZodType<WorkMessage>;

export const workMatterSchema = z.object({
  abouts: z.array(z.string()).min(1),
  title: z.string(),
  ref: z.string().nullable(),
  url: webUrl.nullable(),
  waits: z.array(workstreamWaitSchema),
}) satisfies z.ZodType<WorkMatter>;

export const workPersonMatchSchema = z.object({
  id: z.string().min(1).max(200),
  login: oneLine.min(1),
  sender: oneLine.min(1),
}) satisfies z.ZodType<WorkPersonMatch>;

export const workMessagesAnswerSchema = z.object({
  messages: z.array(workMessageSchema),
  matters: z.array(workMatterSchema),
  people: z.array(workPersonMatchSchema),
}) satisfies z.ZodType<WorkMessagesAnswer>;

export const workReminderMadeSchema = z.object({ conversation: z.string() }) satisfies z.ZodType<WorkReminderMade>;

export const workGroupDetailSchema = workGroupSchema.extend({
  waits: z.array(workstreamWaitSchema),
  tasks: z.array(foundTaskSchema),
  pullRequests: z.array(foundPullRequestSchema),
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
    unread: z.boolean(),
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

export const workBuildChangeSchema = z.union([
  z.object({ task: id.nullable() }).strict(),
  z.object({ module: longId.nullable() }).strict(),
  z.object({ asFound: z.literal(true) }).strict(),
]) satisfies z.ZodType<WorkBuildChange>;

export const workMessageChangeSchema = z.union([
  z.object({ about: aboutId }).strict(),
  z.object({ link: z.enum(['confirmed', 'not_about_it']) }).strict(),
  z.object({ asFound: z.literal(true) }).strict(),
]) satisfies z.ZodType<WorkMessageChange>;

export const workPersonChangeSchema = z.union([
  z.object({ same: z.boolean() }).strict(),
  z.object({ asFound: z.literal(true) }).strict(),
]) satisfies z.ZodType<WorkPersonChange>;

export const workReminderMakeSchema = z.object({ about: aboutId, to: id }).strict() satisfies z.ZodType<WorkReminderMake>;

export const workstreamsUndoSchema = z.object({ undo: id }).strict() satisfies z.ZodType<WorkstreamsUndo>;
