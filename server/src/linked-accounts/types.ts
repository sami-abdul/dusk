/**
 * Linked accounts feed the inbox. A connected account in Settings, Connectors is read on each sync,
 * and each item that needs the user becomes one Needs You card. These types are the seam: a reader
 * turns one service's answer into `LinkedItem`s, and `cards.ts` turns those into inbox cards.
 */

/** How the account was linked. Only the server sees this, and nothing in it is ever logged. */
export type LinkedCredentialVia = 'oauth' | 'api_key' | 'gh_cli';

export interface LinkedCredential {
  connectorId: string;
  via: LinkedCredentialVia;
  /** The secret to send. Null for `gh_cli`, whose token stays in the GitHub CLI. */
  token: string | null;
  /** Non-secret settings stored beside a pasted key, such as a Jira site or a GitLab address. */
  settings: Record<string, string>;
  account: string | null;
  /**
   * The connector's generation when the credential was listed. Each connect and disconnect starts a
   * new one, so a read that finds it changed belongs to an account that is gone, and is dropped.
   */
  generation?: number;
}

/** Where readers get credentials. Built on the connector store today; tests pass their own. */
export interface LinkedCredentialSource {
  /**
   * Every connector with a working credential right now, in catalog order. With `only`, just that
   * one is opened, so a sign-in that cannot be read holds up no other account.
   */
  list(only?: string): LinkedCredential[];
}

export interface LinkedHttpRequest {
  signal?: AbortSignal;
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface LinkedHttpResponse {
  status: number;
  body: unknown;
  /** How long the service asked to be left alone, when it refused the request for that. */
  retryAfterMs?: number;
  /** How many items the whole list holds, when the service says so beside a page of it. */
  total?: number;
}

/** The one door readers use to reach a service. Tests pass a fake; nothing in a test reaches a network. */
export type LinkedHttp = (req: LinkedHttpRequest) => Promise<LinkedHttpResponse>;

/** Runs `gh api <path>` with the GitHub CLI's own sign-in until `signal` stops it. Null when `gh` is not installed. */
export type GhApi = (path: string, signal?: AbortSignal) => Promise<LinkedHttpResponse | null>;

/**
 * What came of renewing a sign-in. Only a `refused` one needs the person. `later` means the service did
 * not answer, so nobody knows yet whether the sign-in still holds.
 */
export type Renewal = 'new' | 'refused' | 'later';

/** One thing at a service that needs the user. */
export interface LinkedItem {
  comms?: import('../types.js').CommsItem;
  connectorId: string;
  /** Stable at the service, so the same item keeps one card across syncs. */
  externalId: string;
  /**
   * The id an earlier version gave this item, before it named the site. A card under that id whose
   * link is this item's link becomes this item's card, so a card the user closed stays closed.
   */
  legacyExternalId?: string;
  /** Other ids earlier versions gave this item, tried after `legacyExternalId`, in order. */
  legacyExternalIds?: string[];
  /** What kind of ask it is, in a word the card shows: `Review`, `Assigned`, `Mentioned`, `Due`. */
  reason: string;
  title: string;
  /** Where it lives, such as `owner/repo` or a project key. */
  where: string | null;
  url: string | null;
  /** Who it is from, when the service says. */
  from: string | null;
  updatedAt: string | null;
  dueAt?: string | null;
  urgent?: boolean;
}

/** What a read could not take in. What it holds counts all the same. */
export interface ReadGaps {
  /** Why it ended before it had everything, in words that follow the service's name. */
  cutShort?: string;
  /** Items the service listed that could not be used. What is stored for them stays as it is. */
  skippedIds?: string[];
  /** How many more could not be used and do not say which they are, so any item missing here may be one of them. */
  unnamed?: number;
  /** How long the service asked to be left alone. */
  waitMs?: number;
}

export interface LinkedReadResult extends ReadGaps {
  /** Acknowledge reader progress only after sync stores the rows and cards. */
  afterStored?: () => void;
  /** A partial read can only resolve these conversation keys or individual Comms IDs. */
  scanned?: string[];
  items: LinkedItem[];
  /** Set when the service refused the credential, so the user must sign in again. */
  authFailed?: boolean;
  /** Any other failure, in words that follow the service's name. Items from a failed read are left as they were. */
  error?: string | null;
  /** Set when the service had more than one page held, so an item missing here may still be open. */
  truncated?: boolean;
  /**
   * The start every item id from this read shares, such as a Jira site, when the service has more
   * than one. A full read then says nothing about cards from another site, so one the user closed
   * there stays closed.
   */
  scope?: string;
  /** Set when the tool it needs is not on this host, such as the GitHub CLI. Nothing is shown or closed. */
  unavailable?: boolean;
}

export interface LinkedReaderContext {
  signal?: AbortSignal;
  http: LinkedHttp;
  ghApi: GhApi;
}

export type LinkedReader = (cred: LinkedCredential, ctx: LinkedReaderContext) => Promise<LinkedReadResult>;
