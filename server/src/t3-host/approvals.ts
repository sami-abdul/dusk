import { sha256Hex } from '@dusk/shared/decisions';
import {
  APPROVAL_DECISIONS, approvalOf as shownApproval, isApprovalKind, type Approval, type ApprovalAnswer, type ApprovalChoice, type ApprovalDecision, type CardApproval,
} from '@dusk/shared/t3-approvals';
import { z } from 'zod';
import { NOT_PENDING } from './asks.js';
import { REQUEST_ENDS } from './questions.js';
import type { TriedAnswer } from './tried-answers.js';
import type { RuntimeRequest } from './types.js';

/**
 * The approvals that T3 waits on. T3 keeps what an agent wants in one entry of the thread, and in another record whether
 * an answer is still awaited. What the agent wrote is read when a person looks, and is neither stored nor logged here.
 */

/** An approval as its card keeps it. `itemId` names the entry with the words, once T3 sent that. */
export type KeptApproval = CardApproval & { itemId: string | null };

const text = z.string().nullish();
/** What T3's entry says of an approval. Every field that T3 has for it is here, so a card shows all of it or nothing. */
const entry = z.object({
  type: z.literal('approval_request'), requestId: z.string(), requestKind: z.string(), status: text, title: text, prompt: text, reason: text, appName: text,
  fullAccessOverride: z.enum(['ask_rule', 'provider_check']).nullish(),
  pushHooks: z.object({
    branch: z.string(), files: z.array(z.string()), commands: z.array(z.object({ name: z.string(), command: z.string() })),
  }).nullish(),
  options: z.array(z.object({ decision: z.string(), label: z.string(), warning: text, scope: text })).nullish(),
});
/** More than this nobody reads to its end before they allow it. */
const MOST_LETTERS = 60_000;
/** T3 cuts what some of the agent's tools are about to do at 400 letters, and says nothing of it. */
const MAYBE_CUT = /^[^\s:]+: [^]{399,400}$/;
/** How the entry of an approval stands while T3 waits for an answer to it. */
const WAITS = new Set(['waiting', 'pending', 'in_progress']);
/** What a choice is called where that says no more than the button here. */
const PLAIN: Record<ApprovalDecision, RegExp> = {
  accept: /^(?:allow once|approve|allow|yes|accept|run once)$/i,
  acceptForSession: /^(?:always allow|allow for) this (?:session|thread)$/i,
  decline: /^(?:decline|deny|no|reject|cancel)$/i,
};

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
/** Names one asking of an approval in `t3_answers`: both its words (`version`) and its exact card mark (`folder` and `createdAt` included). */
export const approvalTriedMark = (version: string, mark: string): string => `${version}:${mark}`;

/** Whether a stored `t3_answers.mark` belongs to this exact asking of an approval. */
export function isSameTriedApproval(
  triedMark: string,
  { version, mark, createdAt }: { version?: string | null; mark?: string | null; createdAt?: string | null },
): boolean {
  const sep = triedMark.indexOf(':');
  if (sep <= 0) return mark == null && version != null && triedMark === version;
  const savedVersion = triedMark.slice(0, sep);
  const savedMark = triedMark.slice(sep + 1);
  if (savedMark.length !== HALF * 2) return false;
  if (mark != null) return savedMark === mark && (version == null || savedVersion === version);
  if (version != null && savedVersion !== version) return false;
  if (createdAt != null && savedMark.slice(HALF) !== askedAtMark(createdAt)) return false;
  return true;
}

/**
 * An approval for its card, or null when T3 does not have all of it or a card cannot show all of it. A person who saw only
 * a part would allow the rest unread. `folder`: where the agent's session works.
 */
export function approvalNow(request: Pick<RuntimeRequest, 'id' | 'createdAt' | 'responseCapability'>, raw: unknown, folder: string | null): Approval | null {
  const said = entry.safeParse(raw).data;
  if (!said || said.requestId !== request.id || !isApprovalKind(said.requestKind) || !said.prompt?.trim() || MAYBE_CUT.test(said.prompt)) return null;
  const { prompt, title } = said;
  const { responseCapability: can } = request;
  const choices = can?.type === 'live' ? choicesOf(said.options) : [];
  const takesReason = can?.supportsFeedback === true && choices.some(({ decision }) => decision === 'decline');
  const approval = {
    requestId: request.id, kind: said.requestKind, title: title?.trim() && title.trim() !== prompt.trim() ? title : null, words: prompt,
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
 * words that were asked last, as an earlier step of the same approval had others. `mark`: the exact card mark when known.
 */
export function howApprovalEnded(
  { status, decision, feedback, createdAt }: Pick<RuntimeRequest, 'status' | 'decision' | 'feedback'> & { createdAt?: string | null },
  tried: Pick<TriedAnswer, 'mark' | 'answers'> | null,
  version: string | null,
  mark: string | null = null,
): string {
  if (status === 'expired' || status === 'cancelled') return REQUEST_ENDS[status];
  if (!decision || !Object.hasOwn(SAID, decision)) return NOT_PENDING;
  const isOurs = Boolean(tried)
    && tried!.answers === approvalAnswerMark({ decision, feedback })
    && isSameTriedApproval(tried!.mark, { version, mark, createdAt });
  return `${SAID[decision]}_in_${isOurs ? 'dusk' : 't3'}`;
}

/** The notes of a card whose approval somebody answered. */
export const APPROVAL_ANSWERED = /^(?:allowed|allowed_for_session|declined|cancelled)_in_(?:dusk|t3)$/;

/** Whether an approval has other words by now, as in its next step, as far as both are known. */
export const changedWords = (before: Pick<KeptApproval, 'version'> | null | undefined, now: Pick<KeptApproval, 'version'> | null | undefined): boolean =>
  Boolean(before?.version && now?.version && before.version !== now.version);

/** The approval that a card shows, or null for any other card. */
export const approvalOf = (card: { metadata: Record<string, unknown> }) => shownApproval(card) as KeptApproval | null;
