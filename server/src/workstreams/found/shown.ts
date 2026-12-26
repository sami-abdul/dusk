import { NO_BUILDS, WORK_PLACE_KINDS, WORKSTREAM_STANDINGS } from '@dusk/shared/types';
import type { FoundTask, FoundWorkstream, FoundWorkstreamDetail, WorkPlace, WorkstreamNeed } from '../../types.js';
import type { StandingPiece } from '../finished/finished.js';
import { placeKey } from './kept.js';
import type { FoundList, Listed, ListedWorkstream } from './look.js';
import { inOrder, needsIn, type ThreadNeed } from './needs.js';
import type { Builds, RowNow } from './builds.js';
import { nothing, picks, type PlaceShare, type Share } from './shares.js';
import { isForToday, isoOf, nextOf, standingOf, waitsIn, type Now, type OpenAsk } from './standing.js';

/** What the page shows of the list: how each row stands now, where it lives and what is in it. */

type Detail = Pick<FoundWorkstreamDetail, 'waits' | 'tasks' | 'pullRequests'>;
const HOUR = 3_600_000;
const NOTHING = nothing();
/** A row that an earlier version put away has none of them. */
const UNTOLD = { finished: [], progress: null, stages: NO_BUILDS } satisfies Partial<FoundWorkstream>;

/** What the threads ask of the person. */
export interface Asked {
  /** The asks that the Inbox shows, what needs them first in front. */
  open: readonly OpenAsk[];
  /** What they put off, or what an agent needs them for later. */
  later: readonly ThreadNeed[];
}

/** The threads of a workstream, each as `<environmentId>:<threadId>`. */
export const refsOf = ({ one, share }: Listed): string[] => [...new Set([...one.threads, ...share?.threads.map(({ ref }) => ref) ?? []])];

/** What of it came from the workstream's threads, in the order that it had. */
function from<T extends { ref: string }>(row: Listed, all: readonly T[]): T[] {
  if (!all.length) return [];
  const refs = new Set(refsOf(row));
  return all.filter(({ ref }) => refs.has(ref));
}

/** The ID of a place on the page. Two workstreams can each have picked tasks of one project. */
export const placeIdOf = (share: PlaceShare, { id }: Pick<ListedWorkstream, 'id'>) => (share.part?.by === 'chosen' ? `${placeKey(share)}:${id}` : placeKey(share));

/** Whether these picked tasks are in a part of the project that stands there too. The person can name some of what is there anyway. */
const isSaid = ({ id, part, tasks }: PlaceShare, { places }: ListedWorkstream, list: FoundList | null) => part?.by === 'chosen'
  && (tasks ?? []).every((key) => { const task = list?.work.tasks.get(key); return task && places.some((other) => other.id === id && other.part?.by !== 'chosen' && picks(other, task)); });

function placesOf({ one }: Listed, list: FoundList | null, rows: readonly Listed[]): WorkPlace[] {
  return one.places.filter((share) => !isSaid(share, one, list)).flatMap((share): WorkPlace[] => {
    const id = placeIdOf(share, one);
    const place = list?.work.places.get(share.id);
    const before = one.shown?.places.find((known) => known.id === id);
    const isShared = rows.some((other) => other.one !== one && other.one.places.some((known) => known.id === share.id));
    if (place) return [{ id, kind: place.kind, name: place.name, url: place.url, part: share.part, shared: isShared }];
    return before ? [{ ...before, shared: isShared }] : [];
  }).sort((a, b) => WORK_PLACE_KINDS.indexOf(a.kind) - WORK_PLACE_KINDS.indexOf(b.kind) || a.name.localeCompare(b.name));
}

type Said = 'id' | 'groupId' | 'name' | 'namedBy' | 'context' | 'pinned' | 'backSince';
/**
 * One that no look has read since the start: as it was last on the screen, but for the days that passed since and for what is
 * asked there, which the Inbox knows by itself. What an earlier version put away says nothing of when it needs the person.
 */
function unread(before: FoundWorkstream | null, { open, later }: Asked, now: Now): Omit<FoundWorkstream, Said> {
  const needs = needsIn(NOTHING, [...open, ...later], now);
  const asked = standingOf(NOTHING, open, needs, now);
  if (!before) return { about: null, places: [], ...UNTOLD, ...asked, ...(open.length ? {} : { status: null }) };
  const { apart = before.standing === 'needs_you' ? 'moving' : before.standing } = before;
  // A task or a review of then is known again with the look. An ask of then can be answered by now.
  const neededThen = [before.nextNeeded, before.thenNeeded].flat().filter((need) => need && !need.card) as WorkstreamNeed[];
  const { nextNeeded, thenNeeded } = nextOf(inOrder([...needs, ...neededThen], (need) => need, now), now);
  const standing = isForToday(nextNeeded, now) ? 'needs_you' : apart;
  const { status, next } = isForToday(needs[0] ?? null, now) ? asked : { status: standing === before.standing ? before.status : null, next: before.next };
  return { ...UNTOLD, ...before, apart, nextNeeded, thenNeeded, standing, status, next, waitsOn: standing === 'waiting' ? before.waitsOn : [], asks: asked.asks, askCards: asked.askCards };
}

/** Every news of a machine asks for the whole list, and a row only changes with a look, its asks, its builds or the hour. */
const known = new WeakMap<Listed, { at: string; shown: FoundWorkstream; live?: RowNow | null }>();

function showRow(row: Listed, list: FoundList | null, rows: readonly Listed[], all: Asked, now: Now, builds?: Builds | null): FoundWorkstream {
  const { one } = row;
  const live = builds?.of(row);
  const share = live?.share ?? row.share;
  const said = { id: one.id, groupId: one.group, name: one.name, namedBy: one.namedBy, context: one.context, pinned: one.pinned, backSince: one.backSince };
  const asked: Asked = { open: from(row, all.open), later: from(row, all.later) };
  if (!share) return { ...unread(one.shown, asked, now), ...said };
  const at = `${now.today}|${now.zone}|${Math.floor(now.now / HOUR)}|${now.putOff.size ? JSON.stringify([...now.putOff]) : ''}|${asked.open.length || asked.later.length ? JSON.stringify(asked) : ''}`;
  const before = known.get(row);
  if (before?.at === at && before.live === live) return before.shown;
  const needs = needsIn(share, [...asked.open, ...asked.later], now);
  const shown: FoundWorkstream = { ...said, about: null, ...UNTOLD, ...standingOf(share, asked.open, needs, now, live?.running), stages: live?.stages ?? NO_BUILDS, progress: live?.progress ?? null, ...(live?.landed.length ? { hasLanded: true } : {}), places: placesOf(row, list, rows) };
  known.set(row, { at, shown, live });
  return shown;
}

/** A row with the work that waits in it for the person's look, the newest first. What needs them there by today goes before that. */
function withFinished(row: FoundWorkstream, all: readonly StandingPiece[]): FoundWorkstream {
  const finished = all.map(({ piece }) => piece);
  if (!finished.length) return row;
  return { ...row, finished, apart: 'done', ...(row.standing === 'needs_you' ? {} : { standing: 'done', status: finished[0].what, waitsOn: [] }) };
}

/** All rows of the list, in the order to show them within their group. Among those that stand alike, the one that needs the person first goes first. */
export function showRows(rows: readonly Listed[], list: FoundList | null, asked: Asked, now: Now, finished: readonly StandingPiece[] = [], builds?: Builds | null): FoundWorkstream[] {
  const shown = rows.map((row) => withFinished(showRow(row, list, rows, asked, now, builds), from(row, finished)))
    .sort((a, b) => (b.movedAt ?? '').slice(0, 10).localeCompare((a.movedAt ?? '').slice(0, 10)) || a.name.localeCompare(b.name));
  return inOrder(shown, ({ nextNeeded }) => nextNeeded, now).sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || WORKSTREAM_STANDINGS.indexOf(a.standing) - WORKSTREAM_STANDINGS.indexOf(b.standing));
}

const isOpen = ({ tasks, pulls }: Share): Share => ({ ...nothing(), tasks: tasks.filter(({ open }) => open), pulls });
/** What stands under a group and in none of its workstreams, as far as it is open. */
export const looseOf = (list: FoundList | null, group: string): Share => isOpen(list?.loose.get(group) ?? NOTHING);

/** What is in one, the newest first. */
export function detailOf(share: Share | null, now: Now): Detail {
  if (!share) return { waits: [], tasks: [], pullRequests: [] };
  const tasks = share.tasks.map(({ issue, mine }): FoundTask => {
    const { parent = null, createdAt = null, startedAt = null, doneAt = null } = issue;
    return { ...issue, mine, module: null, parent, createdAt, startedAt, doneAt };
  }).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  const pullRequests = [...share.pulls].sort((a, b) => b.movedAt - a.movedAt).map(({ shown, movedAt }) => ({ ...shown, movedAt: isoOf(movedAt) }));
  return { waits: waitsIn(share, now), tasks, pullRequests };
}
