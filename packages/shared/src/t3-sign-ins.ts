/**
 * What T3 asks a person for on a card of its own that takes no message: a sign-in, a key or a password that an agent
 * needs, or a yes to connect another machine. What a person types there goes to T3 and is never kept, so nothing here
 * describes it but the request that carries it.
 */

/** One value that T3 asks for. */
export interface SignInField {
  /** T3's own name of it. Null for the one value of a request that names none. */
  name: string | null;
  label: string;
  placeholder: string | null;
  /** Whether nobody may read along while it is typed. T3 says of an email address or the like that somebody may. */
  isHidden: boolean;
  isOptional: boolean;
}

/** All that the request says. Only an open card has it, and nothing stores it: it can hold a link or a code that signs somebody in. */
export interface SignInWords {
  /** What it is for as the agent wrote it, when that has a link or a code in it. */
  label?: string;
  /** Why it is needed, in Markdown. */
  reason: string;
  /** The page to sign in at, or the machine to connect. */
  url: string | null;
  /** The code that such a page wants to have. */
  code: string | null;
  fields: SignInField[];
  /** Whether this is all that T3 shows. What cannot be read here is missing, and so is the middle of a very long reason. */
  isWhole: boolean;
}

/** What it takes to answer such a request from a card. */
export interface SignInForm {
  /** Names every word that T3 has of it. An answer goes out only while T3 asks for the very same. */
  mark: string;
  /** Whether the agent can read what is typed. Otherwise T3 uses it for the agent and never shows it. */
  isReadable: boolean;
}

/** What a person gives: the one value, or one by T3's name of each field, or nothing. */
export type SignInAnswer = { type: 'save'; secret: string } | { type: 'save'; values: Record<string, string> } | { type: 'decline' };

/** Such a request as its card has it. */
export interface CardSignIn {
  /** T3's ID of it. */
  id: string;
  kind: 'secret' | 'machine';
  /** What it is for, without any link or code, since a list and a locked phone show it. */
  label: string;
  /** Missing once it is over, and while nothing here can say it, as when its machine is away. */
  words?: SignInWords;
  /** Only while it can be answered here: all of it came over the link to its machine, and an answer may go back that way. */
  form?: SignInForm;
  /** Why T3 takes no answer to it from here at all: there is no link to that T3, or one that may only read. */
  kept?: 'not_connected' | 'read_only';
  /** The link to that T3 is away, so no answer gets there now. The history reader can still read what this computer's T3 asked. */
  isAway?: true;
}

/** Words without the signs that turn the reading direction, so that they stand in the order they were written in. */
export const inOneDirection = (text: string): string => text.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

/** The line that a list, a title and an alert have for it. */
export function signInLine({ kind, label }: Pick<CardSignIn, 'kind' | 'label'>): string {
  if (kind === 'machine') return label ? `Connect a machine: ${label}` : 'Connect a machine';
  // An agent often says that itself.
  return !label ? 'Sign-in requested' : /^(?:sign|log)[ -]?(?:in|into)\b/i.test(label) ? label : `Sign-in: ${label}`;
}

/** The request on a card, or null for any other card. */
export function signInOf(card: { metadata: Record<string, unknown> }): CardSignIn | null {
  const signIn = card.metadata.t3SignIn as CardSignIn | null | undefined;
  return signIn && typeof signIn.id === 'string' && typeof signIn.label === 'string' ? signIn : null;
}
