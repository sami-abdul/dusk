/** The part "in T3" of Settings: this app in the window of T3's desktop app. */

/** `GET /api/inside-t3` from a computer that this app does not run on. Everything happens there, so there is no button. */
export interface InsideT3Elsewhere {
  here: false;
  /** The address of the listing, for the command of the public directory. */
  listing: string;
}

/** The same from the computer it runs on, and the answer to each press. */
export interface InsideT3Here {
  here: true;
  listing: string;
  /** Whether T3's desktop app is on this computer. */
  app: boolean;
  /**
   * `none`: nothing is set up. `getting`: the first build is on its way. `waiting`: there is none for this version of T3
   * yet, and it comes by itself. `ready`: the person has to choose it in T3. `used`: T3 shows it. `leaving`: the person
   * wants it gone, and T3 still uses it.
   */
  phase: 'none' | 'getting' | 'waiting' | 'ready' | 'used' | 'leaving';
  /** The folder to paste into T3, once there is a build in it. */
  path: string | null;
  /** The version of T3 that the build in place is for. */
  version: string | null;
  /** The version of T3 that runs here, as far as anyone said. */
  t3: string | null;
  /** How far a download is, in bytes. */
  getting: { version: string; done: number; of: number } | null;
  /** A better build than the one in place: it is here and goes in when T3 opens again, or there is none yet, or it does not fit. */
  better: { version: string; is: 'here' | 'coming' | 'unfit'; why: string | null } | null;
  /** A press is still at work. */
  busy: boolean;
  /** Why the last try did not work, in words for the person. */
  problem: string | null;
  /** Whether T3 says which interface it uses. Without that only the person can say that it no longer uses this one. */
  tells: boolean;
  /** T3 shows its menu only after a tap on Alt. */
  menuHides: boolean;
}

export type InsideT3State = InsideT3Elsewhere | InsideT3Here;

/** `POST /api/inside-t3/window`: what T3's window said of itself, sent on by the page in it. */
export interface InsideT3Window {
  /** The version of T3's app that runs. */
  app: string | null;
  /** The version that it has downloaded and will become. */
  next: string | null;
  /** The version that its interface was built for. */
  interface: string | null;
  /** The word in the folder that the interface came from. */
  key: string;
  /** How many milliseconds ago the window opened, or null when it does not say. */
  opened: number | null;
}
