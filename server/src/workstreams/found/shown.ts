import { WORK_PLACE_KINDS, WORKSTREAM_STANDINGS } from '@dusk/shared/types';
import type { FoundTask, FoundWorkstream, FoundWorkstreamDetail, WorkPlace } from '../../types.js';
import type { Share } from './shares.js';
import type { FoundList, Listed } from './look.js';
import { placeKey } from './kept.js';
import { standingBefore, standingOf, waitsIn, type Now, type OpenAsk } from './standing.js';

/** What the page shows of the list. All of it can change with the hour and with every ask, so it is put together for each answer. */

type Detail = Pick<FoundWorkstreamDetail, 'waits' | 'tasks' | 'pullRequests'>;

/** The asks of a workstream's threads, the most urgent first. */
function asksOf({ one, share }: Listed, asks: readonly OpenAsk[]): OpenAsk[] {
  if (!asks.length) return [];
  const refs = new Set([...one.threads, ...share?.threads.map(({ ref }) => ref) ?? []]);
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

/** All rows of the list, in the order to show them within their group. */
export function showRows(rows: readonly Listed[], list: FoundList | null, asks: readonly OpenAsk[], now: Now): FoundWorkstream[] {
  return rows.flatMap((row): FoundWorkstream[] => {
    const { one, share, isPartly } = row;
    if (!share && !one.shown) return [];
    const here = asksOf(row, asks);
    const standing = share ? standingOf(share, here, now, isPartly ? one.shown : null) : standingBefore(one.shown!, here, now);
    return [{
      id: one.id, groupId: one.group, name: one.name, namedBy: one.namedBy, about: null, context: null, pinned: false, backSince: null, ...standing, places: placesOf(row, list, rows),
    }];
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || WORKSTREAM_STANDINGS.indexOf(a.standing) - WORKSTREAM_STANDINGS.indexOf(b.standing)
    || (b.movedAt ?? '').slice(0, 10).localeCompare((a.movedAt ?? '').slice(0, 10)) || a.name.localeCompare(b.name));
}

const isOpen = ({ tasks, pulls }: Share): Share => ({ threads: [], tasks: tasks.filter(({ open }) => open), pulls });
/** What stands under a group and in none of its workstreams, as far as it is open. */
export const looseOf = (list: FoundList | null, group: string): Share => isOpen(list?.loose.get(group) ?? { threads: [], tasks: [], pulls: [] });

/** What is in one, the newest first. */
export function detailOf(share: Share | null, now: Now): Detail {
  if (!share) return { waits: [], tasks: [], pullRequests: [] };
  const tasks = share.tasks.map(({ issue, mine }): FoundTask => ({ ...issue, mine })).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  return { waits: waitsIn(share, now), tasks, pullRequests: [...share.pulls].sort((a, b) => b.movedAt - a.movedAt).map(({ shown }) => shown) };
}
