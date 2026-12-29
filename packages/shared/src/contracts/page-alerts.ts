/**
 * What the open pages hear of cards that newly need the person, before the system's notification goes out.
 * A page answers each one, so the server knows in which browser the person has the app in front of them.
 */

/** One alert, for one card or for several that came at once. The next one comes only when this one is over. */
export interface PageAlert {
  /** Names it in the answer. */
  id: string;
  cardIds: string[];
  /** Which of them are not new, but their day has come: that day, or the moment from which on the person is needed, by card. */
  days?: Record<string, string>;
}

/**
 * Whether a page can play the sound now. `blocked`: the person wants it, and the browser allows none before the
 * first press in the page. `off`: they do not want it, or they have the card before their eyes.
 */
export const PAGE_SOUNDS = ['ready', 'blocked', 'off'] as const;
export type PageSound = (typeof PAGE_SOUNDS)[number];

/** `POST /api/alerts/page`. */
export interface PageAlertAnswer {
  id: string;
  /** The browser the page is open in: the address its alerts go to, or a name it gave itself where it has none. */
  browser: string;
  /** The person works in this page now and it shows the card itself, so the system says nothing in this browser. */
  inUse: boolean;
  sound: PageSound;
  /** The page stands in the window of T3's desktop app. A computer is told once, so what a browser on it gets counts there too. */
  inT3?: boolean;
}

/** What a page does, once all of them answered. */
export interface PageAlertVerdict {
  /** The cards that still wait. */
  due: string[];
  /** `play`: this page rings. `missed`: a sound was due, and no page of this browser could play it. */
  sound: 'play' | 'missed' | null;
  /**
   * A notification of each of them goes to this browser, unless the person works in a page of it. For a page in T3's
   * window: something else on the same computer tells the person.
   */
  notified: boolean;
  /**
   * For a page in T3's window: only a browser's notification tells the person, and that browser can be closed. So the page asks
   * with `POST /api/alerts/page/unshown` what none of them showed.
   */
  unsure?: boolean;
}

/** `POST /api/alerts/page/unshown`: the alert and the browser of the page's answer to it. The answer comes after a few seconds at most. */
export type UnshownRequest = Pick<PageAlertAnswer, 'id' | 'browser'>;
/** The cards that no notification on that computer was shown for. */
export interface Unshown {
  due: string[];
}
