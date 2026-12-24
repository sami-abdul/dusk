import type { TrackerIssue, TrackerPullRequest, TrackerReading } from './workstreams.js';

/**
 * What the person is working on, as Dusk found it over their machines, repositories and trackers.
 * Setup's workstreams step and the Workstreams page read this. The tracker board of `workstreams.ts`
 * and the thread rows called `Workstream` in `types.ts` are older and stay as they are.
 */

/** An area of work, such as a client or a product. One from the settings file is a context and has its ID. */
export interface WorkGroup {
  id: string;
  name: string;
  hidden: boolean;
  /** What the person wrote about it: what it is, what belongs to it, who is in it. It counts more than any title when Dusk sorts. */
  context: string | null;
  /**
   * How much is known to belong to the group and to none of its workstreams, such as a pull request without
   * an issue in a repository that several of them share. It stands under the group, never under a guess.
   */
  loose: { tasks: number; pullRequests: number };
}

/**
 * How a workstream stands, the one that needs the person first. `waiting` is one that stands still until somebody else does
 * something. One thing that waits for somebody does not make it that, as long as anything else there goes on.
 */
export const WORKSTREAM_STANDINGS = ['needs_you', 'moving', 'waiting', 'quiet'] as const;
export type WorkstreamStanding = (typeof WORKSTREAM_STANDINGS)[number];

/** `t3_project` is a T3 project that has no repository. One that has a repository is shown as that repository. */
export const WORK_PLACE_KINDS = ['repository', 'linear', 'plane', 't3_project'] as const;
export type WorkPlaceKind = (typeof WORK_PLACE_KINDS)[number];

/**
 * Which tasks of a project belong to a workstream when several workstreams share that project. `start`: those
 * whose title begins with the text and a colon. `name`: those whose title says the text anywhere. `chosen`:
 * those that the plan or the person picked one by one.
 */
export type WorkPlacePart = { by: 'start' | 'name'; text: string } | { by: 'chosen'; text: null };

/** Where a workstream lives. Threads are never listed as places. */
export interface WorkPlace {
  /** A repository that several workstreams share has the same ID in each. A part of a project has its own. */
  id: string;
  kind: WorkPlaceKind;
  /** As its own tool shows it. Here a repository's name is right. */
  name: string;
  url: string | null;
  /** Null when the whole place belongs to the workstream, and for every repository. */
  part: WorkPlacePart | null;
  /** Other workstreams live there too. */
  shared: boolean;
}

/** The next step in a workstream, and where it opens. */
export interface WorkstreamStep {
  text: string;
  url: string | null;
}

/**
 * `review`: a pull request waits for a review. `answer`: a task is held up. `late` and `due`: the day of
 * a task has passed, or is today.
 */
export const WORKSTREAM_WAIT_KINDS = ['review', 'answer', 'late', 'due'] as const;

/** One thing that waits in a workstream. The asks of its threads are not here: they are in the Inbox. */
export interface WorkstreamWait {
  /** `you` for the person, or else the first name of whoever it waits on. */
  on: string;
  kind: (typeof WORKSTREAM_WAIT_KINDS)[number];
  /** The title of the task or the pull request. */
  text: string;
  /** What its tool calls it, such as "NW-131" or "#214". */
  ref: string | null;
  /** When it last moved, or the day it was due. */
  since: string | null;
  url: string | null;
}

/** One thing the person is working on. */
export interface FoundWorkstream {
  /** Stays the same for good. It is never made from the name. */
  id: string;
  groupId: string;
  /** What the person would call it when they talk to a colleague, such as "Patient app". */
  name: string;
  /** Who gave it that name. */
  namedBy: 'person' | 'plan' | 'rule';
  /** What it is, in one sentence. Null when no tool describes it. */
  about: string | null;
  /** What the person wrote about it themself. It counts more than titles, repositories and projects when Dusk sorts. */
  context: string | null;
  pinned: boolean;
  /**
   * When it came back by itself, because the person wrote there again after they dismissed it as out of date. The page
   * says so once for each time. Null for every other one.
   */
  backSince: string | null;
  standing: WorkstreamStanding;
  /** Where it stands, in one line. Null when there is nothing to say. */
  status: string | null;
  /** Null when no task, pull request or ask names a next step. */
  next: WorkstreamStep | null;
  /** Who holds it up while it is `waiting`, by first name, each once. Any other one has nobody here, and what waits for others in it is in its detail. */
  waitsOn: string[];
  /** How many asks of its threads are open in the Inbox. A thread that works on two workstreams counts in both. */
  asks: number;
  /** The cards of those asks, the most urgent first, so that a press on the number can open them there. */
  askCards: string[];
  counts: { threads: number; tasks: number; pullRequests: number };
  places: WorkPlace[];
  /** When anything last moved in it. */
  movedAt: string | null;
}

/**
 * Why the plan did not sort the list on screen. `not_agreed`: one is picked, and the person has not said
 * yet that it may read the names. `off`: tidying is off or paused, so nothing goes to a plan.
 */
export const WORKSTREAMS_WITHOUT_PLAN = ['no_plan', 'not_agreed', 'off', 'no_room', 'no_answer'] as const;

/**
 * Why the person took one out of the list. `out_of_date`: it is over, and comes back only when they write there again.
 * `duplicate`: it is another one, and all of it went there. `wrong`: it is no piece of work, and its parts are free again.
 */
export const WORKSTREAM_DISMISSALS = ['out_of_date', 'duplicate', 'wrong'] as const;

/** One that the person took out of the list. It keeps its ID, also when it comes back. */
export interface DismissedWorkstream {
  id: string;
  name: string;
  /** It is among the groups of the answer. */
  groupId: string;
  why: (typeof WORKSTREAM_DISMISSALS)[number];
  /** The one that a duplicate went into. Null for the other two. */
  of: string | null;
  at: string;
}

export interface WorkstreamsFinding {
  /**
   * `never`: nothing was looked for yet. `reading`: the machines and trackers are read. `asking`: the plan
   * sorts and names. `done` and `failed` are about the last look, and the list of the look before stays.
   */
  state: 'never' | 'reading' | 'asking' | 'done' | 'failed';
  /** Who sorted the list on screen. Null while there is none. */
  by: 'plan' | 'rules' | null;
  /** The plan's name, while it is asked and after it sorted. */
  plan: string | null;
  /** Null when the plan sorted the list, and as long as nobody can tell. */
  reason: (typeof WORKSTREAMS_WITHOUT_PLAN)[number] | null;
  /** The same in words for the person, with what they can do about it. */
  note: string | null;
  foundAt: string | null;
  /** Machines whose threads have not arrived since the start, by name. Their work stands as it was last seen. */
  missing: string[];
}

/** `GET /api/workstreams`, and what every change answers with. */
export interface WorkstreamsAnswer {
  /** In the order to show them. Hidden ones too, and ones that nothing is in. */
  groups: WorkGroup[];
  /** In the order to show them within their group. */
  workstreams: FoundWorkstream[];
  /** Those that the person took out of the list, the last one first. They count nowhere else. */
  dismissed: DismissedWorkstream[];
  finding: WorkstreamsFinding;
  /** What GitHub, Linear and Plane said at their last read, and which of them could not be read. */
  tools: TrackerReading;
  /** How many threads and projects came since and wait for the next look. */
  unsorted: number;
}

/**
 * `workstreams_found` on the live stream: the list changed, or how far the finding is. An open window then
 * reads `GET /api/workstreams` again.
 */
export interface WorkstreamsFoundEvent {
  state: WorkstreamsFinding['state'];
}

/** What a change of the person's answers with. */
export interface WorkstreamsChanged extends WorkstreamsAnswer {
  /** The ID of the group or workstream that this call made. */
  made?: string;
  /** Takes this change back, sent to `POST /api/workstreams/undo`, until the next one. Not there when the call changed nothing. */
  undo?: string;
}

export interface FoundTask extends TrackerIssue {
  /** Whether it is the person's own, as in the Inbox. */
  mine: boolean;
}

/** `GET /api/workstreams/:id`, read when one is opened. */
export interface FoundWorkstreamDetail extends FoundWorkstream {
  /** What waits, the person's own first. */
  waits: WorkstreamWait[];
  tasks: FoundTask[];
  /** All of them, those that belong to a task too. */
  pullRequests: TrackerPullRequest[];
}

/** `GET /api/workstreams/groups/:id`: what `loose` counts, read when that is opened. */
export interface WorkGroupDetail extends WorkGroup {
  waits: WorkstreamWait[];
  tasks: FoundTask[];
  pullRequests: TrackerPullRequest[];
}

/** The longest name of a workstream or a group. */
export const WORK_NAME_MAX = 60;
/** The longest text of the person's about one. */
export const WORK_CONTEXT_MAX = 2_000;

/** The person's own words about a workstream or a group. An empty text is the same as null. */
interface ContextChange {
  context?: string | null;
  /**
   * The text that the person saw when they began to write. It has to go with every `context`. When another one is stored
   * by then, the change is refused with status 409 and nothing of it is kept, so that two windows never overwrite each
   * other without a word.
   */
  contextWas?: string | null;
}

/** `PATCH /api/workstreams/:id`. Only what it names changes. */
export interface WorkstreamChange extends ContextChange {
  /** Null goes back to the name that Dusk found. */
  name?: string | null;
  groupId?: string;
  /** Moves it into a new group of this name, in place of `groupId`. */
  newGroup?: string;
  pinned?: boolean;
}

/** `POST /api/workstreams/:id/dismiss`. One that is gone already answers with the list, and with no error. */
export type WorkstreamDismiss = { why: 'out_of_date' | 'wrong' } | { why: 'duplicate'; of: string };

/** `POST /api/workstreams/:id/merge`. Everything of that workstream goes into this one, as with a duplicate. */
export interface WorkstreamMerge {
  into: string;
}

/**
 * `PATCH /api/workstreams/places/:placeId`: into another workstream, or into a new one. A repository that several
 * share then belongs to that one alone.
 */
export type WorkPlaceMove = { workstreamId: string } | { newName: string; groupId: string } | { newName: string; newGroup: string };

/** `POST /api/workstreams/groups` */
export interface WorkGroupMake {
  name: string;
}

/** `PATCH /api/workstreams/groups/:id` */
export interface WorkGroupChange extends ContextChange {
  name?: string;
  hidden?: boolean;
}

/** `POST /api/workstreams/undo` */
export interface WorkstreamsUndo {
  undo: string;
}
