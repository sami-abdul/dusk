/**
 * What an agent asks leave for, which T3 calls an approval. A card shows all that T3 says of it, and a person allows it
 * once, for the rest of the agent's session, or not at all.
 */

import { sha256Hex } from './decisions.js';

/** What can be answered here. T3 can offer more, such as leave that lasts for good, and only T3 gives that. */
export const APPROVAL_DECISIONS = ['accept', 'acceptForSession', 'decline'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/** What a person said to an approval, and why not. */
export interface ApprovalAnswer {
  decision: ApprovalDecision;
  feedback?: string;
}

/**
 * What the list, a title and an alert say of an approval, by T3's name of its kind. An alert shows on a locked phone, so
 * none of them says what the agent wrote.
 */
const WANTS = {
  command: 'Wants to run a command',
  'file-read': 'Wants to read a file',
  'file-change': 'Wants to change files',
  'mcp-elicitation': 'Asks for your permission',
  permission: 'Wants more access',
} as const;
export type ApprovalKind = keyof typeof WANTS;
export const isApprovalKind = (kind: unknown): kind is ApprovalKind => typeof kind === 'string' && Object.hasOwn(WANTS, kind);
export const approvalLine = (kind: ApprovalKind): string => WANTS[kind];

/** What an entry of T3 says of an approval. */
const WORDS = ['requestKind', 'title', 'prompt', 'reason', 'appName', 'fullAccessOverride', 'pushHooks', 'options'] as const;

/** The same value with the fields of each record in one order, and without the empty ones. */
const inOrder = (value: unknown): unknown => (Array.isArray(value) ? value.map(inOrder)
  : typeof value === 'object' && value !== null
    ? Object.entries(value).filter(([, one]) => one !== null && one !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, one]) => [name, inOrder(one)])
    : value);

/** Names what the agent wrote, also when a card cannot show it. The next step of an approval has the same ID and other words. */
export const approvalVersion = (requestId: string, said: Readonly<Record<string, unknown>>): string =>
  sha256Hex(JSON.stringify([requestId, inOrder(Object.fromEntries(WORDS.map((name) => [name, said[name]])))]));

/** One answer that T3 offers. The two texts are the agent's. */
export interface ApprovalChoice {
  decision: ApprovalDecision;
  /** What the agent calls this choice, where that says more than a plain yes or no. */
  label: string | null;
  warning: string | null;
}

/** An approval as T3 has it now. Every text in it is the agent's, letter by letter. */
export interface Approval {
  /** T3's ID of the request. */
  requestId: string;
  /** Names all that stands here, so that an answer goes to nothing else. */
  mark: string;
  kind: ApprovalKind;
  /** What some agents say on top of the words, such as which of their rules this is about, or the title they give their own request. */
  title: string | null;
  /** What the agent wants to do. */
  words: string;
  reason: string | null;
  /** The app that asks through the agent. */
  app: string | null;
  /** What runs by itself before a push, when that is what the agent asks for. */
  hooks: { branch: string; files: string[]; commands: { name: string; command: string }[] } | null;
  /** What makes an agent with full access ask all the same: a rule in its own settings, or a check of its own. */
  despite: 'ask_rule' | 'provider_check' | null;
  /** Where on its machine the agent works. */
  folder: string | null;
  choices: ApprovalChoice[];
  /** Whether the agent gets a reason with a no. */
  takesReason: boolean;
}

/** What `GET /api/cards/:id/approval` says. */
export interface ApprovalNow {
  /** Null when T3 does not have all of it, or Dusk cannot show all of it. */
  approval: Approval | null;
  /**
   * Why it cannot be answered here, or null. `over`: T3 no longer waits for an answer. `gone`: the session of the agent has
   * ended, so T3 takes none. `away`: T3 on this computer does not answer just now, and its history said the words.
   */
  kept: 'over' | 'gone' | 'read_only' | 'not_connected' | 'away' | null;
  /** What a person said to these very words, when that set out and nobody knows whether it arrived. Only this can be sent again. */
  tried: ApprovalAnswer | null;
}

/** An approval as its card keeps it. What the agent wrote is not in there: a page reads it from T3 when a person looks. */
export interface CardApproval {
  requestId: string;
  kind: ApprovalKind;
  /** Names what the agent wrote. Null until T3 sent that. */
  version: string | null;
  /** Whether an answer set out and nobody knows if it arrived. A page reads which one it was together with the words. */
  isUnsure?: true;
}

/** The approval that a card shows, or null for any other card. */
export function approvalOf(card: { metadata: Record<string, unknown> }): CardApproval | null {
  const approval = card.metadata.t3Approval as CardApproval | null | undefined;
  return approval && isApprovalKind(approval.kind) ? approval : null;
}
