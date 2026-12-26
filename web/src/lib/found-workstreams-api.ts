import { apiFetch, type CardReplyResult, type ReplyAttachment } from './api';
import type {
  FoundWorkstreamDetail, WorkBuildChange, WorkBuildsAnswer, WorkGroupChange, WorkGroupDetail, WorkGroupMake, WorkPlaceMove, WorkstreamChange, WorkstreamDismiss, WorkstreamMerge,
  WorkMessageChange, WorkMessagesAnswer, WorkReminderMade, WorkReminderMake, WorkstreamsAnswer, WorkstreamsChanged, WorkstreamsUndo,
} from './types';

const base = '/api/workstreams';
const at = (...parts: string[]) => [base, ...parts.map(encodeURIComponent)].join('/');

function whole<T extends WorkstreamsAnswer>(answer: T): T {
  if (![answer?.groups, answer?.workstreams, answer?.dismissed, answer?.tools?.configured].every(Array.isArray) || !answer.finding) {
    throw new Error('Incomplete answer from the server');
  }
  return answer;
}

/** Every change answers with the whole list as it is afterwards. A refused one throws the server's words. */
async function send(method: 'POST' | 'PATCH', url: string, body: object = {}): Promise<WorkstreamsChanged> {
  return whole(await apiFetch<WorkstreamsChanged>(url, { method, body: JSON.stringify(body) }));
}

/** The groups and workstreams, and how far the finding is. `subscribeWorkstreamsFound` says when to read again. */
export async function readFoundWorkstreams(signal?: AbortSignal): Promise<WorkstreamsAnswer> {
  return whole(await apiFetch<WorkstreamsAnswer>(base, { signal }));
}

async function opened<T extends FoundWorkstreamDetail | WorkGroupDetail>(id: string, url: string, signal?: AbortSignal): Promise<T> {
  const detail = await apiFetch<T>(url, { signal });
  if (detail?.id !== id || ![detail.waits, detail.tasks, detail.pullRequests].every(Array.isArray)) {
    throw new Error('Incomplete answer from the server');
  }
  return detail;
}

/** One workstream with what waits in it, its tasks and its pull requests. */
export const readFoundWorkstream = (id: string, signal?: AbortSignal) => opened<FoundWorkstreamDetail>(id, at(id), signal);
/** Those of its pull requests that were merged before a date, the newest first. */
export const readOlderBuilds = (id: string, before: string) => apiFetch<WorkBuildsAnswer>(`${at(id, 'builds')}?before=${encodeURIComponent(before)}`);
/** What belongs to a group and to none of its workstreams. */
export const readWorkGroup = (id: string, signal?: AbortSignal) => opened<WorkGroupDetail>(id, at('groups', id), signal);

/** Has GitHub, Linear and Plane read now. What they say is in the list from then on. */
export async function readToolsNow(): Promise<void> {
  await apiFetch(at('tracker', 'refresh'), { method: 'POST', body: '{}' });
}
/** Looks again. It answers at once, and `finding.state` moves on from there. */
export const findWorkstreams = () => send('POST', at('find'));
export const changeWorkstream = (id: string, change: WorkstreamChange) => send('PATCH', at(id), change);
/** Takes one out of the list. A duplicate goes into another one. */
export const dismissWorkstream = (id: string, why: WorkstreamDismiss) => send('POST', at(id, 'dismiss'), why);
/** Brings a dismissed one back, a duplicate too, with the ID it had. */
export const restoreWorkstream = (id: string) => send('POST', at(id, 'restore'));
export const mergeWorkstream = (id: string, into: string) => send('POST', at(id, 'merge'), { into } satisfies WorkstreamMerge);
export const moveBuild = (workstream: string, id: string, change: WorkBuildChange) =>
  send('PATCH', `${at('builds', id)}?workstream=${encodeURIComponent(workstream)}`, change);
export const movePlace = (placeId: string, to: WorkPlaceMove) => send('PATCH', at('places', placeId), to);
export const makeWorkGroup = (name: string) => send('POST', at('groups'), { name } satisfies WorkGroupMake);
export const changeWorkGroup = (id: string, change: WorkGroupChange) => send('PATCH', at('groups', id), change);
/** What an agent finished looks good to the person, so it leaves the list. Nobody is told. */
export const seenFinished = (id: string) => send('POST', at('finished', id, 'seen'));

export interface FinishedReplyOptions {
  clientRequestId: string;
  confirmNotDelivered?: boolean;
  lane?: 'min' | 'max' | null;
  attachments?: ReplyAttachment[];
  signal?: AbortSignal;
}
/** Tells the agent about what it finished, the way a reply to a card goes. Once T3 has it, the piece is over. */
export const replyToFinished = (id: string, message: string, { signal, ...options }: FinishedReplyOptions) =>
  apiFetch<CardReplyResult>(at('finished', id, 'reply'), { method: 'POST', signal, body: JSON.stringify({ message, ...options }) });

/** Takes the last change back, with the `undo` that it answered. */
export const undoWorkstreams = (undo: string) => send('POST', at('undo'), { undo } satisfies WorkstreamsUndo);

/** What was said about what is in a workstream. */
export async function readWorkMessages(id: string, signal?: AbortSignal): Promise<WorkMessagesAnswer> {
  const answer = await apiFetch<WorkMessagesAnswer>(at(id, 'messages'), { signal });
  if (![answer?.messages, answer?.matters].every(Array.isArray)) throw new Error('Incomplete answer from the server');
  return answer;
}
/** Says that a message is about something, or that it is not, or takes that back. */
export const changeWorkMessage = (id: string, change: WorkMessageChange) =>
  apiFetch<{ ok: true }>(at('messages', id), { method: 'PATCH', body: JSON.stringify(change) });
/** Writes the draft of a reminder, or finds the one that is still open. Only the person sends it. */
export const writeReminder = (id: string, who: WorkReminderMake) =>
  apiFetch<WorkReminderMade>(at(id, 'reminders'), { method: 'POST', body: JSON.stringify(who) });
