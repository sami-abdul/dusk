/** Runtime schemas for `workstreams.ts`. */

import { z } from 'zod';
import type {
  TrackerIssue, TrackerPullRequest, TrackerReading, TrackerSnapshot, TrackerWorkstream, WorkstreamContextUpdate,
  WorkstreamsUpdatedEvent,
} from './workstreams.js';

const source = z.enum(['plane', 'linear', 'github']);

export const trackerPullRequestSchema = z.object({
  repository: z.string(),
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  reviewers: z.array(z.string()),
  pills: z.array(z.object({
    kind: z.enum([
      'review_by_you', 'blocked_on_reviewer', 'changes_requested', 'checks_failing', 'conflicts',
      'review_required', 'approved', 'draft', 'ready_to_merge', 'open',
    ]),
    label: z.string(),
  })),
}) satisfies z.ZodType<TrackerPullRequest>;

export const trackerIssueSchema = z.object({
  id: z.string(),
  issueKey: z.string(),
  title: z.string(),
  url: z.string(),
  stateName: z.string(),
  stateGroup: z.enum(['backlog', 'unstarted', 'started', 'completed', 'cancelled']),
  stateColor: z.string().nullable(),
  priority: z.string(),
  assigneeName: z.string().nullable(),
  labels: z.array(z.string()),
  updatedAt: z.string().nullable(),
  dueDate: z.string().nullable(),
  pullRequests: z.array(trackerPullRequestSchema),
  parent: z.string().nullish(),
  milestone: z.object({ id: z.string(), name: z.string() }).nullish(),
  createdAt: z.string().nullish(),
  startedAt: z.string().nullish(),
  doneAt: z.string().nullish(),
}) satisfies z.ZodType<TrackerIssue>;

export const trackerWorkstreamSchema = z.object({
  id: z.string(),
  title: z.string(),
  parent: z.string().nullable(),
  tracker: source,
  workspaceId: z.string(),
  workspaceLabel: z.string(),
  contextId: z.string(),
  contextLabel: z.string(),
  issues: z.array(trackerIssueSchema),
  unmatchedPrs: z.array(trackerPullRequestSchema),
}) satisfies z.ZodType<TrackerWorkstream>;

export const trackerReadingSchema = z.object({
  configured: z.array(source),
  syncedAt: z.string().nullable(),
  unavailable: z.array(source),
  signedOut: z.array(source).optional(),
  reading: z.array(source).optional(),
  unreadable: z.object({ plane: z.number().int(), linear: z.number().int() }).partial().optional(),
}) satisfies z.ZodType<TrackerReading>;

export const trackerSnapshotSchema = trackerReadingSchema.extend({
  workstreams: z.array(trackerWorkstreamSchema),
}) satisfies z.ZodType<TrackerSnapshot>;

export const workstreamContextUpdateSchema = z.object(
  { contextId: z.string().nullable() },
  { errorMap: () => ({ message: 'Send { contextId }, or null for the default.' }) }
).strict() satisfies z.ZodType<WorkstreamContextUpdate>;

export const workstreamsUpdatedEventSchema = z.object({
  changed: z.array(z.object({ id: z.string(), contextId: z.string(), contextLabel: z.string() })),
  syncedAt: z.string().nullable(),
  reload: z.boolean().optional(),
  disconnected: z.array(source).optional(),
}) satisfies z.ZodType<WorkstreamsUpdatedEvent>;
