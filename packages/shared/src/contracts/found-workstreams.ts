import type { Needed } from './needed.js';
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
  /** The open asks of its threads that are in none of its workstreams, by the IDs of their cards. One without any group is in the first. */
  askCards: string[];
  /** When the person is needed next for what is in the group and in none of its workstreams, an ask of a thread too. */
  nextNeeded: WorkstreamNeed | null;
  /** As in `FoundWorkstream`. */
  thenNeeded: WorkstreamNeed[];
}

/**
 * How a workstream stands, the one that needs the person first. `done` is one in which an agent has finished something that
 * the person has not looked at yet, also while others are at work there. `waiting` is one that stands still until somebody
 * else does something. One thing that waits for somebody does not make it that, as long as anything else there goes on.
 */
export const WORKSTREAM_STANDINGS = ['needs_you', 'done', 'moving', 'waiting', 'quiet'] as const;
export type WorkstreamStanding = (typeof WORKSTREAM_STANDINGS)[number];

/**
 * When the person is needed next, and for what. It is a `WhenPoint` as it stands, so `when-needed.ts` says under which day
 * it belongs and in which words.
 */
export interface WorkstreamNeed {
  /** For what, in one short line. */
  what: string;
  /** An agent has stopped or a run has failed, and nobody gave a day, so it waits today. */
  now: boolean;
  /** The day, such as "2026-12-29". Null without one: it waits `now`, or it holds nobody up. */
  day: string | null;
  /** The moment. Null when only the day is known, and then no page shows a time. */
  at: string | null;
  /** `by`: until then at the latest. `from`: not before it. */
  is: Needed['is'];
  /** The card of the ask, which opens in the panel. Null when it is none. It can be one that the person put off. */
  card: string | null;
  /** The task or the pull request, as in `WorkstreamWait`. Null for an ask. */
  about: string | null;
  url: string | null;
}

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
  /** The task or the build that waits, as `WorkMessage.about` names it. Null when nobody knows. */
  about: string | null;
}

/**
 * How far something is. Only tasks of a tracker count, and never a cancelled one. A task that has steps counts through
 * its steps, so modules add up to their workstream. What is in neither of the last three is not begun.
 */
export interface WorkProgress {
  all: number;
  done: number;
  review: number;
  moving: number;
}

/**
 * Where a build stands, the first that fits. `landed`: it is merged. `held`: its agent waits for an answer, its tests
 * fail, it has a conflict or changes are asked for, and no agent of its own works on it. `running`: an agent works on it
 * now. `review`: it waits for a review. `ready`: it can land. `idle`: everything else. Here they are in the order to show
 * them.
 */
export const WORK_BUILD_STAGES = ['running', 'held', 'review', 'ready', 'idle', 'landed'] as const;
export type WorkBuildStage = (typeof WORK_BUILD_STAGES)[number];
/** How many builds are in each stage. `landed` counts those of the last 30 days. */
export type WorkBuildCounts = Record<WorkBuildStage, number>;
export const NO_BUILDS: Readonly<WorkBuildCounts> = { running: 0, held: 0, review: 0, ready: 0, idle: 0, landed: 0 };

/**
 * A piece of work that an agent has finished in a conversation of the person's, and that they have not looked at yet. A
 * conversation has one at most: a newer one takes the place of the older one.
 */
export interface FinishedWork {
  /** Of this one piece. The next one of the same conversation has another. */
  id: string;
  /** Its conversation, as the calls under `/api/threads` take it, on whichever machine it is. */
  threadId: string;
  /** The title of that conversation. */
  thread: string;
  /** `t3-thread://v2/<environmentId>/<threadId>`, as of a `WorkAgent`. */
  link: string;
  machine: string;
  /** What is finished, in one line. */
  what: string;
  /** How to look at it or try it, in one line. */
  look: string | null;
  /** Where to look, such as the pull request or the page. */
  url: string | null;
  /** When the agent said so. */
  at: string;
  /** Who says that it is finished: the plan, or the first look, which goes by what T3 knows for sure. */
  by: 'plan' | 'rule';
}

/** The same in the detail, with what the agent wrote. */
export interface FinishedReport extends FinishedWork {
  /** The whole message in which it says that it is done, as Markdown. Null when T3 no longer has it. */
  report: string | null;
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
  /** `needs_you` only when the person is needed there by today, on their clock as the server knows it, and else the same as `apart`. */
  standing: WorkstreamStanding;
  /** How it stands apart from what needs the person. A page that shows a need for a later day calmly says this beside it. */
  apart: Exclude<WorkstreamStanding, 'needs_you'>;
  /** The first of all that needs the person there, whenever that is: overdue, then what waits now, then by its time. Null when nothing does. */
  nextNeeded: WorkstreamNeed | null;
  /**
   * The next few after that one that are not overdue, one for each time, so that what is long overdue does not hide what is
   * still ahead. An hour can pass before the next look, and a page can live by another clock. So it is the page that says
   * which of them is next. Every question that has its time ahead is among them, since the panel has a line for each one that
   * the person put off.
   */
  thenNeeded: WorkstreamNeed[];
  /** Where it stands, in one line. What needs the person on a later day is in `nextNeeded` alone. Null when there is nothing to say. */
  status: string | null;
  /** Null when no task, pull request or ask names a next step. An ask or a review that holds nobody up today is none. */
  next: WorkstreamStep | null;
  /** Who holds it up while it is `waiting`, by first name, each once. Any other one has nobody here, and what waits for others in it is in its detail. */
  waitsOn: string[];
  /** How many asks of its threads are open in the Inbox. A thread that works on two workstreams counts in both. */
  asks: number;
  /** The cards of those asks, the most urgent first, so that a press on the number can open them there. */
  askCards: string[];
  /** The newest first, also when it needs the person first. */
  finished: FinishedWork[];
  counts: { threads: number; tasks: number; pullRequests: number };
  /** Null without a tracker, and when one was read only in part: then no number would be right. */
  progress: WorkProgress | null;
  stages: WorkBuildCounts;
  places: WorkPlace[];
  /** When anything last moved in it. */
  movedAt: string | null;
}

/**
 * Why the plan did not sort the list on screen. `no_t3`: there is no T3 on this computer to have a plan, which no
 * page speaks of. `not_agreed`: one is picked, and the person has not said yet that it may read the names. `off`:
 * tidying is off or paused, so nothing goes to a plan.
 */
export const WORKSTREAMS_WITHOUT_PLAN = ['no_t3', 'no_plan', 'not_agreed', 'off', 'no_room', 'no_answer'] as const;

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
  /** No look has been through since the start, also after one that failed. What the list then says of tasks and reviews is from before, or is not there yet. */
  unread: boolean;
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
  /** The ID of the `WorkModule` it is in. */
  module: string | null;
  parent: string | null;
  createdAt: string | null;
  startedAt: string | null;
  doneAt: string | null;
}

/** A pull request of a workstream or of a group. */
export interface FoundPullRequest extends TrackerPullRequest {
  /** When it last moved. Null when nobody said, as with one that only GitHub's own list has. */
  movedAt: string | null;
}

/** `GET /api/workstreams/:id`, read when one is opened. */
export interface FoundWorkstreamDetail extends FoundWorkstream, WorkBuildsAnswer {
  finished: FinishedReport[];
  /** What was finished there and no longer waits for a look: looked at, answered, or 14 days old. The newest first, ten at most. */
  finishedBefore: FinishedWork[];
  /** What waits, the person's own first. */
  waits: WorkstreamWait[];
  tasks: FoundTask[];
  /** All of them, those that belong to a task too. */
  pullRequests: FoundPullRequest[];
  /** The smaller builds inside it. */
  modules: WorkModule[];
}

// ---- Builds: a pull request with the threads that work on it, or a thread at work that has no pull request yet ----

/**
 * What holds a build back. `ask`: its agent waits for an answer in the Inbox. `task`: its task is held up in the tracker.
 * GitHub's tests are `checks`. A `review` or a `task` alone does not make its stage `held`.
 */
export const WORK_HOLD_KINDS = ['review', 'changes', 'checks', 'conflict', 'ask', 'task'] as const;

/** One thing that holds a build back. A build can have several, whatever its stage. */
export interface WorkHold {
  kind: (typeof WORK_HOLD_KINDS)[number];
  /** `you` or a first name, as in `WorkstreamWait`. Null when it waits on nobody in particular. */
  on: string | null;
  since: string | null;
  url: string | null;
  /** The card of an ask, which opens in the Inbox. */
  card: string | null;
}

/** What one reviewer said. */
export interface WorkReview {
  /** The first name, or what a reviewer that is no person is called. */
  by: string;
  agent: boolean;
  /** `rounds`: an agent looked several times, and wrote into the pull request what came of it. */
  said: 'approved' | 'changes' | 'commented' | 'rounds';
  at: string | null;
  url: string | null;
  /** Null for every other `said`. */
  rounds: { count: number; found: number; fixed: number } | null;
}

/** A thread that works on a build. One that only hands out work or reviews is none. */
export interface WorkAgent {
  /** `<environmentId>:<threadId>` */
  ref: string;
  title: string;
  /** `t3-thread://v2/<environmentId>/<threadId>`, as on a card. `useOpenInT3` makes a link of it. */
  link: string;
  machine: string;
  /** As a person says it, such as "Opus 5.6". */
  model: string | null;
  running: boolean;
  ranAt: string | null;
}

export interface WorkBuild {
  /** As `pullBuild` or `threadBuild` makes it. */
  id: string;
  title: string;
  stage: WorkBuildStage;
  /** All of them, the one to deal with first is first. */
  holds: WorkHold[];
  pull: { repository: string; number: number; url: string; draft: boolean; author: string | null } | null;
  /** Null when there are none, and when nobody knows. */
  checks: 'passing' | 'failing' | 'running' | null;
  /** The newest first. */
  reviews: WorkReview[];
  /** Who was asked and has not answered yet. */
  reviewers: string[];
  /** Its own thread first. */
  agents: WorkAgent[];
  /** The `issueKey` of its task, to show, and the `id`, to find it by. The task itself is not always in `tasks`. */
  task: string | null;
  taskId: string | null;
  /** How that is known: the tool says so, its key stands in a name, or the person said it. */
  taskBy: 'tool' | 'name' | 'person' | null;
  /** The ID of the `WorkModule` it is in. */
  module: string | null;
  startedAt: string | null;
  movedAt: string | null;
  landedAt: string | null;
}

/** A smaller build inside a workstream. `task` is one with steps, and `thread` one of the person's own that leads others. */
export interface WorkModule {
  /** That of a `task` is what `aboutTask` makes of it. */
  id: string;
  kind: 'task' | 'milestone' | 'module' | 'thread';
  name: string;
  /** The `issueKey` of that task, to show. */
  ref: string | null;
  url: string | null;
  /** Null for a thread, and where that of a `FoundWorkstream` would be. */
  progress: WorkProgress | null;
  stages: WorkBuildCounts;
}

/** `GET /api/workstreams/:id/builds?before=<date>`: those that landed before that date, the newest first. */
export interface WorkBuildsAnswer {
  /** In the detail: every open one, and those that landed in the last 30 days, 40 of these at most. */
  builds: WorkBuild[];
  /**
   * How many more have landed, and the date to ask for them with. Null when these are all. Those that landed at the same
   * moment come together, or the next answer would leave some of them out.
   */
  older: { landed: number; before: string } | null;
}

/**
 * `PATCH /api/workstreams/builds/:id`: the `id` of the task or the module it belongs to, or none. It holds at every later
 * look, until `asFound` leaves it to Dusk again.
 */
export type WorkBuildChange = { task: string | null } | { module: string | null } | { asFound: true };

/**
 * The ID of a pull request's build: its address in small letters, without what stands behind its number. That is the last
 * such number of the path, as an owner can be called "pull" and a repository "123-app".
 */
export const pullBuild = (url: string) => `pull:${url.toLowerCase().replace(/^([^?#]*\/(?:pull|pulls|merge_requests|pull-requests|pullrequest)\/\d+)(?!\d).*$/u, '$1')}`;
/** The ID of the build of a thread that has no pull request yet. `ref` is that of a `WorkAgent`. */
export const threadBuild = (ref: string) => `thread:${ref}`;
/** How `about` names a task: by its ID. Two accounts can each have an `ENG-12`, and a key changes when its task moves to another team. */
export const aboutTask = ({ id }: Pick<TrackerIssue, 'id'>) => `task:${id}`;

// ---- What was said about a matter ----

/** One message about a task or a build, over whichever channel. It is somebody's own text, and leaves Dusk nowhere. */
export interface WorkMessage {
  /** Of this message under this matter. One about two matters is there twice, each with an ID of its own to answer for. */
  id: string;
  /** A task as `aboutTask` names it, the ID of a build, or `workstream` for all of it. */
  about: string;
  /** As Comms names it. */
  channel: string;
  direction: 'in' | 'out';
  /** Whom it is from, or to when the person or an agent of theirs wrote it. */
  person: string | null;
  /** One line, without Markdown. */
  text: string;
  at: string;
  /** Opens it in Comms. Null when Dusk does not hold it any more. */
  conversation: string | null;
  /** In its own tool. */
  url: string | null;
  /** `proposed` until the person says that it is about this. */
  link: 'certain' | 'proposed' | 'confirmed';
  /** Why it stands here, such as "Written by Checkout: invoices" or "Names NW-131". */
  why: string;
}

/** What stands over messages: a task with its pull requests, or a pull request or a thread that has no task. */
export interface WorkMatter {
  /** Its parts that have messages here or wait on somebody, as `WorkMessage.about` names them. */
  abouts: string[];
  /** Of the task, or else of the pull request or the thread. */
  title: string;
  /** What the tool calls it, such as "NW-131" or "#214". Null for a thread. */
  ref: string | null;
  url: string | null;
  /** What of it waits on somebody else, each person once. Every one of them can get a reminder. */
  waits: WorkstreamWait[];
}

/** A login that a tool waits on and a sender in Comms that the plan believes is the same person, asked once. */
export interface WorkPersonMatch {
  id: string;
  /** As the tool names them, such as a GitHub login. */
  login: string;
  /** As Comms calls them. */
  sender: string;
}

/** `GET /api/workstreams/:id/messages` */
export interface WorkMessagesAnswer {
  /** The newest first. */
  messages: WorkMessage[];
  /** What they are about, the one with the newest message first, and then what waits on somebody without a message yet. */
  matters: WorkMatter[];
  /** Tool logins that wait here and may be somebody who wrote in Comms, each asked of the person once. */
  people: WorkPersonMatch[];
}

/**
 * `PATCH /api/workstreams/messages/:id`. What the person says here is never asked again. `asFound` takes it back, and
 * the message stands where Dusk found it, also one that they took off a matter.
 */
export type WorkMessageChange = { about: string } | { link: 'confirmed' | 'not_about_it' } | { asFound: true };

/** `PATCH /api/workstreams/people/:id`. Says whether a tool login is this sender in Comms, or takes that back. */
export type WorkPersonChange = { same: boolean } | { asFound: true };

/** `POST /api/workstreams/:id/reminders`: writes a draft to one of those that a matter waits on. */
export interface WorkReminderMake {
  about: string;
  /** The person, as `WorkstreamWait.on` or `WorkHold.on` names them. */
  to: string;
}

/** The draft of a reminder. Only the person sends it. */
export interface WorkReminderMade {
  /** Opens it in Comms, as with a message. */
  conversation: string;
}

/** `GET /api/workstreams/groups/:id`: what `loose` counts, read when that is opened. */
export interface WorkGroupDetail extends WorkGroup {
  waits: WorkstreamWait[];
  tasks: FoundTask[];
  pullRequests: FoundPullRequest[];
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

/**
 * Two calls about a finished piece have no shape of their own.
 *
 * `POST /api/workstreams/finished/:id/seen`: it looks good. That sends nothing to anybody. It answers as every change does,
 * with the `undo` that takes it back, and for a piece that is gone already with the list and no error.
 *
 * `POST /api/workstreams/finished/:id/reply`: what to change about it, for the agent. It takes a `finishedReplyRequestSchema`
 * and answers as the reply to a card does. Once T3 has the message, the piece ends.
 */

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
