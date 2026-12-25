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
 * What the list, a title and an alert say of an approval, by its kind. An alert shows on a locked phone, so
 * none of them says what the agent wrote. A tool that is not a shell command is never called a command.
 */
const WANTS = {
  command: 'Wants to run a command',
  tool: 'Wants to use a tool',
  'file-read': 'Wants to read a file',
  'file-change': 'Wants to change files',
  'mcp-elicitation': 'Asks for your permission',
  permission: 'Wants more access',
  other: 'Asks for your permission',
} as const;
/** The approval kinds T3 itself writes on a request. */
export const T3_APPROVAL_KINDS = ['command', 'file-read', 'file-change', 'mcp-elicitation', 'permission'] as const;
export type T3ApprovalKind = (typeof T3_APPROVAL_KINDS)[number];
export const isT3ApprovalKind = (kind: unknown): kind is T3ApprovalKind =>
  typeof kind === 'string' && (T3_APPROVAL_KINDS as readonly string[]).includes(kind);
export type ApprovalKind = keyof typeof WANTS;
export const isApprovalKind = (kind: unknown): kind is ApprovalKind => typeof kind === 'string' && Object.hasOwn(WANTS, kind);
export const approvalLine = (kind: ApprovalKind): string => WANTS[kind];

/** What an entry of T3 says of an approval. */
const WORDS = ['requestKind', 'title', 'prompt', 'reason', 'appName', 'fullAccessOverride', 'pushHooks', 'options'] as const;
/** What the sibling entry of the same turn says of what the agent is about to do. */
const SIBLING_WORDS = [
  'type', 'input', 'description', 'toolName', 'title', 'fileName', 'operation', 'changes', 'diffStr', 'oldStr', 'newStr', 'patterns', 'pattern',
  'additions', 'deletions',
] as const;

/** The same value with the fields of each record in one order, without undefined (and without null unless `keepNull`). */
const inOrder = (value: unknown, keepNull = false): unknown => (Array.isArray(value) ? value.map((one) => inOrder(one, keepNull))
  : typeof value === 'object' && value !== null
    ? Object.entries(value)
      .filter(([, one]) => one !== undefined && (keepNull || one !== null))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, one]) => [name, inOrder(one, keepNull)])
    : value);

/** Names what the sibling entry of an approval says, without keeping any of its words. */
export const siblingVersion = (sibling: Readonly<Record<string, unknown>>): string => {
  const fields = SIBLING_WORDS.flatMap((name) => {
    const value = sibling[name];
    if (value === undefined) return [];
    if (name === 'input') return [[name, inOrder(value, true)]];
    return value === null ? [] : [[name, inOrder(value)]];
  });
  return sha256Hex(JSON.stringify(fields));
};

/** Joins the names of an approval entry and its sibling entry, so a change to either changes the card's version. */
export const combineApprovalVersion = (requestVersion: string, actionVersion: string | null | undefined): string =>
  (actionVersion ? sha256Hex(JSON.stringify([requestVersion, actionVersion])) : requestVersion);

/** Names what the agent wrote, also when a card cannot show it. The next step of an approval has the same ID and other words. */
export const approvalVersion = (
  requestId: string,
  said: Readonly<Record<string, unknown>>,
  sibling?: Readonly<Record<string, unknown>> | null,
): string => {
  const base = sha256Hex(JSON.stringify([requestId, inOrder(Object.fromEntries(WORDS.map((name) => [name, said[name]])))]));
  return sibling ? combineApprovalVersion(base, siblingVersion(sibling)) : base;
};

/** One answer that T3 offers. The two texts are the agent's. */
export interface ApprovalChoice {
  decision: ApprovalDecision;
  /** What the agent calls this choice, where that says more than a plain yes or no. */
  label: string | null;
  warning: string | null;
}

/** One field that goes to a tool, in the agent's exact words. */
export interface ApprovalField {
  name: string;
  value: string;
  isCode?: boolean;
}

/** What changes in the file(s) of a file-change approval, as far as T3 says. */
export interface ApprovalChange {
  diff: string | null;
  before: string | null;
  after: string | null;
  /** True when T3 names only the file(s) and says nothing of what changes in them. */
  omitted: boolean;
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
  /** What T3's own prompt or description calls the action, when it differs from what is actually about to happen. */
  called: string | null;
  /** The tool's name, when this is a tool rather than a shell command. */
  tool: string | null;
  /** What the agent wants to do: the command, file path(s), query, or raw tool input when not a record of fields. */
  words: string;
  /** What goes to the tool, field by field, when its input is a record. */
  fields: ApprovalField[];
  /** What changes in the file(s), when this is a file change. */
  change: ApprovalChange | null;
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
