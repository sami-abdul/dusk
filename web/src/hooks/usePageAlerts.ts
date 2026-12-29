import { useEffect, useRef } from 'react';
import type { PageSound } from '@dusk/shared';
import { chosenAlerts, useAlertChoice } from '@/lib/alert-choice';
import { allowSoundWithAPress, playSound, soundReady } from '@/lib/alert-sound';
import { systemRings } from '@/lib/alert-words';
import { alertsApi } from '@/lib/alerts-api';
import { thisBrowser } from '@/lib/browser-push';
import { isInsideT3, t3Draws } from '@/lib/inside-t3';
import { subscribePageAlerts } from '@/lib/live-events';

export interface PageInView {
  /** Whether the card on the screen has what this one asks, or what it asks for the day that has come. */
  shows: (cardId: string, day?: string) => boolean;
  /** Something that fills the window hides the page, such as setup. */
  covered: boolean;
}

type Tell = (cardIds: string[], days: Record<string, string>) => void;

/**
 * Answers the server when cards newly need the person. It asks every open page at once and then decides: where the
 * person works in Dusk the page tells them and the system says nothing, and one page of each browser rings.
 * `show` gets the cards that this page tells of, with the day for those that are not new but whose day has come.
 * `tellInT3` gets them when this page stands in T3's window, is out of view there, and nothing else on the computer tells of them.
 * `couldNotRing` hears of a sound that nothing in this browser played.
 */
export function usePageAlerts(page: PageInView, show: Tell, tellInT3: Tell, couldNotRing: () => void): void {
  const now = useRef({ page, show, tellInT3, couldNotRing });
  now.current = { page, show, tellInT3, couldNotRing };
  const withSound = useAlertChoice() === 'sound';
  useEffect(() => (withSound ? allowSoundWithAPress() : undefined), [withSound]);

  useEffect(() => subscribePageAlerts(({ id, cardIds, days = {} }) => {
    const { shows, covered } = now.current.page;
    const choice = chosenAlerts() ?? 'off';
    const inT3 = isInsideT3();
    const inView = choice !== 'off' && !document.hidden && !covered;
    const inUse = inView && document.hasFocus();
    const readsIt = inUse && cardIds.every((id) => shows(id, days[id]));
    const sound = async (): Promise<PageSound> => (choice !== 'sound' || readsIt ? 'off' : (await soundReady()) ? 'ready' : 'blocked');
    void (async () => {
      const [browser, canRing] = await Promise.all([thisBrowser(), sound()]);
      const verdict = await alertsApi.answer({ id, browser, inUse, sound: canRing, ...(inT3 && { inT3 }) });
      if (verdict.sound === 'play') void playSound().then((rang) => { if (!rang) now.current.couldNotRing(); });
      // In T3's window a browser on the same computer can have told of them, and once is enough.
      if (inT3 && verdict.notified && !inUse) return;
      // The answer takes up to two seconds, and T3 can show another page by then.
      if (inT3 && document.hidden && choice !== 'off' && t3Draws('notices')) now.current.tellInT3(verdict.due, days);
      // Out of view the system tells of them. Where it does not, the notice waits for the next look at the page.
      else if (inView || (choice !== 'off' && !covered && !verdict.notified)) now.current.show(verdict.due, days);
      const systemRang = verdict.notified && !inUse && systemRings() !== 'no';
      if (verdict.sound === 'missed' && !systemRang) now.current.couldNotRing();
      // Without an answer the server takes this page for closed, and the card stands in the list either way.
    })().catch(() => undefined);
  }), []);
}
