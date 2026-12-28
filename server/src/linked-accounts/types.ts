import type { WorkspaceRoute } from '../connectors/types.js';

/**
 * Linked accounts feed the inbox. A connected account in Settings, Connectors is read on each sync,
 * and each item that needs the user becomes one Needs You card. These types are the seam: a reader
 * turns one service's answer into `LinkedItem`s, and `cards.ts` turns those into inbox cards.
 */

/** How the account was linked. Only the server sees this, and nothing in it is ever logged. */
export type LinkedCredentialVia = 'oauth' | 'api_key' | 'gh_cli' | 'sign_in';

export interface LinkedCredential {
  connectorId: string;
  via: LinkedCredentialVia;
  /** The secret to send. Null for `gh_cli`, whose token stays in the GitHub CLI, and for `sign_in`, whose session only `connectors/sign-in` uses. */
  token: string | null;
  /** Non-secret settings stored beside a pasted key, such as a Jira site or a GitLab address. */
  settings: Record<string, string>;
  /** Tells this account from others of the same service, by its ID or name there. Null when the service gave neither. */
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
  /** Return the redirect status for a moved entry. Never follow it. */
  reportRedirect?: boolean;
  signal?: AbortSignal;
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface LinkedHttpResponse {
  /** How long the service asks to wait, when it does. */
  retryAfterMs?: number;
  /** How long the whole list is, when the service says so beside one page of it. */
  total?: number;
  status: number;
  body: unknown;
}

/** The one door readers use to reach a service. Tests pass a fake; nothing in a test reaches a network. */
export type LinkedHttp = (req: LinkedHttpRequest) => Promise<LinkedHttpResponse>;

/**
 * Runs `gh api <path>` with the GitHub CLI's own sign-in until `signal` stops it, with `query` for the path
 * `graphql`. Null when `gh` is not installed. It fails when GitHub sent no answer, as a request does.
 */
export type GhApi = (path: string, signal?: AbortSignal, query?: string) => Promise<LinkedHttpResponse | null>;

/** A connected GitHub account, for questions its cards do not ask. */
export interface LinkedGitHub {
  generation?: number;
  /** Which workspaces the person gave the account's items to. */
  route: WorkspaceRoute;
  /**
   * Asks GitHub's GraphQL API while the account is connected. Null when that needs the GitHub CLI and this computer has none.
   * Left out while the account waits for a new sign-in: nothing is read with it, and what it brought in stays.
   */
  ask?(query: string): Promise<LinkedHttpResponse | null>;
}

/** One thing at a service that needs the user. */
export interface LinkedItem {
  comms?: import('../types.js').CommsItem;
  connectorId: string;
  /** Stable at the service, so the same item keeps one card across syncs. */
  externalId: string;
  /**
   * The id an earlier version gave this item, before it named the site. A card under that id whose
   * link is this item's link becomes this item's card, so a card the user closed stays closed. An
   * item without a link has to have the card's title, and the card no link either.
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

/** Sites by the start their item ids share. A read says which items cleared only for the sites it read whole. */
export interface LinkedSites {
  whole: readonly string[];
  /** Sites of the account that could not be read whole. Their cards stay as they are. */
  unread: readonly string[];
  /** The account has more sites that nobody could name, so the open cards of a site on neither list stay too. */
  more?: boolean;
}

/** Where earlier versions kept the card of an item that has another id by now. They did not cut the card's `title`. */
export interface OldLinkedCard {
  fingerprints: string[];
  url: string | null;
  title: string;
}

/** Whose items a whole read listed: the sites it read, and the mark of the account. */
export interface LinkedReadFrom {
  scope?: string | LinkedSites;
  account: string;
}

export interface LinkedReadResult {
  /** Acknowledge reader progress only after sync stores the rows and cards. */
  afterStored?: () => void;
  /** A partial read can only resolve these conversation keys or individual Comms IDs. */
  scanned?: string[];
  items: LinkedItem[];
  /** External IDs of items that came without what a card needs. They are still open, so their cards stay. */
  keepIds?: string[];
  /** Set when the service refused the credential, so the user must sign in again. */
  authFailed?: boolean;
  /** Any other failure, in words. Items from a failed read are left as they were. */
  error?: string | null;
  /** The same failure as the tool's own row says it: what happened, and what to do. */
  why?: string;
  /** How long the service asks to be left alone. */
  waitMs?: number;
  /** Set when the list may lack items, as when a later page did not come, so one missing here may still be open. */
  truncated?: boolean;
  /**
   * The same for what no later read can settle: the list is longer than what is read, or an item in it
   * does not say which one it is. The cards of missing items then stay for a while, not for good.
   */
  unsure?: boolean;
  /**
   * The start every item id from this read shares, such as a Jira site, when the service has more
   * than one. A full read then says nothing about cards from another site, so one the user closed
   * there stays closed. An account with several sites names them all.
   */
  scope?: string | LinkedSites;
  /** Said beside the count of items, such as a site that could not be read. */
  note?: string;
  /** Something could not be read, so Health does not call this read a good one. */
  partial?: boolean;
  /** Set when the tool it needs is not on this host, such as the GitHub CLI. Nothing is shown or closed. */
  unavailable?: boolean;
}

export interface LinkedReaderContext {
  signal?: AbortSignal;
  http: LinkedHttp;
  ghApi: GhApi;
}

export type LinkedReader = (cred: LinkedCredential, ctx: LinkedReaderContext) => Promise<LinkedReadResult>;
