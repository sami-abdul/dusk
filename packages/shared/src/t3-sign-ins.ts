/**
 * What T3 asks a person for on a card of its own that takes no message: a sign-in, a key or a password that an agent
 * needs, or a yes to connect another machine.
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
  /** Why it is needed, in Markdown. */
  reason: string;
  /** The page to sign in at, or the machine to connect. */
  url: string | null;
  /** The code that such a page wants to have. */
  code: string | null;
  fields: SignInField[];
  /** Whether this is all that T3 shows. A link or a field that cannot be read here is missing. */
  isWhole: boolean;
}

/** Such a request as its card has it. */
export interface CardSignIn {
  /** T3's ID of it. */
  id: string;
  kind: 'secret' | 'machine';
  /** What it is for, without any link or code, since a list and a locked phone show it. */
  label: string;
  /** Missing once it is over, and while nothing here can say it, as when its machine is away. */
  words?: SignInWords;
}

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
