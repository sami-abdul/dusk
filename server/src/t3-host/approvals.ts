import { sha256Hex } from '@dusk/shared/decisions';
import {
  APPROVAL_DECISIONS, approvalOf as shownApproval, isT3ApprovalKind, type Approval, type ApprovalAnswer, type ApprovalChange,
  type ApprovalChoice, type ApprovalDecision, type ApprovalField, type ApprovalKind, type CardApproval, type T3ApprovalKind,
} from '@dusk/shared/t3-approvals';
import { z } from 'zod';
import { NOT_PENDING } from './asks.js';
import { REQUEST_ENDS } from './questions.js';
import type { TriedAnswer } from './tried-answers.js';
import type { RuntimeRequest } from './types.js';

/**
 * The approvals that T3 waits on. T3 keeps what an agent wants in one entry of the thread (and, for tools and commands,
 * the full action in a sibling entry of the same turn), and in another record whether an answer is still awaited. What
 * the agent wrote is read when a person looks, and is neither stored nor logged here.
 */

/** An approval as its card keeps it. `itemId` and `siblingId` name the entries with the words, once T3 sent them. */
export type KeptApproval = CardApproval & {
  itemId: string | null;
  siblingId?: string | null;
  /** Names only the `approval_request` entry, which stays fixed after T3 resolves the request and runs the tool. */
  requestVersion?: string | null;
};

const text = z.string().nullish();
const nativeRef = z.object({ driver: text, nativeId: text }).nullish();
/** What T3's entry says of an approval. Every field that T3 has for it is here, so a card shows all of it or nothing. */
const entry = z.object({
  id: text, type: z.literal('approval_request'), requestId: z.string(), requestKind: z.string(), status: text, title: text, prompt: text, reason: text,
  appName: text, runId: text, providerTurnId: text, nativeItemRef: nativeRef,
  fullAccessOverride: z.enum(['ask_rule', 'provider_check']).nullish(),
  pushHooks: z.object({
    branch: z.string(), files: z.array(z.string()), commands: z.array(z.object({ name: z.string(), command: z.string() })),
  }).nullish(),
  options: z.array(z.object({ decision: z.string(), label: z.string(), warning: text, scope: text })).nullish(),
});
const siblingBase = z.object({
  id: text, type: z.string(), runId: text, providerTurnId: text, nativeItemRef: nativeRef,
});
const commandSibling = siblingBase.extend({
  type: z.literal('command_execution'), input: z.string(), description: text, title: text,
});
const dynamicToolSibling = siblingBase.extend({
  type: z.literal('dynamic_tool'), toolName: text, title: text, input: z.unknown(),
});
const fileChangeEntry = z.object({ operation: text, path: z.string(), oldPath: text });
const fileChangeSibling = siblingBase.extend({
  type: z.literal('file_change'), fileName: text, operation: text, diffStr: text, oldStr: text, newStr: text,
  changes: z.array(fileChangeEntry).nullish(), title: text,
});
const webSearchSibling = siblingBase.extend({
  type: z.literal('web_search'), title: text, patterns: z.array(z.string()).nullish(),
});
const fileSearchSibling = siblingBase.extend({
  type: z.literal('file_search'), title: text, pattern: text,
});

/** More than this nobody reads to its end before they allow it. */
const MOST_LETTERS = 60_000;
/** T3 cuts what some of the agent's tools are about to do at 400 letters, and says nothing of it. */
const MAYBE_CUT = /^[^\s:]+: [^]{399,400}$/;
/** T3 adds this line when it cuts a large field for transport. */
const TRANSPORT_CUT = '… output truncated for transport';
/** Drivers whose `approval_request.prompt` is proven whole even without a sibling entry, and where `command` is always a shell command. */
const WHOLE_WITHOUT_SIBLING = new Set(['codex']);
/** How the entry of an approval stands while T3 waits for an answer to it. */
const WAITS = new Set(['waiting', 'pending', 'in_progress']);
/** What a choice is called where that says no more than the button here. */
const PLAIN: Record<ApprovalDecision, RegExp> = {
  accept: /^(?:allow once|approve|allow|yes|accept|run once)$/i,
  acceptForSession: /^(?:always allow|allow for) this (?:session|thread)$/i,
  decline: /^(?:decline|deny|no|reject|cancel)$/i,
};

/** Whether a provider driver is Claude, where `approval_request.prompt` alone never proves the whole action. */
export const isClaudeDriver = (driver: string | null | undefined): boolean =>
  typeof driver === 'string' && /^claude(?:Agent)?$/i.test(driver);

/** How T3 derives a tool-call turn item's ID from its provider driver and native item ID. */
export const turnItemFromProviderItem = (driver: string, nativeId: string): string =>
  `turn-item:provider:${encodeURIComponent(driver)}:native-item:${encodeURIComponent(nativeId)}`;

/** The candidate IDs where T3 stores the sibling entry of an approval, in order of preference. */
export function siblingItemIds(
  rawEntry: unknown,
  knownSiblingId?: string | null,
  providerInstanceId?: string | null,
): string[] {
  const parsed = entry.safeParse(rawEntry).data;
  const nativeId = parsed?.nativeItemRef?.nativeId?.trim();
  const driver = parsed?.nativeItemRef?.driver?.trim();
  if (!parsed || !nativeId) return [];
  const candidates: string[] = [];
  const add = (id: string | null | undefined) => {
    if (id && id !== parsed.id && !candidates.includes(id)) candidates.push(id);
  };
  add(knownSiblingId);
  if (driver) {
    add(turnItemFromProviderItem(driver, nativeId));
    // ACP tool items derive their turn-item ID from `<nativeThreadId>:tool:<toolCallId>` (and v2 scopes by provider instance),
    // matching the prefix carried by `providerTurnId` before `:turn:<n>`.
    const turnPart = parsed.providerTurnId?.match(/:native-turn:([^]+)$/)?.[1];
    if (turnPart) {
      try {
        const decodedTurn = decodeURIComponent(turnPart);
        const turnBase = decodedTurn.replace(/:turn:[^:]+$/, '');
        if (turnBase !== decodedTurn) add(turnItemFromProviderItem(driver, `${turnBase}:tool:${nativeId}`));
      } catch {
        // Ignore malformed encoding in providerTurnId.
      }
    }
    // ACP v2 scopes provider item IDs by instance ID while keeping the raw toolCallId on `nativeItemRef.nativeId`.
    if (providerInstanceId && !isClaudeDriver(driver) && driver !== 'codex') {
      add(turnItemFromProviderItem(driver, `provider-instance:${encodeURIComponent(providerInstanceId)}:${nativeId}`));
    }
  }
  return candidates;
}

/** The turn and native-item coordinates that tie an approval entry to its sibling entry. */
export interface TurnItemLink {
  id?: string | null;
  type?: string | null;
  driver: string | null;
  nativeId: string | null;
  runId: string | null;
  providerTurnId: string | null;
}

/** Whether a sibling entry belongs to the exact same turn and native tool call as an approval entry. */
export function matchesSibling(approval: TurnItemLink, sibling: TurnItemLink): boolean {
  if (!approval.nativeId || !sibling.nativeId || approval.nativeId !== sibling.nativeId) return false;
  if (approval.id && sibling.id && approval.id === sibling.id) return false;
  if (sibling.type === 'approval_request') return false;
  if (approval.driver && sibling.driver && approval.driver !== sibling.driver) return false;
  return (approval.runId ?? null) === (sibling.runId ?? null)
    && (approval.providerTurnId ?? null) === (sibling.providerTurnId ?? null);
}

/** Extracts turn-item link coordinates from a raw turn item. */
export function linkOfRawItem(raw: unknown): TurnItemLink | null {
  const parsed = siblingBase.safeParse(raw).data;
  if (!parsed) return null;
  return {
    id: parsed.id ?? null,
    type: parsed.type,
    driver: parsed.nativeItemRef?.driver?.trim() || null,
    nativeId: parsed.nativeItemRef?.nativeId?.trim() || null,
    runId: parsed.runId ?? null,
    providerTurnId: parsed.providerTurnId ?? null,
  };
}

/**
 * The kind shown on the card, in the list and in the alert. A non-shell tool (and a Claude `command` request whose
 * sibling entry is missing or unrecognized) is never called `"command"`.
 */
export function resolvedApprovalKind(
  requestKind: T3ApprovalKind,
  driver: string | null | undefined,
  siblingType: string | null | undefined,
): ApprovalKind {
  if (siblingType === 'command_execution') return 'command';
  if (siblingType === 'file_change') return 'file-change';
  if (siblingType === 'dynamic_tool' || siblingType === 'web_search' || siblingType === 'file_search') {
    return requestKind === 'file-read' ? 'file-read' : 'tool';
  }
  if (siblingType) return requestKind === 'command' ? 'other' : requestKind;
  if (requestKind === 'command' && (!driver || !WHOLE_WITHOUT_SIBLING.has(driver))) return 'other';
  return requestKind;
}

/** What T3 offers of the answers that can be given here. Without a list T3's own page offers all of them. */
function choicesOf(options: z.infer<typeof entry>['options']): ApprovalChoice[] {
  return APPROVAL_DECISIONS.flatMap((decision) => {
    const option = options ? options.find((one) => one.decision === decision) : { label: '', warning: null, scope: null };
    // Some agents have leave that lasts for good under the same name.
    if (!option || option.scope || (options && decision === 'acceptForSession' && !/\b(?:session|thread)\b/i.test(option.label))) return [];
    const label = option.label.trim();
    return [{ decision, label: !label || PLAIN[decision].test(label) ? null : label, warning: option.warning?.trim() || null }];
  });
}

/** Whether a string (or any string inside a structured tool input) was cut by T3 for transport. */
function isTruncated(value: unknown, seen = new Set<unknown>()): boolean {
  if (typeof value === 'string') return value.endsWith(TRANSPORT_CUT);
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some((one) => isTruncated(one, seen));
  return Object.entries(value).some(([key, one]) => key.endsWith(TRANSPORT_CUT) || isTruncated(one, seen));
}

/** Formats one tool argument value verbatim: strings stay plain so newlines show directly, everything else as indented JSON. */
function formatToolValue(value: unknown): string {
  if (typeof value === 'string') return value;
  const json = JSON.stringify(value, null, 2);
  return json ?? String(value);
}

/** Formats one entry of a `file_change.changes` list. */
function formatChangeLine({ operation, path, oldPath }: z.infer<typeof fileChangeEntry>): string {
  const op = operation?.trim();
  const target = oldPath?.trim() ? `${oldPath.trim()} -> ${path.trim()}` : path.trim();
  return op ? `${op} ${target}` : target;
}

/** Distinct non-empty labels that differ from the shown action text. */
function distinctLabels(candidates: readonly (string | null | undefined)[], exclude: readonly (string | null | undefined)[]): string | null {
  const skip = new Set(exclude.map((one) => one?.trim()).filter((one): one is string => Boolean(one)));
  const out: string[] = [];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed || skip.has(trimmed)) continue;
    skip.add(trimmed);
    out.push(raw!);
  }
  return out.length ? out.join('\n') : null;
}

/** Whether an entry is that of the step before: it is over, while T3 waits for an answer under the same ID already. */
export const isStepBefore = ({ status }: Pick<RuntimeRequest, 'status'>, raw: unknown): boolean => {
  const said = entry.safeParse(raw).data;
  return status === 'pending' && Boolean(said?.status) && !WAITS.has(said!.status!);
};

/** Half of a mark names the words and the answers, and half when T3 asked, as an agent can ask for the same once more. */
const HALF = 32;
/** Names when T3 asked, as the second half of `approval.mark` does. */
const askedAtMark = (createdAt: string): string => sha256Hex(createdAt).slice(0, HALF);
/** Whether a page showed the same words and answers, of an asking that is over by now. */
export const isAskedAgain = (mark: string, now: string): boolean => mark !== now && mark.slice(0, HALF) === now.slice(0, HALF);
/**
 * Names one asking of an approval in `t3_answers`: its `approval_request` version (immutable after resolution), its full
 * card version (including the sibling entry), and its exact card mark (`folder` and `createdAt` included).
 */
export const approvalTriedMark = (requestVersion: string, cardVersion: string, mark: string): string =>
  `${requestVersion}:${cardVersion}:${mark}`;

/** Whether a stored `t3_answers.mark` belongs to this exact asking of an approval. */
export function isSameTriedApproval(
  triedMark: string,
  { requestVersion, version, mark, createdAt }: { requestVersion?: string | null; version?: string | null; mark?: string | null; createdAt?: string | null },
): boolean {
  const parts = triedMark.split(':');
  if (parts.length === 1) {
    const expected = requestVersion ?? version;
    return mark == null && expected != null && parts[0] === expected;
  }
  if (parts.length === 2) {
    const [savedVersion, savedMark] = parts;
    if (!savedVersion || savedMark.length !== HALF * 2) return false;
    if (mark != null) return savedMark === mark && (version == null || savedVersion === version) && (requestVersion == null || savedVersion === requestVersion);
    const expected = requestVersion ?? version;
    if (expected != null && savedVersion !== expected) return false;
    if (createdAt != null && savedMark.slice(HALF) !== askedAtMark(createdAt)) return false;
    return true;
  }
  if (parts.length !== 3) return false;
  const [savedRequestVersion, savedCardVersion, savedMark] = parts;
  if (!savedRequestVersion || !savedCardVersion || savedMark.length !== HALF * 2) return false;
  if (mark != null) {
    return savedMark === mark
      && (version == null || savedCardVersion === version)
      && (requestVersion == null || savedRequestVersion === requestVersion);
  }
  if (version != null && savedCardVersion !== version) return false;
  if (requestVersion != null && savedRequestVersion !== requestVersion) return false;
  if (createdAt != null && savedMark.slice(HALF) !== askedAtMark(createdAt)) return false;
  return true;
}

/**
 * An approval for its card, or null when T3 does not have all of it or a card cannot show all of it. A person who saw only
 * a part would allow the rest unread. `folder`: where the agent's session works. `rawSibling`: the same-turn entry that
 * carries the real command, tool input, or file change.
 */
export function approvalNow(
  request: Pick<RuntimeRequest, 'id' | 'createdAt' | 'responseCapability'>,
  raw: unknown,
  folder: string | null,
  rawSibling?: unknown,
  options?: { trustedSibling?: boolean; fallbackDriver?: string | null },
): Approval | null {
  const said = entry.safeParse(raw).data;
  if (!said || said.requestId !== request.id || !isT3ApprovalKind(said.requestKind)) return null;
  const driver = said.nativeItemRef?.driver?.trim() || options?.fallbackDriver?.trim() || null;
  const approvalLink = linkOfRawItem(raw);

  // Verify any supplied sibling entry belongs to the same turn and native tool call (unless SQLite already joined it pre-masking).
  let matchedSibling: unknown = null;
  if (rawSibling !== null && rawSibling !== undefined) {
    const siblingLink = linkOfRawItem(rawSibling);
    if (!siblingLink) return null;
    if (options?.trustedSibling) {
      if (siblingLink.type === 'approval_request' || (approvalLink?.id && siblingLink.id && approvalLink.id === siblingLink.id)) return null;
      matchedSibling = rawSibling;
    } else if (approvalLink && matchesSibling(approvalLink, siblingLink)) {
      matchedSibling = rawSibling;
    }
  }

  const prompt = said.prompt ?? '';
  let kind: ApprovalKind;
  let title: string | null = said.title?.trim() ? said.title : null;
  let called: string | null = null;
  let tool: string | null = null;
  let words = '';
  let fields: ApprovalField[] = [];
  let change: ApprovalChange | null = null;

  if (matchedSibling !== null) {
    const sibType = (matchedSibling as { type?: unknown }).type;
    if (sibType === 'command_execution') {
      const cmd = commandSibling.safeParse(matchedSibling).data;
      if (!cmd || !cmd.input.trim() || isTruncated(cmd.input) || isTruncated(cmd.description) || isTruncated(prompt)) return null;
      const isCodexExtended = driver === 'codex'
        && prompt.startsWith(`${cmd.input}\n`)
        && prompt.slice(cmd.input.length + 1).split('\n').every((line) => /^(?:cwd |network )/.test(line));
      kind = 'command';
      words = isCodexExtended ? prompt : cmd.input;
      called = distinctLabels([isCodexExtended ? null : prompt, cmd.description], [words, title]);
    } else if (sibType === 'dynamic_tool') {
      const dyn = dynamicToolSibling.safeParse(matchedSibling).data;
      if (!dyn || !('input' in (matchedSibling as object)) || dyn.input === undefined || isTruncated(dyn.input) || isTruncated(prompt)) return null;
      const toolName = dyn.toolName?.trim() || dyn.title?.trim() || null;
      if (!toolName) return null;
      kind = said.requestKind === 'file-read' ? 'file-read' : 'tool';
      tool = toolName;
      if (dyn.input !== null && typeof dyn.input === 'object' && !Array.isArray(dyn.input)) {
        const entries = Object.entries(dyn.input as Record<string, unknown>);
        if (entries.length > 0) {
          fields = entries.map(([name, value]) => ({ name, value: formatToolValue(value), isCode: true }));
          words = '';
        } else {
          words = '{}';
        }
      } else {
        words = formatToolValue(dyn.input);
      }
      if (!title && dyn.title?.trim() && dyn.title.trim() !== toolName) title = dyn.title;
      called = distinctLabels([prompt], [words, toolName, title]);
    } else if (sibType === 'file_change') {
      const fc = fileChangeSibling.safeParse(matchedSibling).data;
      if (!fc || isTruncated(fc.diffStr) || isTruncated(fc.oldStr) || isTruncated(fc.newStr) || isTruncated(prompt)) return null;
      const changeLines = (fc.changes ?? []).filter((one) => one.path.trim().length > 0).map(formatChangeLine);
      const singleName = fc.fileName?.trim() || '';
      const singleOp = fc.operation?.trim();
      const singleLine = singleName
        ? (singleOp && !['edit', 'update', 'modify'].includes(singleOp.toLowerCase()) ? `${singleOp} ${singleName}` : singleName)
        : '';
      words = changeLines.length ? changeLines.join('\n') : singleLine;
      if (!words) return null;
      kind = 'file-change';
      if (fc.diffStr?.trim()) {
        change = { diff: fc.diffStr, before: null, after: null, omitted: false };
      } else if (Boolean(fc.oldStr) || (fc.newStr !== null && fc.newStr !== undefined)) {
        change = { diff: null, before: fc.oldStr ?? null, after: fc.newStr ?? null, omitted: false };
      } else {
        change = { diff: null, before: null, after: null, omitted: true };
      }
      called = distinctLabels([prompt], [words, singleName, title]);
    } else if (sibType === 'web_search') {
      const ws = webSearchSibling.safeParse(matchedSibling).data;
      const patterns = (ws?.patterns ?? []).map((one) => one.trim()).filter(Boolean);
      if (!ws || !patterns.length || isTruncated(patterns) || isTruncated(prompt)) return null;
      kind = 'tool';
      tool = ws.title?.trim() || 'Web search';
      words = patterns.join('\n');
      called = distinctLabels([prompt], [words, tool, title]);
    } else if (sibType === 'file_search') {
      const fsItem = fileSearchSibling.safeParse(matchedSibling).data;
      if (!fsItem || !fsItem.pattern?.trim() || isTruncated(fsItem.pattern) || isTruncated(prompt)) return null;
      kind = said.requestKind === 'file-read' ? 'file-read' : 'tool';
      tool = fsItem.title?.trim() || 'File search';
      words = fsItem.pattern;
      called = distinctLabels([prompt], [words, tool, title]);
    } else {
      // An unrecognized sibling entry may carry details Dusk cannot render. Fail safe and open in T3.
      return null;
    }
  } else {
    // No sibling entry: allow only when `prompt` itself is proven whole.
    if (!prompt.trim() || MAYBE_CUT.test(prompt) || prompt.trimEnd().endsWith('…') || isTruncated(prompt)) return null;
    if (said.requestKind !== 'mcp-elicitation' && said.requestKind !== 'permission') {
      if (!driver || !WHOLE_WITHOUT_SIBLING.has(driver)) return null;
    }
    kind = said.requestKind;
    words = prompt;
    if (kind === 'file-change') change = { diff: null, before: null, after: null, omitted: true };
  }

  if (title && (title.trim() === words.trim() || title.trim() === called?.trim() || title.trim() === tool?.trim())) title = null;
  const { responseCapability: can } = request;
  const choices = can?.type === 'live' ? choicesOf(said.options) : [];
  const takesReason = can?.supportsFeedback === true && choices.some(({ decision }) => decision === 'decline');
  const approval = {
    requestId: request.id, kind, title, called, tool, words, fields, change,
    reason: said.reason?.trim() ? said.reason : null,
    app: said.appName?.trim() ? said.appName : null, hooks: said.pushHooks ?? null, despite: said.fullAccessOverride ?? null, folder, choices, takesReason,
  };
  const all = JSON.stringify(approval);
  return all.length > MOST_LETTERS ? null : { ...approval, mark: sha256Hex(all).slice(0, HALF) + askedAtMark(request.createdAt) };
}

/** Names an answer, so that it can be told from another one without being kept. */
export const approvalAnswerMark = ({ decision, feedback }: { decision?: string | null; feedback?: string | null }): string =>
  sha256Hex(JSON.stringify([decision, feedback?.trim() || null]));

/** What was said to an approval, by the word for it in the note of its card. */
const SAID: Record<string, string> = {
  accept: 'allowed', acceptAlways: 'allowed', acceptForSession: 'allowed_for_session', decline: 'declined', cancel: 'cancelled',
};
/**
 * How an approval ended, by the note that its card closes with. `tried`: the answer that set out from here. `version`: the
 * `approval_request` version that was asked last (immutable after resolution, even if T3 adds a diff or output to the
 * sibling entry once the tool runs). Null where it is not known.
 */
export function howApprovalEnded(
  { status, decision, feedback, createdAt }: Pick<RuntimeRequest, 'status' | 'decision' | 'feedback'> & { createdAt?: string | null },
  tried: Pick<TriedAnswer, 'mark' | 'answers'> | null,
  version: string | null,
): string {
  if (status === 'expired' || status === 'cancelled') return REQUEST_ENDS[status];
  if (!decision || !Object.hasOwn(SAID, decision)) return NOT_PENDING;
  const isOurs = Boolean(tried)
    && tried!.answers === approvalAnswerMark({ decision, feedback })
    && isSameTriedApproval(tried!.mark, { requestVersion: version, createdAt });
  return `${SAID[decision]}_in_${isOurs ? 'dusk' : 't3'}`;
}

/** The notes of a card whose approval somebody answered. */
export const APPROVAL_ANSWERED = /^(?:allowed|allowed_for_session|declined|cancelled)_in_(?:dusk|t3)$/;

/** Whether an approval has other words by now, as in its next step, as far as both are known. */
export const changedWords = (before: Pick<KeptApproval, 'version'> | null | undefined, now: Pick<KeptApproval, 'version'> | null | undefined): boolean =>
  Boolean(before?.version && now?.version && before.version !== now.version);

/** The approval that a card shows, or null for any other card. */
export const approvalOf = (card: { metadata: Record<string, unknown> }) => shownApproval(card) as KeptApproval | null;
