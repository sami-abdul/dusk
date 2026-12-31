import { createHash, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { withoutReplyContext } from '@dusk/shared/reply-context';
import { approvalVersion, siblingVersion, type ApprovalAnswer } from '@dusk/shared/t3-approvals';
import { readQuestions, type T3Answers } from '@dusk/shared/t3-asks';
import { inOneDirection, type CardSignIn, type SignInField, type SignInForm, type SignInWords } from '@dusk/shared/t3-sign-ins';
import {
  ROUTE_KINDS, type EnvironmentPatch, type EnvironmentRoute, type HostStatus, type PairRequest, type RouteHealth,
  type RouteKind, type T3Environment,
} from '@dusk/shared/types';
import {
  environmentIdSchema, environmentNameSchema, environmentPatchSchema, environmentRouteSchema, machineKindSchema,
  pairingCredentialSchema, pairRequestSchema, routeKindSchema, t3EnvironmentSchema,
} from '@dusk/shared/schemas';
import { cutText, readableText, shortTitle, withoutLongBlanks } from '../long-texts.js';
import type { T3ProviderLimits } from './provider-limits.js';
import { codeIn, withoutCodes } from './sign-ins.js';

// The records the browser sees are shared contracts (`@dusk/shared`). The rest of this file models
// T3's own protocol, which only the server speaks.
export type { HostStatus, PairRequest, RouteKind };
export type Route = EnvironmentRoute;
export type Environment = T3Environment;
export type Patch = EnvironmentPatch;
export type Health = RouteHealth;
export const routeOrder = ROUTE_KINDS;
export const routeKind = routeKindSchema;
export const environmentId = environmentIdSchema;
export const threadId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:%._/-]{0,511}$/);
const displayName = environmentNameSchema;
export const machineKind = machineKindSchema;
export const route = environmentRouteSchema;
export const environment = t3EnvironmentSchema;
export const patchRequest = environmentPatchSchema;
export const pairingCredential = pairingCredentialSchema;
export const pairRequest = pairRequestSchema;
export const descriptor = z.object({
  environmentId, label: displayName, serverVersion: z.string().max(100).optional(), platform: z.object({ machine: z.string().optional() }),
  orchestrationProtocolVersion: z.literal(2).optional(),
  // Only the flags Dusk acts on. T3 refuses a method it does not know, so one is called only when the
  // server advertises it.
  capabilities: z.object({ peerLinks: z.boolean().optional() }).optional().catch(undefined),
});
/** Reading threads and sending replies, which every pairing asks for. */
export const BASE_SCOPES = ['orchestration:read', 'orchestration:operate'] as const;
/** Another machine also says its own T3 Connect address, which `relay:read` shows. */
export const MACHINE_SCOPES = [...BASE_SCOPES, 'relay:read'] as const;
/** This device's own pairing also reads the addresses of the machines its T3 links to. */
export const LOCAL_SCOPES = [...BASE_SCOPES, 'access:read'] as const;
export type Descriptor = z.infer<typeof descriptor>;
const token = z.string().min(1).max(16384).regex(/^[!-~]+$/);
export const authSession = z.object({
  token, expiresAt: z.number(), scopes: z.array(z.string()),
  /** What T3 lists it by, for the day a person has to find it there. This computer can have another name by then. An earlier version kept none. */
  name: z.string().optional(),
  /** The same of every other one T3 on another machine still keeps, with the time the last of each name ends. */
  earlier: z.record(z.string(), z.number()).optional(),
});
export type AuthSession = z.infer<typeof authSession>;
export const ticket = z.object({ ticket: token });
export const dispatchPayload = z.object({
  environmentId, threadId, text: z.string().trim().min(1).max(64000),
  requestId: z.string().uuid(), confirmed: z.literal(true),
}).strict();
export type Dispatch = z.infer<typeof dispatchPayload>;

/** Where a token can begin: with a word, or right after a line break or a tab that is written out, as in quoted JSON. */
const BEGINS = String.raw`(?:\b|(?<=\\[nrt]))`;
/**
 * The beginning of a form that asks for something further on in its word. Only the first one in a word is looked at:
 * when that is no token, no later one in the same word is.
 */
const first = (beginning: string) => String.raw`${beginning}(?<!${BEGINS}${beginning}[\w-]*?${beginning})`;
/**
 * The forms in which services write their tokens and keys, each long enough to be no word. "20 or more" is written as
 * 20 and then all that follow, to read long messages in bounded time.
 */
const TOKEN = `(?:${[
  String.raw`gh[pousr]_[A-Za-z0-9]{30,}`, String.raw`github_pat_\w{22,}`, String.raw`glpat-[\w-]{20,}`, String.raw`npm_[A-Za-z0-9]{36}`,
  String.raw`${first('sk-')}(?=[\w-]*\d)[\w-]{20,}`, String.raw`[prs]k_(?:live|test)_[A-Za-z0-9]{16,}`, String.raw`xox[abposr]-[\w-]{10,}`,
  String.raw`AIza[\w-]{35}`, String.raw`ya29\.[\w-]{20,}`, String.raw`(?:AKIA|ASIA)[A-Z0-9]{16}`, String.raw`lin_(?:api|oauth)_[A-Za-z0-9]{20,}`,
  String.raw`plane_api_[A-Za-z0-9]{20,}`, String.raw`${first('eyJ')}[\w-]{8,}\.[\w-]{8,}\.[\w-]+`, String.raw`xapp-[\w-]{20,}`, String.raw`hf_[A-Za-z0-9]{30,}`,
  String.raw`SG\.[\w-]{16,}\.[\w-]{16,}`, String.raw`whsec_[\w+/=]{24,}`, String.raw`shp(?:at|ca|pa|ss)_[A-Za-z0-9]{32}`,
  String.raw`do[opr]_v1_[a-f0-9]{40,}`, String.raw`dckr_[op]at_[\w-]{20,}`, String.raw`pypi-[\w-]{50,}`, String.raw`tskey-[\w-]{20,}`,
  String.raw`ntn_[A-Za-z0-9]{30,}`, String.raw`gsk_[A-Za-z0-9]{40,}`, String.raw`\d{8,10}:AA[\w-]{30,}`,
].join('|')})`.replace(/(\[[^\]]+\]|\\w)\{(\d+),\}/g, '$1{$2}$1*');
/** A private key, also one that was cut off before its last line. */
const KEY = String.raw`-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----`
  + String.raw`(?:(?:(?!-----BEGIN )[^])*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|(?:(?:\s|\\[nrt]){1,99}[\w+/=]{20}[\w+/=]*){1,2000})`;
/** A web address. A list with commas can go on after it, and one with a thousand commas is such a list. */
const LINK = String.raw`https?://[^\s<>"'\x60()[\]{}\\|,;]*(?:[,;](?!${TOKEN})[^\s<>"'\x60()[\]{}\\|,;]*){0,999}`;
const SECRETS = new RegExp(`${LINK}|${KEY}|${BEGINS}${TOKEN}`, 'g');
/**
 * What was said in a thread. Tokens and keys in it are hidden, as T3's history reader does for this computer. A link
 * keeps what it carries, since it leads nowhere without, except for a password or a token before its host.
 */
export const hide = (text: string): string => text.replace(SECRETS, (found) => (found.startsWith('http')
  ? found.replace(/^(\w+:\/\/)([^/?#@:]*)(:[^/?#@]*)?@/, (_, to: string, name: string, password?: string) =>
    `${to}${hide(name)}${password ? ':[masked:token]' : ''}@`)
  : '[masked:token]'));
const spoken = z.string().transform(hide);
/** Why something failed. Of a very long reason, such as a whole page that a service answered with, the start. */
const reason = spoken.transform((text) => {
  const all = text.trim();
  const start = Array.from(all.slice(0, 8_000)).slice(0, 4_000).join('');
  return start.length < all.length ? `${start.trimEnd()}…` : all;
});
/** Marks a text by its very words. The key is new with each start, so the mark tells nobody what is hidden in it. */
const wordsKey = randomBytes(32);
const wordsOf = (text: string) => createHmac('sha256', wordsKey).update(text).digest('hex');
/** Names all the words of a message, as they are shown here. A card and a page have only a part of a very long one. */
export const textHash = (text: string) => createHash('sha256').update(text.trim()).digest('hex');

// Pick fields at the wire boundary. Server config also contains private paths and account metadata.
export const pending = z.object({
  id: threadId, kind: z.string().max(100), createdAt: z.string(), userOnly: z.boolean().optional(),
});
export const message = z.object({
  // A newer T3 may name others who write. What they say asks nothing and answers nothing, and the rest of the thread is read.
  id: threadId, text: z.string(), role: z.enum(['user', 'assistant', 'system']).catch('system'), updatedAt: z.string(),
  createdAt: z.string().optional(), createdBy: z.string().optional(), runId: z.string().nullish(),
  streaming: z.boolean().optional(),
  /** The scheduled task that wrote it. T3 says that a person did, when a person made the task. */
  scheduledTaskId: z.string().nullish(),
  /** The thread whose agent wrote it, on this machine or on a linked one. */
  senderThreadId: z.string().nullish(), linkedSender: z.unknown().optional(),
  /** T3 wrote it by itself, to make a long conversation shorter. */
  idleCompaction: z.unknown().optional(),
  // T3 lists messages with one of these from anywhere in the thread, also from before its newest part.
  delegatedCompletion: z.unknown().optional(), workflowScript: z.unknown().optional(),
}).transform((said): typeof said & { words?: string } => {
  const text = hide(said.text);
  return text === said.text ? said : { ...said, text, words: wordsOf(withoutReplyContext(said.text)) };
});
// Who opened a thread and where it hangs. The local reader goes by the same fields to tell the person's threads
// from an agent's, so a paired machine must not drop them at the wire.
export const lineage = z.object({
  parentThreadId: z.string().nullish(), rootThreadId: z.string().nullish(),
  relationshipToParent: z.string().nullish(),
}).nullish();
/** A pull request of a thread, by what the card that asks to merge it rests on: which one it is, and its state. */
const pull = z.object({
  repository: z.string(), number: z.number(), state: z.string().nullish(), snapshot: z.object({ state: z.string().nullish() }).nullish(),
}).transform(({ repository, number, state, snapshot }) => `${repository}#${number} ${snapshot?.state ?? state}`);
const pulls = z.array(z.unknown()).transform((all) => all.flatMap((one) => pull.safeParse(one).data ?? []).sort());
export const shellThread = z.object({
  id: threadId, title: spoken.transform(shortTitle), updatedAt: z.string(), status: z.string(),
  providerInstanceId: z.string(), modelSelection: z.object({ model: z.string(), options: z.unknown() }),
  createdBy: z.string().nullish(), creationSource: z.string().nullish(), parentThreadId: z.string().nullish(), lineage,
  delegatedFrom: z.unknown().optional(), handoff: z.object({ state: z.string() }).nullish().catch(undefined),
  activeRunId: threadId.nullish(), latestRunId: z.string().max(512).nullish(),
  latestRunStartedAt: z.string().nullish(), latestRunCompletedAt: z.string().nullish(),
  latestVisibleMessage: message.nullish(), pendingRuntimeRequest: pending.nullish(),
  latestUserAuthoredMessageAt: z.string().nullish(),
  /** Why its latest run failed, when that is so. An older T3 leaves this out. */
  lastError: reason.nullish().catch(undefined), usageLimitResetAt: z.string().nullish().catch(undefined),
  /** What T3 does by itself once the limit that stopped this run is over. */
  limitRecovery: z.object({ runId: z.string(), resetAt: z.string(), autoResume: z.boolean() }).nullish().catch(undefined),
  itemCount: z.number().optional(), runningSubagentCount: z.number().optional(),
  archivedAt: z.string().nullish(), settledAt: z.string().nullish(), deletedAt: z.string().nullish(),
  snoozedUntil: z.string().nullish(), pullRequests: pulls.optional().catch(undefined),
});
/**
 * A row of T3's list, with what it does not say itself: whether T3's own command opened the thread, once T3 said so, and
 * whether the thread is an agent's. The inbox holds one of those only while T3 waits for a person in it.
 */
export type ShellThread = z.infer<typeof shellThread> & { byCommand?: boolean; byFlow?: boolean; isAgents?: boolean };
export type Message = z.infer<typeof message>;
/** Whether a message has these very words, also in what is hidden here. What the line above a reply says beside the question can be other words. */
export const says = ({ text, words }: Message, said: string) => {
  const same = withoutReplyContext(said);
  return words ? words === wordsOf(same) : withoutReplyContext(text) === same;
};
export const provider = z.object({
  instanceId: z.string(), driver: z.string(), displayName: z.string().optional(),
  enabled: z.boolean(), installed: z.boolean().optional().catch(undefined), status: z.string(),
  auth: z.object({ status: z.string() }).optional(),
  models: z.array(z.object({ slug: z.string(), name: z.string() })).default([]),
});
export type Provider = z.infer<typeof provider>;
/** A plan, one of its models and the choices for it. They go back to T3 as they came. */
export const modelSelection = z.object({ instanceId: z.string().min(1).max(200), model: z.string().min(1).max(200), options: z.unknown() });
export type ModelSelection = z.infer<typeof modelSelection>;
/** What T3 is set to do with a new thread. A choice that cannot be read counts as none. */
const newThreadChoices = z.object({
  defaultModelSelection: modelSelection.nullish().catch(undefined),
  fallbackModelSelection: modelSelection.nullish().catch(undefined),
  /** How much an agent may do without asking, such as `full-access`. Empty when it cannot be read: what is set for all may be more, so nothing stands in for it. */
  defaultRuntimeMode: z.string().min(1).max(80).nullish().catch(''),
  /** `worktree`, or `local` for the project's folder. */
  defaultThreadEnvMode: z.string().max(80).nullish().catch(undefined),
  newWorktreesStartFromOrigin: z.boolean().optional().catch(undefined),
});
export type NewThreadChoices = z.infer<typeof newThreadChoices>;
/** The part of T3's settings that a new thread takes, with what is set for single projects, by their ID. What cannot be read for one of them may ask for less freedom, so none starts there. */
export const newThreadSettings = newThreadChoices.extend({
  projectSettingsOverrides: z.record(z.string(), newThreadChoices.nullish().catch({ defaultRuntimeMode: '' })).nullish(),
  /** The projects' own rows say nothing more: T3 has moved what they said into the settings above. */
  projectSettingsFolded: z.boolean().optional().catch(undefined),
});
export type NewThreadSettings = z.infer<typeof newThreadSettings>;
/** A project of T3's list. Its folder names the person's home, so it stays on this server. */
export const project = newThreadChoices.pick({ defaultModelSelection: true, defaultThreadEnvMode: true }).extend({
  id: threadId, title: z.string().transform(shortTitle), archivedAt: z.string().nullish(), deletedAt: z.string().nullish(),
  workspaceRoot: z.string().min(1).max(4096).optional().catch(undefined),
});
export type Project = z.infer<typeof project>;
/** What T3 keeps of a question or an approval that an agent waits on. The words are in an entry of the thread. */
export const runtimeRequest = pending.extend({
  status: z.string(),
  /** Whether an answer still finds the agent, and in which session. `message` is one that goes on with a new turn. */
  responseCapability: z.object({
    type: z.string(), providerSessionId: z.string().optional().catch(undefined), supportsFeedback: z.boolean().optional().catch(undefined),
  }).optional().catch(undefined),
  /** What was answered, by the ID of the question. */
  answers: z.record(z.string(), z.unknown()).nullish().catch(null),
  /** What was said to an approval, and why. */
  decision: z.string().nullish().catch(null), feedback: z.string().nullish().catch(null),
  resolvedAt: z.string().nullish().catch(null),
});
export type RuntimeRequest = z.infer<typeof runtimeRequest>;
/** What T3 gets for a question, or for an approval. */
export type RequestAnswer = { answers: T3Answers } | ApprovalAnswer;
/** The entry of a thread with the words of a question. `questions` is null when a card cannot show every one of them whole. */
export const questionItem = z.object({
  id: threadId, type: z.literal('user_input_request'), requestId: threadId, questions: z.unknown().transform(readQuestions),
  status: z.string().nullish().catch(null),
  questionAnswer: z.object({ answers: z.record(z.string(), z.unknown()) }).nullish().catch(null),
}).transform(({ id, requestId, questions, status, questionAnswer }) => ({
  id, requestId, questions, status: status ?? null, answers: questionAnswer?.answers ?? null }));
export type QuestionItem = z.infer<typeof questionItem>;
const nativeRef = z.object({ driver: z.string().nullish(), nativeId: z.string().nullish() }).nullish().catch(null);
/** Turn item types that are never the sibling action of an approval. */
export const NON_ACTION_ITEMS = new Set([
  'approval_request', 'user_input_request', 'secret_request', 'link_request',
  'user_message', 'assistant_message', 'reasoning', 'error', 'notification', 'system_notice',
  'checkpoint', 'plan', 'todo_list', 'fork', 'handoff', 'context_compaction',
]);
/** The entry with what an agent asks leave for. The words are only named here, and are read when a person looks. */
export const approvalItem = z.object({
  id: threadId, type: z.literal('approval_request'), requestId: threadId,
  requestKind: z.string().nullish().catch(null),
  runId: z.string().nullish().catch(null),
  providerTurnId: z.string().nullish().catch(null),
  nativeItemRef: nativeRef,
}).passthrough().transform(({ id, requestId, requestKind, runId, providerTurnId, nativeItemRef, ...said }) => ({
  id, requestId, requestKind: requestKind ?? null,
  driver: nativeItemRef?.driver?.trim() || null,
  nativeId: nativeItemRef?.nativeId?.trim() || null,
  runId: runId ?? null,
  providerTurnId: providerTurnId ?? null,
  version: approvalVersion(requestId, { ...said, requestKind }),
}));
export type ApprovalItem = z.infer<typeof approvalItem>;
/**
 * The sibling entry of the same turn that holds what the agent is about to run, call, or change. Only its ID, kind,
 * turn link, and version hash are kept here; the words themselves stay in T3 until a person opens the card.
 */
export const actionItem = z.object({
  id: threadId, type: z.string().refine((kind) => !NON_ACTION_ITEMS.has(kind)),
  runId: z.string().nullish().catch(null),
  providerTurnId: z.string().nullish().catch(null),
  nativeItemRef: z.object({ driver: z.string().nullish(), nativeId: z.string().min(1) }),
}).passthrough().transform((raw) => ({
  id: raw.id,
  type: raw.type,
  driver: raw.nativeItemRef.driver?.trim() || null,
  nativeId: raw.nativeItemRef.nativeId.trim(),
  runId: raw.runId ?? null,
  providerTurnId: raw.providerTurnId ?? null,
  version: siblingVersion(raw),
}));
export type ActionItem = z.infer<typeof actionItem>;
/** What an entry of a thread says of a question or an approval, or null for any other entry. */
export const askedItem = (raw: unknown): QuestionItem | ApprovalItem | null => questionItem.safeParse(raw).data ?? approvalItem.safeParse(raw).data ?? null;
const session = z.object({ id: z.string(), cwd: z.string() });
const signInWords = (text: string | null | undefined) => hide(inOneDirection(text ?? '').trim());
/** What stands beside a field. T3 sets no limit to it, and only its own card shows a longer one. */
const MAX_LABEL = 300;
const besideField = z.string().max(MAX_LABEL);
const signInField = z.object({
  // T3 names them like this. This server reads no request with `__proto__` in it.
  name: z.string().regex(/^[A-Za-z][\w.-]{0,99}$/), label: besideField, placeholder: besideField.nullish(), secret: z.boolean().nullish(), optional: z.boolean().nullish(),
}).transform(({ name, label, placeholder, secret, optional }): SignInField => (
  { name, label: signInWords(label) || name, placeholder: signInWords(placeholder) || null, isHidden: secret !== false, isOptional: optional === true }));
/** T3 takes the values by the names of their fields, so two of one name could not both be given. Agents can ask for eight. */
const signInFields = z.array(signInField).min(1).max(20).refine((all) => new Set(all.map(({ name }) => name)).size === all.length);
/** The one value of a request that names none. */
function oneField(label: string, hint: unknown): SignInField[] | undefined {
  const read = besideField.nullish().safeParse(hint);
  return read.success ? [{ name: null, label, placeholder: signInWords(read.data) || null, isHidden: true, isOptional: false }] : undefined;
}
const maybeText = z.string().nullish().catch(null);
/** What a part of a request says. Null for one that a newer T3 sends in another form, which nobody can read here. */
const asText = (part: unknown) => (part == null ? '' : typeof part === 'string' ? part : null);
const askedFor = {
  id: threadId, runId: maybeText, reason: z.unknown(), url: z.unknown(), startedAt: maybeText, updatedAt: maybeText, completedAt: maybeText,
};
/** A page that a browser can open, and that does not hide behind the name of another one. A reader can have hidden a part of its address. */
export function pageOf(raw: string): string | null {
  const url = raw.length <= 8_192 && !raw.includes('[masked:') && URL.canParse(raw) ? new URL(raw) : null;
  return url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
}
/**
 * Names every word of a request, in whatever order T3 sends its parts, and whether it leaves an empty one out or not. The
 * same request has the same mark after a restart.
 */
const markOf = (parts: unknown) => createHash('sha256').update(JSON.stringify(parts, (_name, part: unknown) => (
  !part || typeof part !== 'object' || Array.isArray(part) ? part
    : Object.fromEntries(Object.entries(part).filter(([, one]) => one != null).sort(([a], [b]) => (a < b ? -1 : 1)))))).digest('hex');
/**
 * The entry with a sign-in, a key or a password that an agent asks for, or with a machine that T3 asks to connect. T3's
 * list names it by its own ID, and T3 keeps no request of it.
 */
export const signInItem = z.discriminatedUnion('type', [
  z.object({ ...askedFor, type: z.literal('secret_request'), secretStatus: z.string(), label: z.string(), placeholder: z.unknown(), fields: z.unknown(),
    /** `file` when the agent reads what is typed from a file of its own. Otherwise only T3 has it. */
    delivery: z.unknown() }),
  z.object({ ...askedFor, type: z.literal('link_request'), linkStatus: z.string(), label: maybeText, hint: maybeText,
    /** How much the agent wants to be allowed there. T3 has it chosen already in the window that asks for the link. */
    requestedAccess: maybeText }),
]).transform((item): SignIn => {
  const isSecret = item.type === 'secret_request';
  const [why, page] = [asText(item.reason), asText(item.url)?.trim() ?? null];
  const url = page ? pageOf(page) : null;
  const read = readableText(why ?? '');
  const reason = signInWords(read);
  const name = signInWords(isSecret ? item.label : item.label ?? item.hint).replace(/\s+/g, ' ');
  const whole = cutText(name, MAX_LABEL);
  // Each is read by itself: a reason that ends with "enter the code" says nothing of the name after it.
  const code = isSecret ? codeIn(reason) ?? codeIn(name) : null;
  // A list and an alert show this one, and only the open card the whole.
  const label = withoutCodes(whole, code, url);
  const fields = !isSecret ? [] : item.fields == null ? oneField(whole, item.placeholder) : signInFields.safeParse(item.fields).data;
  // A person reads all of it before they answer. Only blanks can be fewer.
  const isRead = why !== null && read === withoutLongBlanks(why) && page !== null && (!page || url !== null) && name === whole && fields !== undefined;
  const isHidden = [reason, whole, ...(fields ?? []).flatMap((field) => [field.label, field.placeholder])].some((text) => text?.includes('[masked:'));
  // A person has to know who gets what they type. Of a way that is new here, only T3 can say it.
  const isKnown = isSecret ? item.delivery == null || item.delivery === 'file' : !item.requestedAccess;
  const isWhole = isRead && !isHidden && isKnown;
  const form = isSecret && isWhole ? { isReadable: item.delivery === 'file' || item.fields != null,
    mark: markOf([item.id, item.label, item.reason, item.url, item.placeholder, item.delivery, item.fields]) } : null;
  return {
    id: item.id, kind: isSecret ? 'secret' : 'machine', label, state: isSecret ? item.secretStatus : item.linkStatus, runId: item.runId ?? null,
    askedAt: item.startedAt ?? item.updatedAt ?? '', endedAt: item.completedAt ?? null,
    words: { ...(whole !== label && { label: whole }), reason, url, code, fields: fields ?? [], isWhole }, form,
  };
});
/** Such a request as T3 has it. `state` is `pending` while it waits, and then says how it ended. */
export type SignIn = Pick<CardSignIn, 'id' | 'kind' | 'label'> & {
  words: SignInWords; state: string; runId: string | null; askedAt: string; endedAt: string | null;
  /** Null for what only T3 itself can take an answer to. */
  form: SignInForm | null;
};
export const run = z.object({
  id: threadId, status: z.string(), startedAt: z.string().nullish(), completedAt: z.string().nullish(),
  /** The message that started the run. T3 lists it after it stopped sending the message itself. */
  userMessageId: z.string().nullish(),
  /** The run itself among all that belongs to it, such as each tool and each question. */
  rootNodeId: z.string().nullish(),
  providerInstanceId: z.string().nullish(),
  /** T3 holds it back, as it does with all that waits when a run fails, until a person writes again. */
  queueHeld: z.boolean().nullish(),
});
export type Run = z.infer<typeof run>;
/**
 * What went wrong in a run and why. That is why the run failed when it is about the run itself, by `nodeId`. It stands
 * until T3 tries that run again and calls it cancelled.
 */
export const failure = z.object({
  id: z.string(), type: z.literal('error'), status: z.string(), runId: z.string().nullish(), nodeId: z.string().nullish(),
  failure: z.object({ class: z.string().nullish(), message: reason, resetAt: z.string().nullish() }),
}).transform(({ id, status, runId = null, nodeId = null, failure: { class: kind, message, resetAt } }) => (
  { id, stands: status === 'failed', runId, nodeId, reason: message, limitEndsAt: kind === 'usage_limit' ? resetAt ?? null : null }));
export type Failure = z.infer<typeof failure>;
/** The step of a message, with whoever sent one that no person wrote: a thread, one of another machine, or a scheduled task. */
export const messageStep = z.object({
  item: z.object({ senderThreadId: z.unknown(), linkedSender: z.unknown(), scheduledTaskId: z.unknown() }).nullable(),
});
export const projection = z.object({
  // The origin fields come along so a reply can check, on a fresh read, that no agent works in the thread for another.
  thread: shellThread.pick({
    id: true, title: true, archivedAt: true, settledAt: true, deletedAt: true,
    createdBy: true, parentThreadId: true, lineage: true, delegatedFrom: true, handoff: true,
  }).extend({ providerInstanceId: z.string().nullish().catch(undefined) }).optional(),
  messages: z.array(message).default([]), runtimeRequests: z.array(runtimeRequest).default([]),
  runs: z.array(run).default([]),
  /** The agents' sessions, each with the folder it works in. */
  providerSessions: z.array(z.unknown()).transform((all) => all.flatMap((one) => session.safeParse(one).data ?? [])).optional().catch(undefined),
});
export type Projection = z.infer<typeof projection>;
/** The folder of a thread as it was after a run, with how many files the run changed there. Of a long list T3 sends only a part, and says how many there are. */
const checkpoint = z.object({
  runId: z.string().nullish(), status: z.string(), files: z.array(z.unknown()).default([]),
  filesTotal: z.object({ count: z.number() }).optional().catch(undefined),
}).transform(({ runId, status, files, filesTotal }) => ({ runId: runId ?? null, isRead: status === 'ready', files: filesTotal?.count ?? files.length }));
/** A pull request that is linked with a thread. With `created` and `agent` for a source, the agent of the thread opened it or linked it. */
const linkedPull = z.object({ url: z.string().transform(pageOf), source: z.string(), linkedAt: z.string() });
/** How a thread came to its newest message, with what its runs changed. */
export const ending = projection.pick({ messages: true, runs: true }).extend({
  thread: z.object({ pullRequests: z.array(z.unknown()).transform((all) => all.flatMap((one) => linkedPull.safeParse(one).data ?? [])).catch([]) }),
  checkpoints: z.array(checkpoint),
});
export type Ending = z.infer<typeof ending>;
/**
 * A thread for who begins to follow it. Of all its entries only what went wrong is read here, and what asks a person:
 * the words of the questions and of the sign-ins, and which words an approval has. A window always has those that wait.
 */
export const followed = projection.extend({
  turnItems: z.array(z.unknown()).transform((items) => {
    // The agent's own steps are thousands in a long thread, and trying to read one as something else takes its time.
    const ofType = (...types: string[]) => items.filter((one) => types.includes(String((one as { type?: unknown } | null)?.type)));
    const approvals = ofType('approval_request').flatMap((one) => approvalItem.safeParse(one).data ?? []);
    const wantedIds = new Set(approvals.map((one) => one.nativeId).filter((one): one is string => Boolean(one)));
    const actions: ActionItem[] = [];
    // Keep every action matching an approval in the snapshot plus the newest few in case an approval follows right after.
    const tailStart = Math.max(0, items.length - 32);
    for (let i = 0; i < items.length; i += 1) {
      const one = items[i] as { type?: unknown; nativeItemRef?: { nativeId?: unknown } } | null;
      if (!one || typeof one.type !== 'string' || NON_ACTION_ITEMS.has(one.type)) continue;
      const nativeId = typeof one.nativeItemRef?.nativeId === 'string' ? one.nativeItemRef.nativeId : null;
      if (!nativeId || (i < tailStart && !wantedIds.has(nativeId))) continue;
      const parsed = actionItem.safeParse(one).data;
      if (parsed) actions.push(parsed);
    }
    return {
      wrong: ofType('error').flatMap((one) => failure.safeParse(one).data ?? []),
      questions: ofType('user_input_request').flatMap((one) => questionItem.safeParse(one).data ?? []),
      approvals,
      actions,
      signIns: ofType('secret_request', 'link_request').flatMap((one) => signInItem.safeParse(one).data ?? []),
    };
  }).optional().catch(undefined),
});
/**
 * One entry of a thread: something that was said, or a tool, a note or a checkpoint between that. A thread that was
 * forked begins with the entries of the thread before it, and in each the entries are numbered in order.
 */
const entry = z.object({ item: z.object({
  threadId, ordinal: z.number(), type: z.string(), status: z.string().nullish(), messageId: threadId.nullish(), runId: z.string().nullish(),
  createdBy: z.string().nullish(), text: spoken.nullish(),
  scheduledTaskId: z.string().nullish(), senderThreadId: z.string().nullish(), linkedSender: z.unknown().optional(), idleCompaction: z.unknown().optional(),
  startedAt: z.string().nullish(), completedAt: z.string().nullish(), updatedAt: z.string(),
}) });
const entries = z.array(z.unknown()).transform((items) => items.flatMap((item) => entry.safeParse(item).data?.item ?? []));
/** T3's own name of a place, which goes into the address that asks for the part before it. */
const cursor = z.string().max(8_000).nullish();
/**
 * A part of a thread, in T3's order, and the place where the part before it is found. With `null`, nothing
 * is before it. T3 has one answer for the newest part and another for the ones before.
 */
export const threadPart = z.union([
  z.object({ projection: z.object({ visibleTurnItems: entries }), historyCursor: cursor })
    .transform((part) => ({ entries: part.projection.visibleTurnItems, cursor: part.historyCursor ?? null })),
  z.object({ items: entries, nextCursor: cursor })
    .transform((part) => ({ entries: part.items, cursor: part.nextCursor ?? null })),
]);
export type ThreadPart = z.infer<typeof threadPart>;
/**
 * Where a thread holds some words. T3 counts each place, from the oldest on, and `navigation` names the entries around the one that was
 * asked for, each with the number of its first place.
 */
export const threadFind = z.object({
  /** False when T3 has not searched all of the thread. */
  complete: z.boolean().optional(),
  totalMatches: z.number(), match: z.object({ entryId: z.string() }).nullable(),
  navigation: z.array(z.object({ entryId: z.string(), startIndex: z.number(), count: z.number() })).default([]),
});
export type ThreadFind = z.infer<typeof threadFind>;
/** One entry of a thread by its ID, as part of it. */
export const threadEntry = z.object({ item: z.unknown() }).transform(({ item }): ThreadPart => ({ entries: entry.safeParse({ item }).data?.item ? [entry.parse({ item }).item] : [], cursor: null }));
/**
 * T3's number of a message. It counts everything that happens on a machine, so of a row of T3's list and
 * a message of the thread itself it says which one is older. A T3 that sends no number is taken at its word.
 */
export const sequence = z.number().optional().catch(undefined);
export const streamEvent = z.discriminatedUnion('type', [
  // T3's full thread list. `unread` names the threads it holds in a row that could not be read: they
  // did not leave the list, so what is known of them stays.
  z.object({ type: z.literal('snapshot'), threads: z.array(shellThread), unread: z.array(threadId).optional() }),
  // Its projects come with that list, and are told of apart from it, since either can be read without the other.
  z.object({ type: z.literal('projects'), projects: z.array(project) }),
  z.object({ type: z.literal('project.updated'), project }),
  z.object({ type: z.literal('project.removed'), projectId: threadId }),
  z.object({ type: z.literal('settings'), settings: newThreadSettings }),
  z.object({ type: z.literal('thread.updated'), thread: shellThread, sequence }),
  z.object({ type: z.literal('thread.removed'), threadId }),
  z.object({ type: z.literal('catalog'), providers: z.array(provider), plans: z.custom<readonly T3ProviderLimits[]>().optional() }),
  z.object({ type: z.literal('message.updated'), threadId, message }),
  z.object({ type: z.literal('runtime-request.updated'), threadId, request: runtimeRequest, sequence }),
  z.object({ type: z.literal('question.updated'), threadId, item: z.custom<QuestionItem>() }),
  z.object({ type: z.literal('approval.updated'), threadId, item: z.custom<ApprovalItem>() }),
  z.object({ type: z.literal('approval-sibling.updated'), threadId, item: z.custom<ActionItem>() }),
  z.object({ type: z.literal('sign-in.updated'), threadId, item: z.custom<SignIn>(), sequence }),
  // T3 has no sign-in by that ID any more, so nobody can say how it ended.
  z.object({ type: z.literal('sign-in.gone'), threadId, id: threadId }),
  z.object({ type: z.literal('run.updated'), threadId, run, sequence }),
  z.object({ type: z.literal('queue.updated'), threadId, run }),
  z.object({ type: z.literal('failure.updated'), threadId, failure }),
  z.object({ type: z.literal('projection'), threadId, projection: followed, sequence }),
  // Something else of the thread that its conversation may show, such as that a message reached the agent.
  // Without a thread, T3 said something that cannot be read, which may be about any of them.
  z.object({ type: z.literal('conversation.updated'), threadId: threadId.optional(), forCards: z.enum(['certain', 'perhaps']).optional() }),
]);
export type StreamEvent = z.infer<typeof streamEvent>;
/**
 * Whether a card may come from what T3 said, or close by it. `perhaps` stands for all that nobody here can read:
 * then what the history reader finds changed in T3's database says it.
 */
export type ForCards = 'certain' | 'perhaps' | null;
export class HostError extends Error {
  /** `said` is what T3 itself gave as the reason. It can name folders, so it is read here and never shown. */
  constructor(message: string, readonly status = 400, readonly said?: string) { super(message); }
}
/** This T3 has nothing by that name, such as one from before it was added. */
export class UnknownMethod extends HostError {
  constructor() { super('T3 refused the request.', 502); }
}
/** T3 gave no part of a thread from before the ones that are known. */
export const notGiven = () => new HostError('T3 did not give the earlier messages.', 502);
/** The address is on a home network and not encrypted. Nothing was sent to it, and the person may say yes to it. */
export class Unencrypted extends HostError {}
/** The reply went out and T3 did not say what became of it. After any other error nothing was sent. */
export class UnknownOutcome extends HostError {}
/** T3 did not take the answer, because it no longer waits for it: what was asked is over, or is something else by now. */
export class NoLongerAsked extends HostError {}
export class AuthError extends HostError {
  constructor(message = 'T3 ended this connection. Connect this machine again.') { super(message, 403); }
}
