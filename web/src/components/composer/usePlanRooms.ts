import { useEffect, useState } from 'react';
import type { TidyingPlans } from '@dusk/shared';
import { planRoom, roomAgain } from '@/components/tidying/plans';
import { formatLocalTime } from '@/lib/api';
import { pr11Api } from '@/lib/pr11-api';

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

/** The next time the clock says so, such as "03:18", or the day when that is more than a day away. */
function whenAgain(iso: string): string {
  const [day, time] = formatLocalTime(iso).split(', ');
  return Date.parse(iso) - Date.now() < 86_400_000 ? time : day;
}

/** The words of the tidying cards, for each plan. One whose room nobody knows has none. */
export function planRooms({ candidates }: Pick<TidyingPlans, 'candidates'>): PlanRooms {
  return Object.fromEntries(candidates.flatMap((plan) => {
    const { text, tone } = planRoom(plan);
    if (tone === 'unknown') return [];
    // A plan that is signed out does not run again when its room is back.
    const again = plan.quota.note ? null : roomAgain(plan);
    return [[plan.providerInstanceId, {
      text,
      tone,
      line: again ? `Room again ${whenAgain(plan.quota.resetsAt!)}` : text,
      full: again ? `${text}. ${again}` : text,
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
    void pr11Api.getTidyingPlans().then(planRooms).catch(() => NOTHING_KNOWN).then((read) => {
      if (here) setRooms(read);
    });
    return () => {
      here = false;
      setRooms(NOTHING_KNOWN);
    };
  }, [open]);
  return rooms;
}
