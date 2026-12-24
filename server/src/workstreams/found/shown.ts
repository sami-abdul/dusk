import { WORK_PLACE_KINDS, WORKSTREAM_STANDINGS } from '@dusk/shared/types';
import type { FoundTask, FoundWorkstream, FoundWorkstreamDetail, WorkPlace } from '../../types.js';
import { placeKey } from './kept.js';
import type { FoundList, Listed } from './look.js';
import type { Share } from './shares.js';
import { standingOf, waitsIn, type Now, type OpenAsk } from './standing.js';

/** What the page shows of the list: how each row stands now, where it lives and what is in it. */

type Detail = Pick<FoundWorkstreamDetail, 'waits' | 'tasks' | 'pullRequests'>;
const HOUR = 3_600_000;

/** The asks of a workstream's threads, the most urgent first. */
function asksOf({ one, share }: Listed, asks: readonly OpenAsk[]): OpenAsk[] {
  if (!asks.length) return [];
  const refs = new Set([...one.threads, ...share.threads.map(({ ref }) => ref)]);
  return asks.filter(({ ref }) => refs.has(ref));
}

function placesOf({ one }: Listed, list: FoundList | null, rows: readonly Listed[]): WorkPlace[] {
  return one.places.flatMap((share): WorkPlace[] => {
    // Two can each have picked tasks of one project.
    const id = share.part?.by === 'chosen' ? `${placeKey(share)}:${one.id}` : placeKey(share);
    const place = list?.work.places.get(share.id);
    const before = one.shown?.places.find((known) => known.id === id);
    const isShared = rows.some((other) => other.one !== one && other.one.places.some((known) => known.id === share.id));
    if (place) return [{ id, kind: place.kind, name: place.name, url: place.url, part: share.part, shared: isShared }];
    return before ? [{ ...before, shared: isShared }] : [];
  }).sort((a, b) => WORK_PLACE_KINDS.indexOf(a.kind) - WORK_PLACE_KINDS.indexOf(b.kind) || a.name.localeCompare(b.name));
}

/** How one was last seen of which a part cannot be looked at now, with the counts of that part alone. */
function lastSeen({ one: { shown }, unread }: Listed): FoundWorkstream | null {
  if (!unread || !shown) return null;
  const { threads, tasks, pullRequests } = shown.counts;
  return { ...shown, counts: { threads: unread.threads ? threads : 0, tasks: unread.tasks ? tasks : 0, pullRequests: unread.pulls ? pullRequests : 0 } };
}

/** Every news of a machine asks for the whole list, and a row only changes with a look, with its asks or with the hour. */
const known = new WeakMap<Listed, { at: string; shown: FoundWorkstream }>();

function showRow(row: Listed, list: FoundList | null, rows: readonly Listed[], asks: readonly OpenAsk[], now: Now): FoundWorkstream {
  const { one, share } = row;
  const at = JSON.stringify([now.today, Math.floor(now.now / HOUR), asks]);
  const before = known.get(row);
  if (before?.at === at) return before.shown;
  const shown: FoundWorkstream = {
    id: one.id, groupId: one.group, name: one.name, namedBy: one.namedBy, about: null, context: null, pinned: false, backSince: null,
    ...standingOf(share, asks, now, lastSeen(row)), places: placesOf(row, list, rows),
  };
  known.set(row, { at, shown });
  return shown;
}

/** All rows of the list, in the order to show them within their group. */
export const showRows = (rows: readonly Listed[], list: FoundList | null, asks: readonly OpenAsk[], now: Now): FoundWorkstream[] =>
  rows.map((row) => showRow(row, list, rows, asksOf(row, asks), now)).sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || WORKSTREAM_STANDINGS.indexOf(a.standing) - WORKSTREAM_STANDINGS.indexOf(b.standing)
    || (b.movedAt ?? '').slice(0, 10).localeCompare((a.movedAt ?? '').slice(0, 10)) || a.name.localeCompare(b.name));

const isOpen = ({ tasks, pulls }: Share): Share => ({ threads: [], tasks: tasks.filter(({ open }) => open), pulls });
/** What stands under a group and in none of its workstreams, as far as it is open. */
export const looseOf = (list: FoundList | null, group: string): Share => isOpen(list?.loose.get(group) ?? { threads: [], tasks: [], pulls: [] });

/** What is in one, the newest first. */
export function detailOf(share: Share, now: Now): Detail {
  const tasks = share.tasks.map(({ issue, mine }): FoundTask => ({ ...issue, mine })).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  return { waits: waitsIn(share, now), tasks, pullRequests: [...share.pulls].sort((a, b) => b.movedAt - a.movedAt).map(({ shown }) => shown) };
}
