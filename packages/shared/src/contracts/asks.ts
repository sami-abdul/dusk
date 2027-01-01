/**
 * What the picked plan reads in a message that asks the person for something, as the page gets it.
 *
 * The plan only points: at the words of the message that hold an ask, an answer or a default, and at the place in the
 * thread where a text stands. Code checks that they are there, cuts them out, and writes what a button says and sends.
 * Only `title`, `ask` and `about` are the plan's own words: plain text of one line, with no link, and with no number or
 * address that the thread does not hold. What does not hold is left out, and an ask that the rules found and the plan
 * says nothing about stays on the card in the words of the rules.
 */

import type { Priority } from '../types.js';
import type { Needed } from './needed.js';

/**
 * What an answer sets off, as far as the plan can tell. `here`: work that can be taken back. `outside`: it reaches a
 * person, money, an access or what is live. `final`: it cannot be taken back. `unsure` counts as `outside`.
 */
export const ANSWER_EFFECTS = ['none', 'here', 'outside', 'final', 'unsure'] as const;
export type AnswerEffect = (typeof ANSWER_EFFECTS)[number];
/** Whether the plan says that the press for it asks once more. It can say so where the rules do not, and takes none of theirs away. */
export const asksTwice = (effect: AnswerEffect): boolean => effect !== 'none' && effect !== 'here';

/** What goes to the agent for an answer that needs no words of its own. */
export const PLAIN_ANSWERS = { yes: 'Yes.', no: 'No.', yesToAll: 'Yes to all.', noToAll: 'No to all.', done: 'Done.', yesAsRecommended: 'Yes, as you recommend.', noAsRecommended: 'No, as you recommend.' } as const;

/** An answer of one press. */
export interface OfferedAnswer {
  /**
   * On the button: the agent's own words for this answer, up to 40 characters and cut at the end of a word, or "Yes",
   * "No", "Yes to all", "No to all". Something that the person does themselves has "Done", whatever it sends.
   */
  label: string;
  /** What the agent gets, word for word. It stands beside the button when the label does not say all of it. */
  says: string;
  effect: AnswerEffect;
  /**
   * The press asks once more, because the plan or the rules say that this goes outside or cannot be taken back. Code
   * sets it, never the plan. That press shows the agent's own words (`quote`) and what goes out (`says`), never the
   * plan's sentence, which a text in the message can bend. The server refuses the answer without `confirmed`.
   */
  confirm: boolean;
  /** It says that the person sent the message in `brings`. Only with this one can the text be changed first. */
  sent?: true;
  /** It says the same as the default, as "email" does beside "email, from tomorrow on". The card has one button for both. */
  asDefault?: true;
  /** The agent says itself that it would take this one. Its button stands first. */
  recommended?: true;
}

/** What the agent does when nobody answers. Its button is "Approve default", and one that only waits has none. */
export interface OfferedDefault extends Omit<OfferedAnswer, 'label' | 'sent' | 'asDefault'> {
  /** The agent's own words for it, as they stand in the message. */
  does: string;
  /** It only waits, so there is nothing to choose. A page from before that was known can still approve it. */
  waits: boolean;
  /** Names the words that it was cut from, each letter of them. `does` leaves out a link and a "*". Without it nobody can say whether another one is the same. */
  source?: string;
}

/** What an item can point at, and what a card calls it: "The agent did not give the text.", "Ask for the text". */
export const BROUGHT_NAMES = { message: 'text', question: 'question', text: 'text', link: 'link', file: 'file' } as const;
export type BroughtKind = keyof typeof BROUGHT_NAMES;

/** The longest text that a card brings. The one who sends it may add a little. */
export const LONGEST_BROUGHT = 8_000;

/** Something that an item points at, cut out of the thread by code, so each word, number and address is the real one. */
export interface Brought {
  /** `message`: words for a person, to be sent by the person who reads the card. `link`: `text` is the whole address. */
  what: BroughtKind;
  /** Who gets a message, as the thread names them. */
  to: string | null;
  /** Which way, as the thread says it, such as "WhatsApp". */
  via: string | null;
  /** The newest one that counts. One that the agent replaced later is not here. */
  text: string;
  /** The T3 message, or null for text shown in a tool step. */
  messageId: string | null;
  writtenAt: string | null;
  /** The draft in Comms that holds this very text, once somebody made one. Found by code. */
  draftId?: string | null;
  /** The conversation in Comms with the one who gets it, for "Open the chat". Found by code, and null when Comms knows none. */
  commsId?: string | null;
  /** Who wrote it, where that is neither the person nor their agent. Such words say what somebody said, and are no text to send. */
  who?: string;
  /** Where else than in the thread it stands: "From WEB-63 in Linear". */
  from?: { place: string; title: string | null; url: string | null };
  /** Nobody wrote a finished text. These lines say what the one it is for is to be asked or told. */
  isNotes?: true;
}

/** How a look for something ended that did not find it. */
export interface Looked {
  /** The names of the places that were searched beside the conversation, and of those that could not be read. */
  searched: string[];
  unread: string[];
  /** What of an opened entry could not be read, such as "12 older comments" of WEB-63. */
  incomplete: { entry: string; what: string }[];
}

/** What an item points at and the thread does not hold. The item stays open when the person asks for it. */
export interface MissingThing {
  what: BroughtKind;
  to: string | null;
  /** What goes to the agent, such as "Give me the exact text for Nora, ready to copy." */
  says: string;
  /** A look for it is over. Set by code. */
  looked?: Looked;
  /** It is looked for now. Set when a card is shown, and not kept. */
  isLookedFor?: true;
}

/** `ask`: the agent waits. `offer`: it proposes more work, and nothing waits. `do`: only the person can do it, such as a sign-in or a message to somebody. */
export const ASK_ITEM_KINDS = ['ask', 'offer', 'do'] as const;
export type AskItemKind = (typeof ASK_ITEM_KINDS)[number];

/**
 * What was read of one item of a card. The item itself has the rest: `ask` is one sentence that stands alone, `context`
 * is `about`, `defaultAction` is what `default` does, and `deadlineAt` the moment that code made of the words in
 * `deadlinePkt`.
 */
export interface AskItem {
  kind: AskItemKind;
  /** It holds a password or a code, so the line above a reply says nothing of it beside the agent's own question. */
  isPrivate?: true;
  /** The number the message gives it. Null when it gives none: the agent knows no other, so the card shows none. */
  number: number | null;
  /** Another item has the same number, so an answer names this one by its words too. */
  sharesNumber?: true;
  /** The message asks for more than this, as the plan or the rules see it, so an answer says which item it is for. */
  oneOfSeveral: boolean;
  /** What it is about, in one or two sentences that stand alone, or ''. */
  about: string;
  /** The words of the message it was read from. */
  quote: string;
  /**
   * What the agent wrote with it that `ask` and `about` do not say, such as a limit, an amount or what it does after a yes. A page shows
   * it whole below them. Code sets it when a card is shown, and it is not kept.
   */
  wrote?: string;
  /** Which one it is of those with the same words, from 1 on, so that no two items of a card have the same `itemPrefix`. */
  nth?: number;
  /**
   * Which of the places in the message that hold these words it is from, from 1 on, or 0 when nobody can say. An answer brings it back,
   * so that it never goes to another question with the same words. Code sets it when a card is shown, and it is not kept.
   */
  place?: number;
  /**
   * With a `place` of 0: what tells it from the other questions with the same words. An answer brings it back too, and goes out after
   * another reading when it is still the same. Missing when another one is worded the same. Code sets it when a card is shown.
   */
  apart?: string;
  /** It wants words or a value, which no button can give, also beside something to do: "Press it and tell me if it is any good." */
  open: boolean;
  /** Up to four, in the order of the message. */
  answers: OfferedAnswer[];
  default: OfferedDefault | null;
  /** Up to three, each no longer than `LONGEST_BROUGHT`. At most one is a `message`: texts for two people are two items. */
  brings: Brought[];
  missing: MissingThing | null;
  priority: Priority;
}

/** What was read of the message behind a card. Its `items` are the ones that were read, each with its part in `reading`. */
export interface AskReading {
  /** Names exactly this reading. An `offered` answer brings it, and gets a 409 when the card has another one by then. */
  id: string;
  /** What it is about, in one plain line that stands alone. */
  title: string;
  /** The title holds a password or a code, see `AskItem`. */
  isPrivate?: true;
  /** False for a report, in which nothing waits for the person. */
  needsYou: boolean;
  /** The plan that read it, as the person knows it from T3. */
  by: string;
  at: string;
}

/**
 * `metadata.askRead`: when each item of a card is needed, as the picked plan read it. The rest of what it read is in `reading` of
 * the items, which stay in the words of the rules where the plan says no more than they do.
 */
export interface AskRead {
  /** The ask it was read for. The card may show a newer one. */
  askMessageId: string | null;
  at: string;
  /** The plan that read it, as the person knows it from T3. */
  by: string;
  /** False when nothing of it waits for the person. */
  needsYou: boolean;
  /** By the index of the item. */
  needed: Record<string, NeededItem>;
  /** The items that have no day, though the rules found one: by the index, the hash of the item. */
  undated?: Record<string, string>;
}
/** When one of its items is needed, also as the rules write a deadline. */
export interface NeededItem extends Needed {
  itemHash: string;
  deadlinePkt: string | null;
  deadlineAt: string | null;
  /** The person gave this day and took it back, so the item has it no more, and no later reading gives it that one again. */
  takenBack?: true;
}

/** How long the buttons of a card wait for its reading. After that they show what the rules know. */
export const ASK_READ_WAIT_MS = 20_000;
