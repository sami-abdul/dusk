/**
 * The maintenance agent: the plan that the person picked for tidying, which they can write to. It reads their words and says
 * what is to be done, from a fixed list. The server does it, through the same functions as the person's own press.
 *
 * The plan writes the text of an answer and the options of a question. Every line about what was done comes from the server,
 * so it never says that something is done which is not.
 */

/** The longest message to it. */
export const MAINTENANCE_WORDS_MAX = 4_000;
/** How many changes one message makes at most. When it takes more of them, it names them and asks first. */
export const MAINTENANCE_CHANGES_MAX = 25;

/** What these words answer a yes or no question with, when they are nothing but that. Such words are for the question that they were typed under, and for no other. */
export const yesOrNoIn = (words: string): 'yes' | 'no' | undefined => /^(yes|no)[.!]*$/i.exec(words.trim())?.[1].toLowerCase() as 'yes' | 'no' | undefined;

/** `place`: a project or a repository in the panel of a workstream, by `WorkPlace.id`. */
export const MAINTENANCE_THINGS = ['card', 'workstream', 'group', 'place'] as const;

/** A thing in the app. The page sends it like this, and the server looks up all the rest. */
export interface MaintenanceThing {
  kind: (typeof MAINTENANCE_THINGS)[number];
  id: string;
  /** The workstream in whose panel a place stands. Several can share one repository. */
  within?: string;
}

/** What a message is about: what was open, or where the person pressed "Tell the maintenance agent". */
export interface MaintenanceAbout extends MaintenanceThing {
  /** A Flow name keeps punctuation that would otherwise be Markdown. */
  exact?: boolean;
  /** What it was called then. It stays in the conversation when the thing is gone. */
  name: string;
}

/** Where a line or a button leads. The ID in Settings is that of the section, and the one in Comms a `CommsItem.id`. */
export type MaintenanceDoor = MaintenanceThing | { kind: 'settings' | 'comms'; id: string };

/** The person's words. */
export interface MaintenanceWords {
  from: 'you';
  /** Made by the page. */
  id: string;
  at: string;
  text: string;
  about: MaintenanceAbout | null;
}

/**
 * `waits`: an earlier message comes first. `reading`: the plan has it. `ready`: all that came of it stands here. `stopped`:
 * the person stopped it, and what was done before stays. `failed`: no plan could read it, and `text` says why.
 */
export const MAINTENANCE_ANSWER_STATES = ['waits', 'reading', 'ready', 'stopped', 'failed'] as const;

/** What came of a message. Each has exactly one, from the moment it arrives. */
export interface MaintenanceAnswer {
  from: 'agent';
  id: string;
  /** The `id` of the words it answers. */
  to: string;
  at: string;
  state: (typeof MAINTENANCE_ANSWER_STATES)[number];
  /**
   * One or two sentences of the plan's, in Markdown: what the person asked to know, a question back, or why something is not
   * for it to do. Empty while it reads, and when the lines below say it all.
   */
  text: string;
  /**
   * What an agent in T3 would get, letter by letter, while `question` asks for a yes to it. These are plain words and no
   * Markdown, in a field of their own: nothing that the plan wrote in `text` can hide them.
   */
  task?: string;
  /** In the order it happened. */
  done: MaintenanceChange[];
  question: MaintenanceQuestion | null;
  /** The agents in T3 that were started because only one with tools can do it. */
  agents: MaintenanceAgent[];
  /** Where the person does what this agent may not, such as answer a card. */
  opens: { label: string; to: MaintenanceDoor }[];
  /**
   * On a failed answer: false when sending the exact same message again cannot help (such as when the plan cannot be
   * started or returned an unusable answer). Omitted or true when another try can help.
   */
  canRetry?: boolean;
}

/** The oldest first. An answer follows right after its words. */
export type MaintenanceMessage = MaintenanceWords | MaintenanceAnswer;

/**
 * One thing that was asked for, in the server's own words. The page writes the text, then the time, then the name: "Moved
 * Agents to Security", or "Put off until tomorrow, 09:00: Review the checkout".
 */
export interface MaintenanceChange {
  id: string;
  /** Without a full stop. */
  text: string;
  /** Until when it holds. The page writes it in the reader's own time. */
  until: string | null;
  /** The title of a card, which can be a sentence of its own. */
  name: string | null;
  /** Where the person sees it. */
  to: MaintenanceDoor | null;
  /**
   * `done`: Undo takes it back. `undone`: it was taken back. `kept`: it is done and cannot be taken back.
   * `refused`: it was not done.
   */
  state: 'done' | 'undone' | 'kept' | 'refused';
  /** Why it was refused or is kept, in one sentence. On one that is done: why Undo changed nothing when it was pressed last. */
  why: string | null;
}

/** A question back. A press on an option sends its label as the person's next message, with `picks`. */
export interface MaintenanceQuestion {
  options: {
    id: string;
    label: string;
    /** A second line, such as where that one stands. */
    hint: string | null;
  }[];
  /** The one that was pressed. */
  picked: string | null;
  /** Whether it takes a press. Not any more once one was pressed or the person wrote something else. */
  open: boolean;
}

/**
 * How an agent stands that was started in T3 for the person's words. `asks`: it waits for them. `answered`: its run is over.
 * `away`: its machine does not answer.
 */
export const STARTED_AGENT_STATES = ['starting', 'working', 'asks', 'answered', 'failed', 'away'] as const;

export interface MaintenanceAgent {
  id: string;
  /** What it was asked to do, in one line. */
  title: string;
  state: (typeof STARTED_AGENT_STATES)[number];
  /** The card that shows its work and takes more words for it. */
  cardId: string | null;
  /** `t3-thread://v2/<environmentId>/<threadId>`, as on a card. Null until its thread is there. */
  threadLink: string | null;
}

/**
 * Who answers. `none`: the person picked no plan yet. `room`: it has none now, and no other plan either. `away`: it cannot
 * be asked for another reason, such as tidying being off. While it is not `ready` the server takes no message.
 */
export interface MaintenancePlan {
  state: 'ready' | 'none' | 'room' | 'away';
  /** As the person knows it from T3, and whose logo it gets. Null when none is picked. */
  name: string | null;
  provider: string | null;
  /** Such as "Opus 5.6". */
  model: string | null;
  /** What is wrong and what helps, in one sentence. Null while it is ready. */
  line: string | null;
}

/** `GET /api/maintenance`, and what every request about a chat answers with: the open one, the same on every device. */
export interface MaintenanceChat {
  /** Another one with every "New chat", and with every previous one that is opened. */
  id: string;
  /** Goes up with every change of any chat and never down, so that an older answer does not replace a newer one. */
  revision: number;
  messages: MaintenanceMessage[];
  plan: MaintenancePlan;
  /** Three things to write, made from the person's own list. Only while the chat is empty. */
  examples: string[];
  /** Whether there are other chats. */
  previous: boolean;
  /** What became of words that the page asks about with `?asked=<id>`, when they stand in a chat that is not the open one. */
  elsewhere?: { chat: string; answer: MaintenanceAnswer }[];
}

/** A chat that is not the open one. */
export interface MaintenancePreviousChat {
  id: string;
  /** Its first words, in one line. */
  text: string;
  /** When something was last said in it. */
  at: string;
  /** `asks`: a question in it waits for the person. `works`: an answer in it is under way. */
  state: 'asks' | 'works' | null;
}

/** `GET /api/maintenance/chats`. The chat that something was said in last comes first. */
export interface MaintenancePrevious {
  revision: number;
  chats: MaintenancePreviousChat[];
}

/**
 * `POST /api/maintenance/say`. It answers as soon as the server has the words, and the rest comes live. The same `id` again
 * is the same message, so a page can send it again when the answer got lost. Status 409 when the plan is not ready or the
 * question has its answer, and 410 when the chat was deleted: nothing is taken then.
 */
export interface MaintenanceSay {
  /** The chat that the words were written in. They go there, also when another one is open by now. */
  chat: string;
  id: string;
  text: string;
  about: MaintenanceThing | null;
  /** The option that was pressed, and the answer it stands in. */
  picks?: { answer: string; option: string };
  /** The answer whose question stood on the page when the person said this. A yes to a task counts only with it, and so does a typed one. */
  saw?: string;
  /** The time zone of the device, such as `Europe/Berlin`. "Tomorrow at nine" is meant there. */
  timeZone: string;
}

/** `POST /api/maintenance/stop` */
export interface MaintenanceStop {
  answer: string;
}

/** `POST /api/maintenance/undo`: one change of an answer or several, the last one first. Each then says how it went. */
export interface MaintenanceUndo {
  answer: string;
  changes: string[];
}

/**
 * `POST /api/maintenance/new` begins a new chat in place of this one, so that two devices do not begin two. With the same body
 * `/open` opens a chat, `/delete` takes one away and `/bring-back` takes that back, for as long as its notice stands.
 */
export interface MaintenanceNew {
  chat: string;
}

/** The longest sentence that is remembered, and how many there can be. */
export const REMEMBERED_MAX = 400;
export const REMEMBERED_AT_MOST = 60;

/**
 * Something the person said about their work in general, word for word, such as "Plane is Acme's, Linear is ours". It goes
 * along with every question that is put to a plan.
 */
export interface RememberedSentence {
  id: string;
  text: string;
  /** When it was said, or last changed. */
  at: string;
}

/** `GET /api/maintenance/remembered`, the newest first, and what every change of them answers with. */
export interface RememberedAnswer {
  sentences: RememberedSentence[];
}

/**
 * `POST /api/maintenance/remembered` with an ID of the page's, which also brings back one that was removed. `PUT` on
 * `/api/maintenance/remembered/:id` takes the text alone, and `DELETE` there removes it.
 */
export type RememberedNew = Pick<RememberedSentence, 'id' | 'text'>;

/** `maintenance` on the live stream: a chat or what is remembered changed. An open window reads again what it shows. */
export interface MaintenanceEvent {
  revision: number;
}
