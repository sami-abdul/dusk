/**
 * Flow: a list that a program of the person's writes, with what is planned, how far each point is, and what waits for
 * an answer. The server reads the file, leaves out what it cannot read, and hands on the rest. `docs/flow.md` says how
 * the file itself looks.
 */

/** In the order of the bar on the page. */
export const FLOW_STATES = ['proven', 'built', 'being_built', 'waiting', 'stuck', 'not_started'] as const;
export type FlowPointState = (typeof FLOW_STATES)[number];

/** A question with its answers. The person can always answer in their own words too. */
export interface FlowQuestion {
  question: string;
  /** What the agent suggests, and why. */
  advice?: string;
  /** Each label is there once, and at most one answer is recommended. */
  answers: { label: string; recommended?: true }[];
  /** Which of the `threads` gets the answer, by its name. Without it the first one does. */
  to?: string;
}

/** A question that an agent asked and waits for. */
export interface FlowAsk extends FlowQuestion {
  /** What it is known by, and nothing else is: its text may get shorter while the agent works through what it is about. */
  id: string;
  /** When the agent asked. How long its point has not moved says nothing of that. */
  since?: string;
}

/** A question that stands on each entry with this reason, until an agent asks one of its own there. Nobody waits for it. */
export interface FlowStandardQuestion extends FlowQuestion {
  reason: string;
}

/** What a point and an open change have in common. Only the ID and the title are always there. */
export interface FlowEntry {
  id: string;
  title: string;
  /** Its number in the person's documents. Several points can share one. */
  number?: string;
  /** When it last moved. */
  since?: string;
  why?: { reason?: string; text?: string };
  link?: string;
  ask?: FlowAsk;
}

export interface FlowPoint extends FlowEntry {
  state: FlowPointState;
  /** Where it belongs: a part, or a product alone. Exactly one of the two is there. */
  part?: string;
  product?: string;
  /** The last step it has reached, one of its product's. */
  at?: string;
}

export interface FlowChange extends FlowEntry {
  group: string;
  /** The program gave up on it. */
  gaveUp?: true;
}

export interface FlowPart {
  id: string;
  name: string;
  /** Questions about the part as a whole. */
  asks?: FlowAsk[];
}

export interface FlowProduct {
  id: string;
  name: string;
  /** The way of its points, from the first step to the last. Each name is there once. */
  steps: string[];
  parts: FlowPart[];
  /** Questions about the product as a whole. */
  asks?: FlowAsk[];
}

export interface FlowGroup {
  id: string;
  name: string;
  advice: string;
}

/** The list as the server hands it on: each ID is there once, each place is known, each date is one, and each link is https. */
export interface FlowList {
  /** When the program wrote it. The snapshot has a newer time when nothing else changed since. */
  made: string;
  /** Which program wrote it. */
  from?: string;
  /** The threads in T3 that get the answers, in the order of the file. */
  threads: { name: string; id: string }[];
  products: FlowProduct[];
  points: FlowPoint[];
  questions: FlowStandardQuestion[];
  /** When the list of the open changes was made, if that is another time. */
  changesMade?: string;
  groups: FlowGroup[];
  changes: FlowChange[];
}

/** An entry of the file that was left out, and why, as a person reads it. */
export interface FlowUnread {
  /** Its ID, else its title, else a question mark. */
  id: string;
  why: string;
}

/** What `GET /api/flow` answers. */
export interface FlowReading {
  /** Which reading this is. It changes with everything but `made`, and is the same after a restart. */
  rev: string;
  list: FlowList;
  /** The first of them. `unreadCount` counts them all. */
  unread: FlowUnread[];
  unreadCount: number;
}

/** So long an answer stands. After that its question is open again, if it is still in the list. */
export const FLOW_ANSWER_STANDS_MS = 86_400_000;

/** Kept for Undo, on its way to T3, in the thread, or back because it did not get through. */
export const FLOW_ANSWER_STATES = ['waiting', 'going', 'sent', 'back'] as const;
export type FlowAnswerState = (typeof FLOW_ANSWER_STATES)[number];

/** What the person answered, as every open page shows it. Of one question or entry only the newest answer is there. */
export interface FlowAnswer {
  /** The ID that the page gave the press. */
  id: string;
  /** The question by its ID. Or the entry, where no agent asked. Exactly one of the two is there. */
  ask?: string;
  entry?: string;
  /** With `entry`: the reason that stood there. What they wrote belongs to that question alone, and `answerPlace` finds it only while it is still asked. */
  reason?: string;
  /** The pressed answer, by its label. */
  answer?: string;
  /** What the person typed. */
  words?: string;
  /** When they pressed. */
  at: string;
  state: FlowAnswerState;
  /** Why it came back, as a person reads it. */
  why?: string;
  /** With `back`: T3 gave no answer, so nobody knows whether it arrived. Without it nothing went out. */
  unsure?: true;
}

/** What the snapshot says of Flow. It is left out while there is no list, and then nothing of Flow shows anywhere. */
export interface FlowState {
  made: string;
  /** A page that holds another `rev` reads `GET /api/flow` again. */
  rev: string;
  answers: FlowAnswer[];
}

/** `POST /api/flow/answers`: a pressed answer, typed words, or both. */
export interface FlowAnswerRequest {
  /** The question and recipient on the card at the press. Absent on older pages. */
  asRead?: string;
  /** A new ID for each press. A second try of the same press has the same one, and counts once. */
  id: string;
  /** Exactly one of the two, as in `FlowAnswer`. */
  ask?: string;
  entry?: string;
  /** With `entry`: the reason that stood there, if there was one. A standard question is known by it, so an answer to one never counts for another. */
  reason?: string;
  answer?: string;
  words?: string;
}

/** `POST /api/flow/answers/undo` takes the ID of a press and says what became of it. After `undone` it never goes out. */
export type FlowAnswerFate = 'undone' | 'going' | 'sent' | 'back';
