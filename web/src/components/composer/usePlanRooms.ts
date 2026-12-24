import { useEffect, useState } from 'react';
import { planRoom, roomAgain } from '@/components/tidying/plans';
import { pr11Api, type PlanQuota } from '@/lib/pr11-api';

/** What the list of plans says of one: how much is left, or why it cannot run now. */
export interface PlanRoomWords {
  text: string;
  tone: 'ok' | 'low' | 'none';
  /** The one line under its name. For a full plan it says when there is room again, as far as somebody said. */
  line: string;
  /** All of it, with the day and the time. */
  full: string;
}

/** The words by the ID of the plan. */
export type PlanRooms = Readonly<Record<string, PlanRoomWords>>;

const NOTHING_KNOWN: PlanRooms = {};

/** Words of the tidying cards that are too long for one line here. The title has them in full. */
const SHORTER: Readonly<Record<string, string>> = { 'T3 cannot find its program': 'Program not found' };

/** The time on the clock, such as "03:18", or the day when that is more than a day away. */
function whenAgain(iso: string): string {
  const withinADay = Date.parse(iso) - Date.now() < 86_400_000;
  return new Intl.DateTimeFormat('en-GB', withinADay ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: 'short' }).format(new Date(iso));
}

/** The words of the tidying cards, for each plan. One whose room T3 does not know has none. */
export function planRooms(quotas: Readonly<Record<string, PlanQuota>>): PlanRooms {
  return Object.fromEntries(Object.entries(quotas).flatMap(([id, quota]) => {
    const { text: full, tone } = planRoom({ quota });
    if (tone === 'unknown') return [];
    const text = SHORTER[full] ?? full;
    // A plan that is signed out does not run again when its room is back.
    const again = quota.note ? null : roomAgain({ quota });
    return [[id, {
      text,
      tone,
      line: again ? `Room again ${whenAgain(quota.resetsAt!)}` : text,
      full: again ? `${full}. ${again}` : full,
    }]];
  }));
}

/**
 * The room left in the plans of this computer. It is read each time the list opens, because agents use
 * it up as they work. Until the answer is here, and when it cannot be read, the plans stand without
 * these words, not with old ones.
 */
export function usePlanRooms(open: boolean): PlanRooms {
  const [rooms, setRooms] = useState(NOTHING_KNOWN);
  useEffect(() => {
    if (!open) return;
    let here = true;
    void pr11Api.getPlanRooms().then(planRooms).catch(() => NOTHING_KNOWN).then((read) => {
      if (here) setRooms(read);
    });
    return () => {
      here = false;
      setRooms(NOTHING_KNOWN);
    };
  }, [open]);
  return rooms;
}
