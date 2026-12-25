import { aboutTask, pullBuild } from '@dusk/shared/types';
import { calendarDayOf, compareNextWhen, parseIsoDay, resolveWhenPoint, whenCardNeeded, whenQuestionsNeeded, type CardWhen } from '@dusk/shared/when-needed';
import type { InboxCard, WorkstreamNeed } from '../../types.js';
import type { Share } from './shares.js';
import { byUrgency, cut, inReview, TITLE_CHARS, type Now } from './standing.js';

/*
 * Says when the person is needed next in a workstream, and for what. Which day something belongs to and what comes first is
 * for `when-needed.ts` to say, so that Needs you and Workstreams say the same of one card.
 */

/** Something that needs the person, with the thread it came from as `<environmentId>:<threadId>`. */
export interface ThreadNeed {
  ref: string;
  /** The group that its card has in the Inbox. It counts there when the list has the thread in none. */
  groupId: string | null;
  need: WorkstreamNeed;
  /** What else the same card asks for, each at a time of its own. */
  more?: readonly WorkstreamNeed[];
}

const NEED: Omit<WorkstreamNeed, 'what'> = { now: false, day: null, at: null, is: 'by', card: null, about: null, url: null };

/** When an open card needs the person, and for which of its questions. */
export const needOfCard = (card: InboxCard, now: number, zone?: string): WorkstreamNeed => needAt(card, whenCardNeeded(card, now, zone));

function needAt(card: InboxCard, { heading, item, ask }: CardWhen): WorkstreamNeed {
  const need = { ...NEED, what: cut(ask?.ask || card.summary || card.title) || 'Reply requested', card: card.id };
  if (!item || item.isNow) return { ...need, now: heading.kind === 'today' };
  return { ...need, day: item.day.iso, at: item.atMs === null ? null : new Date(item.atMs).toISOString(), is: item.is };
}

/** Its other questions, as far as each has a day of its own or holds an agent up now. */
export function moreOfCard(card: InboxCard, now: number, zone?: string): WorkstreamNeed[] {
  const { ask: first } = whenCardNeeded(card, now, zone);
  return whenQuestionsNeeded(card, now, zone).filter(({ ask }) => ask !== first).map((when) => needAt(card, when));
}

/** The same need from the time on until which the person put it off. */
export const notBefore = (need: WorkstreamNeed, until: number, zone?: string): WorkstreamNeed =>
  ({ ...need, now: false, day: calendarDayOf(until, zone).iso, at: new Date(until).toISOString(), is: 'from' });

/** Puts in front what needs the person first. What needs them at the same time stays in its order. */
export const inOrder = <T>(all: readonly T[], needOf: (one: T) => WorkstreamNeed | null, { now, zone }: Pick<Now, 'now' | 'zone'>): T[] =>
  all.map((one) => ({ one, when: resolveWhenPoint(needOf(one), now, zone) })).sort((a, b) => compareNextWhen(a.when, b.when)).map(({ one }) => one);

/** All that needs the person there, what needs them first in front. A task of theirs that others review needs them in no case, and a review has no day. */
export function needsIn({ tasks, pulls }: Pick<Share, 'tasks' | 'pulls'>, asked: readonly ThreadNeed[], at: Now): WorkstreamNeed[] {
  const waiting = inReview({ tasks, pulls }, at.me);
  const due = tasks.filter((task) => task.open && task.mine && !waiting.has(task)).sort(byUrgency).flatMap(({ id, issue }): WorkstreamNeed[] => {
    const day = parseIsoDay(issue.dueDate)?.iso;
    if (!day) return [];
    const need = { ...NEED, what: cut(issue.title) || issue.issueKey, day, about: aboutTask(issue), url: webUrl(issue.url) };
    const until = at.putOff.get(id) ?? 0;
    return [until > at.now ? notBefore(need, until, at.zone) : need];
  });
  const reviews = pulls.filter(({ review }) => review).map(({ shown }) => ({ ...NEED, what: `Review “${cut(shown.title, TITLE_CHARS)}”`, about: pullBuild(shown.url), url: webUrl(shown.url) }));
  return inOrder([...asked.flatMap(({ need, more = [] }) => [need, ...more]), ...due, ...reviews], (need) => need, at);
}
const webUrl = (url: string | null) => (url && /^https?:\/\//iu.test(url) ? url : null);
