/**
 * How a phone or another browser gets into this copy, and which ones are in.
 *
 * A page names its device and its browser with one of the words below, so the list in Settings never
 * holds a text that a browser sent.
 */

export const DEVICE_NAMES = {
  iphone: 'iPhone',
  ipad: 'iPad',
  android: 'Android',
  mac: 'Mac',
  windows: 'Windows',
  linux: 'Linux',
  other: '',
} as const;
export type DeviceKind = keyof typeof DEVICE_NAMES;

export const BROWSER_NAMES = {
  safari: 'Safari',
  chrome: 'Chrome',
  edge: 'Edge',
  firefox: 'Firefox',
  samsung: 'Samsung Internet',
  home: 'Home Screen',
  t3: "T3's window",
  other: '',
} as const;
export type BrowserKind = keyof typeof BROWSER_NAMES;

/** What a person calls it, such as "iPhone, Safari". */
export function signInName({ device, browser }: { device: DeviceKind; browser: BrowserKind }): string {
  return [DEVICE_NAMES[device], BROWSER_NAMES[browser]].filter(Boolean).join(', ') || 'A browser';
}

/** Whether the device is one a person carries, rather than a computer. */
export const isPhone = (device: DeviceKind): boolean => device === 'iphone' || device === 'ipad' || device === 'android';

/** `POST /api/auth/session`: the code of a scanned link, or what somebody typed. */
export interface SignInRequest {
  link?: string;
  /** The short code, or the access token. */
  typed?: string;
  /** A random name the page gives its own try. When the answer gets lost, it can ask again with it. */
  tryId?: string;
  device?: DeviceKind;
  browser?: BrowserKind;
}

/** A phone or another browser that is signed in. */
export interface SignIn {
  id: string;
  device: DeviceKind;
  browser: BrowserKind;
  signedInAt: string;
  usedAt: string;
  /** The one that asks for the list. */
  current: boolean;
}

/** `GET /api/access`. */
export interface AccessState {
  /** The one that asks comes first, then the one used last. */
  signIns: SignIn[];
  /** How many browsers that signed in before the update still get alerts. They are not in the list. */
  oldAlerts: number;
  /** Devices of the owner's Tailscale account get in without a code. They are not in the list. */
  tailscaleOpens: boolean;
}

export interface PhoneCode {
  id: string;
  /** Where the phone opens this copy. */
  address: string;
  /** To type where there is no camera, such as `ABCD-EFGH`. */
  typed: string;
  /** How long the code still works. */
  secondsLeft: number;
  /** The link as a QR code: one string per row, `1` for a dark square, without the white edge. */
  qr: string[];
}

/**
 * Why no phone can open this copy. `tailscale`: it is not on this computer. `connection`: it is
 * there, and stopped or signed out. `forward`: it does not lead to this copy yet. `private`: it does,
 * and opens it to the whole internet.
 */
export const PHONE_ADDRESS_PROBLEMS = ['tailscale', 'connection', 'forward', 'private'] as const;
export type PhoneAddressProblem = (typeof PHONE_ADDRESS_PROBLEMS)[number];

/**
 * `POST /api/access/code`: a code for a phone, or what is missing before one can work.
 * `POST /api/access/address` answers the same, after it had Tailscale lead an address to this copy.
 */
export interface PhoneCodeResponse {
  code: PhoneCode | null;
  missing: {
    problem: PhoneAddressProblem;
    /** What to type on the computer this copy runs on. */
    command: string | null;
    /** The page of Tailscale's where somebody has to allow https first. */
    allowAt?: string;
    /** Why Tailscale did not lead an address here at the last press, in its own words. Empty when it gave none. */
    refused?: string;
  } | null;
}

/** `GET /api/access/code/:id`: what became of a code, for the screen that shows it. */
export interface PhoneCodeFate {
  /** False once it was used, a newer one was made, it is too old or the server started again. */
  works: boolean;
  /** What signed in with it. */
  usedBy: Pick<SignIn, 'device' | 'browser'> | null;
}

/**
 * A header of a refusal that means this browser is not let in, or no more. The page then drops what
 * it holds. A refusal without it keeps typed text: the server may not know now whose device it is, or
 * something in front of the server refused.
 */
export const KEEP_NOTHING_HEADER = 'x-keep-nothing';
