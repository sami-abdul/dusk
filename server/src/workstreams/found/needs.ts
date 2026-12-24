import { aboutTask, pullBuild } from '@dusk/shared/types';
import { calendarDayOf, compareCardWhen, parseIsoDay, resolveWhenPoint, whenCardNeeded } from '@dusk/shared/when-needed';
import type { InboxCard, WorkstreamNeed } from '../../types.js';
import type { Share } from './shares.js';
import { byUrgency, cut, inReview, TITLE_CHARS, type Now } from './standing.js';

/*
 * Says when the person is needed next in a workstream, and for what. Which day something belongs to and what comes first is
 * for `when-needed.ts` to say, as in the list of Needs you, so that both say the same of one card.
 */

/** Something that needs the person, with the thread it came from as `<environmentId>:<threadId>`. */
export interface ThreadNeed {
  ref: string;
  need: WorkstreamNeed;
}

const NEED: Omit<WorkstreamNeed, 'what'> = { now: false, day: null, at: null, is: 'by', card: null, about: null, url: null };

/** When an open card needs the person, and for which of its questions. */
export function needOfCard(card: InboxCard, now: number, zone?: string): WorkstreamNeed {
  const { heading, item, ask } = whenCardNeeded(card, now, zone);
  const need = { ...NEED, what: cut(ask?.ask || card.summary || card.title) || 'Reply requested', card: card.id };
  if (!item || item.isNow) return { ...need, now: heading.kind === 'today' };
  return { ...need, day: item.day.iso, at: item.atMs === null ? null : new Date(item.atMs).toISOString(), is: item.is };
}

/** The same need from the time on until which the person put it off. */
export const notBefore = (need: WorkstreamNeed, until: number, zone?: string): WorkstreamNeed =>
  ({ ...need, now: false, day: calendarDayOf(until, zone).iso, at: new Date(until).toISOString(), is: 'from' });

/** Puts in front what needs the person first. What needs them at the same time stays in its order. */
export const inOrder = <T>(all: readonly T[], needOf: (one: T) => WorkstreamNeed | null, { now, zone }: Pick<Now, 'now' | 'zone'>): T[] =>
  all.map((one) => ({ one, when: resolveWhenPoint(needOf(one), now, zone) })).sort((a, b) => compareCardWhen(a.when, b.when)).map(({ one }) => one);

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
  return inOrder([...asked.map(({ need }) => need), ...due, ...reviews], (need) => need, at);
}
const webUrl = (url: string | null) => (url && /^https?:\/\//iu.test(url) ? url : null);
