import type { BrowserKind, DeviceKind } from '@dusk/shared';

/** The page's own words for the device it is open on. Dusk's server never sees the browser's text. */

function deviceOf(userAgent: string, touchPoints: number): DeviceKind {
  if (/iPhone|iPod/.test(userAgent)) return 'iphone';
  // An iPad says that it is a Mac. No Mac has a touch screen.
  if (/iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return 'ipad';
  if (/Android/.test(userAgent)) return 'android';
  if (/Macintosh/.test(userAgent)) return 'mac';
  if (/Windows/.test(userAgent)) return 'windows';
  return /Linux|CrOS/.test(userAgent) ? 'linux' : 'other';
}

/** Most browsers name others besides themselves, so the first one that fits counts. */
const BROWSERS: readonly [RegExp, BrowserKind][] = [
  [/SamsungBrowser/, 'samsung'],
  [/Edg(?:e|A|iOS)?\//, 'edge'],
  [/Firefox\/|FxiOS\//, 'firefox'],
  [/Chrome\/|Chromium\/|CriOS\//, 'chrome'],
  [/Safari\//, 'safari'],
];

/** Whether the page runs as an app of its own, as it does from the Home Screen. */
const onItsOwn = () =>
  window.matchMedia?.('(display-mode: standalone)').matches === true ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function thisDevice(): { device: DeviceKind; browser: BrowserKind } {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return { device: 'other', browser: 'other' };
  const { userAgent = '', maxTouchPoints = 0 } = navigator;
  return {
    device: deviceOf(userAgent, maxTouchPoints),
    browser: onItsOwn() ? 'home' : BROWSERS.find(([names]) => names.test(userAgent))?.[1] ?? 'other',
  };
}

const WORDS: Record<DeviceKind, string> = {
  iphone: 'iPhone', ipad: 'iPad', android: 'phone', mac: 'Mac', windows: 'computer', linux: 'computer', other: 'browser',
};

/** What a person calls it, after "this": `iPhone`, `phone`, `computer`. */
export const deviceWord = (device: DeviceKind): string => WORDS[device];
