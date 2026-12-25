import { asBegun, inOrder, markOf, saysDone, time, type MessageMark } from '../../t3-host/asks.js';
import type { Ending } from '../../t3-host/types.js';
import { namedIn } from './report.js';

/*
 * Says without a plan whether an agent has finished something for the person to look at. It goes by what T3 saw and by what
 * the report itself names to look at. No rule here guesses what words mean: the plan says it once it has read the report.
 */

/** T3 looks at the files a moment after a run is over. What it has not said by then it will never say. */
const LOOKED_MS = 10 * 60_000;

/** What is known of a conversation before T3 says how it came to its newest message. */
export interface Known {
  threadId: string;
  /** When the person last wrote there, in milliseconds. */
  wroteAt: number;
  /** When the newest piece was finished that is known there, in milliseconds. What was made until then belongs to that one. */
  pieceAt: number;
  /** The newest message that the plan has read. It has the say about all until there. */
  readTo?: string;
}

/** The message that says so, and where to look at it when there is one such place. */
export interface Found {
  messageId: string;
  at: string;
  text: string;
  url: string | null;
}

/** `later`: T3 has yet to say how the run ended, or what it changed. Null: nothing there is known to be finished. */
export function firstLook(ending: Ending, { threadId, wroteAt, pieceAt, readTo }: Known, now: number): Found | 'later' | null {
  const { runs, checkpoints, thread } = ending;
  const messages = inOrder(ending);
  const marks = asBegun(messages.map((message) => markOf(message, threadId)));
  const turn = (mark?: MessageMark) => runs.findIndex(({ id }) => id === mark?.runId);
  const orders = marks.filter(({ human }) => human);
  const wrote = Math.max(wroteAt, ...orders.map(({ at }) => at));
  const lastOrder = Math.max(...orders.map(turn));
  const said = marks.filter(({ agent, streaming, length }) => agent && !streaming && length > 0);
  const last = said.at(-1);
  if (!last || !saysDone(last)) return null;
  const read = said.findIndex(({ id }) => id === readTo);
  // The newest report comes first. When nothing came of it, as after a word of thanks from another agent, the one before it counts.
  for (let index = said.length - 1; index > read; index--) {
    const report = said[index];
    if (!saysDone(report)) continue;
    const [at, doneAt] = [turn(report), time(report.finishedAt)];
    const run = runs[at];
    // What the person wrote meanwhile can wait for the next run, and then it is older than the end of this one.
    if (doneAt <= pieceAt || doneAt < wrote || (run && lastOrder > at)) return null;
    if (run && run.status !== 'completed') {
      if (!run.completedAt) return 'later';
      continue;
    }
    // An agent can need several runs, whoever began them. What came before another report belongs to that one, and what came
    // before the run that took the last words of the person is no answer to them, also when it ended after they were written.
    const first = Math.max(turn(said.slice(0, index).findLast(saysDone)) + 1, lastOrder);
    const its = runs.slice(Math.min(first, at), at + 1).filter((one) => one === run || (time(one.completedAt) > wrote && time(one.startedAt) >= pieceAt));
    const since = its[0]?.startedAt;
    const pulls = thread.pullRequests.filter(({ source, linkedAt }) => (source === 'created' || source === 'agent') && since && time(linkedAt) >= time(since));
    const looks = checkpoints.filter(({ runId }) => its.some(({ id }) => id === runId));
    const { text } = messages.find(({ id }) => id === report.id)!;
    const named = namedIn(text);
    // T3 cannot look at the files of every run, for example when the agent works in another folder. That says nothing either way.
    if (pulls.length || looks.some(({ isRead, files }) => isRead && files > 0) || named.isThere) {
      return { messageId: report.id, at: report.finishedAt, text, url: (pulls.length === 1 ? pulls[0].url : null) ?? named.url };
    }
    if (run && !looks.some(({ runId }) => runId === run.id) && now - time(run.completedAt) < LOOKED_MS) return 'later';
  }
  return null;
}
