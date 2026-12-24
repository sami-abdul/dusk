import { NO_BUILDS, WORK_PLACE_KINDS, WORKSTREAM_STANDINGS } from '@dusk/shared/types';
import type { FoundTask, FoundWorkstream, FoundWorkstreamDetail, WorkPlace } from '../../types.js';
import type { StandingPiece } from '../finished/finished.js';
import { placeKey } from './kept.js';
import type { FoundList, Listed, ListedWorkstream } from './look.js';
import { picks, type PlaceShare, type Share } from './shares.js';
import { isoOf, standingOf, waitsIn, type Now, type OpenAsk } from './standing.js';

/** What the page shows of the list: how each row stands now, where it lives and what is in it. */

type Detail = Pick<FoundWorkstreamDetail, 'waits' | 'tasks' | 'pullRequests'>;
const HOUR = 3_600_000;
const NOTHING: Share = { threads: [], tasks: [], pulls: [] };
/** A row that an earlier version put away has none of them. */
const UNTOLD = { finished: [], progress: null, stages: NO_BUILDS } satisfies Partial<FoundWorkstream>;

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

/** One that was never on the screen, until a look says what is in it. */
function unread(asks: readonly OpenAsk[], now: Now): Omit<FoundWorkstream, 'id' | 'groupId' | 'name' | 'namedBy' | 'context' | 'pinned' | 'backSince'> {
  const { status, ...standing } = standingOf(NOTHING, asks, now);
  return { about: null, places: [], ...UNTOLD, ...standing, status: asks.length ? status : null };
}

/** Every news of a machine asks for the whole list, and a row only changes with a look, with its asks or with the hour. */
const known = new WeakMap<Listed, { at: string; shown: FoundWorkstream }>();

function showRow(row: Listed, list: FoundList | null, rows: readonly Listed[], asks: readonly OpenAsk[], now: Now): FoundWorkstream {
  const { one, share } = row;
  const said = { id: one.id, groupId: one.group, name: one.name, namedBy: one.namedBy, context: one.context, pinned: one.pinned, backSince: one.backSince };
  // Until the first look after a start it is as it was last on the screen, but for what is asked there now.
  if (!share) {
    const { standing, status, next, waitsOn, asks: count, askCards } = unread(asks, now);
    return { ...UNTOLD, ...(one.shown ?? unread(asks, now)), ...(asks.length ? { standing, status, next, waitsOn, asks: count, askCards } : {}), ...said };
  }
  const at = JSON.stringify([now.today, Math.floor(now.now / HOUR), asks]);
  const before = known.get(row);
  if (before?.at === at) return before.shown;
  const shown: FoundWorkstream = { ...said, about: null, ...UNTOLD, ...standingOf(share, asks, now), places: placesOf(row, list, rows) };
  known.set(row, { at, shown });
  return shown;
}

/** A row with the work that waits in it for the person's look, the newest first. What needs them there goes before that. */
function withFinished(row: FoundWorkstream, all: readonly StandingPiece[]): FoundWorkstream {
  const finished = all.map(({ piece }) => piece);
  if (!finished.length) return row;
  return { ...row, finished, ...(row.standing === 'needs_you' ? {} : { standing: 'done', status: finished[0].what, waitsOn: [] }) };
}

/** All rows of the list, in the order to show them within their group. */
export const showRows = (rows: readonly Listed[], list: FoundList | null, asks: readonly OpenAsk[], now: Now, finished: readonly StandingPiece[] = []): FoundWorkstream[] =>
  rows.map((row) => withFinished(showRow(row, list, rows, from(row, asks), now), from(row, finished))).sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || WORKSTREAM_STANDINGS.indexOf(a.standing) - WORKSTREAM_STANDINGS.indexOf(b.standing)
    || (b.movedAt ?? '').slice(0, 10).localeCompare((a.movedAt ?? '').slice(0, 10)) || a.name.localeCompare(b.name));

const isOpen = ({ tasks, pulls }: Share): Share => ({ threads: [], tasks: tasks.filter(({ open }) => open), pulls });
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
