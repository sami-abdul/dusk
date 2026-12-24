import { inOrder, lastSaid, markOf, saysDone, time } from '../../t3-host/asks.js';
import type { Ending } from '../../t3-host/types.js';

/*
 * Says without a plan whether an agent has finished something that the person ordered. It goes only by what T3 knows for
 * sure. No rule here guesses what words mean, so a message that merely sounds finished is left to the plan.
 */

/** T3 looks at the files a moment after a run is over. What it has not said by then it will never say. */
const LOOKED_MS = 10 * 60_000;

/** The message that says so, and the pull request that its run opened or linked. */
export interface Found {
  messageId: string;
  at: string;
  text: string;
  url: string | null;
}

/** `later`: T3 has yet to say how the run ended, or what it changed. Null: nothing is finished for the person. */
export function firstLook(ending: Ending, threadId: string, now: number): Found | 'later' | null {
  const { runs, checkpoints, thread } = ending;
  const messages = inOrder(ending);
  const marks = messages.map((message) => markOf(message, threadId));
  const said = lastSaid(marks);
  const at = runs.findIndex(({ id }) => id === said?.runId);
  const run = runs[at];
  if (!said || !saysDone(said) || !run) return null;
  if (run.status !== 'completed') return run.completedAt ? null : 'later';
  // A run can begin with the message of another agent or of a schedule, and then its report is for those.
  if (!marks.some(({ id, human }) => human && id === run.userMessageId)) return null;
  // What the person wrote meanwhile can wait for the next run, and then it is older than the end of this one.
  if (marks.some(({ human, runId, at: wroteAt }) => human && (wroteAt > said.at || runs.findIndex(({ id }) => id === runId) > at))) return null;
  const [pull] = thread.pullRequests.filter(({ source, linkedAt }) => (source === 'created' || source === 'agent') && run.startedAt && time(linkedAt) >= time(run.startedAt))
    .sort((a, b) => time(b.linkedAt) - time(a.linkedAt));
  const its = checkpoints.filter(({ runId }) => runId === run.id);
  if (!pull && !its.some(({ isRead, files }) => isRead && files > 0)) return !its.length && now - time(run.completedAt) < LOOKED_MS ? 'later' : null;
  return { messageId: said.id, at: said.finishedAt, text: messages.find(({ id }) => id === said.id)!.text, url: pull?.url ?? null };
}
