import type { InboxCard } from '@dusk/shared';
import { isFlowCard, LEGEND_WORDS, numberOf, placeOf, pointSearch, type PlacedList, type Point } from '@dusk/shared/flow';
import { readFlowList } from './useFlowList';

const searches = new WeakMap<PlacedList, ReturnType<typeof pointSearch>>();

/** Only loaded when the palette opens on a computer with a list. */
export async function pointsFor(rev: string) {
  const { list } = await readFlowList(rev);
  const find = searches.get(list) ?? pointSearch(list);
  searches.set(list, find);
  return {
    rev,
    matches(query: string, open: InboxCard[]) {
      // An ID or number can find a point without finding its card.
      return find(query, new Set(open.flatMap((card) => isFlowCard(card) ? [card.metadata.flowAsk] : [])));
    },
    rows(matches: Point[], query: string, room: number, marked: string | null) {
      const first = matches[0];
      const exact = first.id.toLowerCase() === query || first.number?.toLowerCase() === query;
      const rows = matches.slice(0, Math.max(room, exact ? 1 : 0));
      // A newer list can move the selected point beyond the visible rows.
      if (marked && !rows.some((point) => point.id === marked)) {
        const point = matches.find((point) => point.id === marked);
        if (point) rows[Math.max(exact ? 1 : 0, rows.length - 1)] = point;
      }
      return rows;
    },
    words(point: Point) {
      return {
        label: Array.from(point.title.slice(0, 320)).slice(0, 160).join(''),
        sublabel: [numberOf(point), placeOf(point, list), LEGEND_WORDS[point.state]].filter(Boolean).join(' · '),
      };
    },
  };
}
