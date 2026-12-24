import { BRAND, isPhone, type AlertRefusal, type DeviceKind } from '@dusk/shared';
import { ApiError, failureText } from './api';
import { refusesWorker } from './browser-push';
import { deviceWord, thisDevice } from './this-device';

/** What a person reads about alerts in this browser. Setup, Settings and a phone all have it from here. */

/** Whether this browser gets alerts, or why it cannot. */
export type BrowserAlertState =
  | 'checking'
  | 'on'
  | 'off'
  /** The browser refuses notifications from this address, by the person's choice or its own. */
  | 'blocked'
  /** Browsers allow alerts on an https address and on the computer itself, nowhere else. */
  | 'insecure'
  /** Safari on an iPhone or iPad allows them only for an app opened from the Home Screen. */
  | 'home-screen'
  | 'unsupported'
  /** The server did not say. */
  | 'unknown';

export type AlertMessage = { tone: 'ok' | 'high'; text: string };
const ok = (text: string): AlertMessage => ({ tone: 'ok', text });
const high = (text: string): AlertMessage => ({ tone: 'high', text });

/** What gets alerts on each device. Edge does not on Android: it has no service that brings them. */
const ABLE: Partial<Record<DeviceKind, string>> = {
  mac: 'Safari, Chrome, Edge or Firefox',
  windows: 'Chrome, Edge or Firefox',
  linux: 'Chrome, Chromium, Edge or Firefox',
  android: 'Chrome, Firefox or Samsung Internet',
};
const useAnother = () => `Use ${ABLE[thisDevice().device] ?? 'Chrome, Edge, Firefox or Safari'} for them.`;

/**
 * macOS knows the pages in Safari by their name alone, without the port. So when another page of this
 * computer has alerts, such as one at http://127.0.0.1:3000, Safari blocks this one also after "Allow".
 */
function nameTaken(): string {
  const { hostname, port } = window.location;
  const other = hostname === '127.0.0.1' ? 'localhost' : hostname === 'localhost' ? '127.0.0.1' : null;
  return other ? ` If you chose Allow, another page at “${hostname}” has alerts already. Open ${BRAND.name} at http://${other}:${port} then.` : '';
}

/** Where the person takes a "no" back that they, or the browser, once gave. */
function blockedText(): string {
  const { device, browser } = thisDevice();
  if (browser === 'home') {
    // On Windows and Linux the browser that installed this app decides, elsewhere the device.
    return device === 'windows' || device === 'linux'
      ? `Your browser blocks notifications from ${BRAND.name}. Press the dots in the title bar, then “${/Edg\//.test(navigator.userAgent) ? 'App settings' : 'App info'}”, allow them there and come back here.`
      : `This ${deviceWord(device)} blocks notifications from ${BRAND.name}. Allow them in its settings, under Notifications, then come back here.`;
  }
  const allow = browser === 'safari'
    ? "Allow them in Safari's settings, under Websites, then come back here."
    : 'Press the icon left of the address, allow them there and come back here.';
  return `Your browser blocks notifications from ${BRAND.name}. ${allow} A private window may never allow them, so use a normal one.${browser === 'safari' ? nameTaken() : ''}`;
}

export function alertStateText(state: BrowserAlertState): string {
  const { device, browser } = thisDevice();
  switch (state) {
    case 'checking':
      return 'Checking this browser…';
    case 'on':
      return 'On. An alert appears when a card needs you, also when this page is closed.';
    case 'off':
      return 'Off. Nothing appears in this browser.';
    case 'blocked':
      return blockedText();
    case 'insecure':
      return `Browsers allow alerts on a secure address only. Open ${BRAND.name} on the computer it runs on, or at an address that starts with https.`;
    case 'home-screen':
      return `On an ${deviceWord(device)}, add ${BRAND.name} to the Home Screen first and open it from there. Then turn on alerts there, in Settings.`;
    case 'unsupported':
      return browser === 'home' && isPhone(device) && device !== 'android'
        ? `This ${deviceWord(device)} is too old to show alerts. It needs version 16.4 or newer of its system.`
        : `This browser cannot show alerts. ${useAnother()}`;
    case 'unknown':
      return 'Could not check whether alerts are on in this browser.';
  }
}

/** Alerts are off although this browser had them. */
export const ALERTS_STOPPED = 'Alerts stopped coming to this browser. Turn them on again.';

/**
 * What stands beside the address when no question does. Edge asks with it alone for many a page, and takes
 * it away after a while. Chrome does so for a person who often says no, and Firefox puts a question there
 * that was clicked away.
 */
function signOfTheQuestion(): string | null {
  const { device, browser } = thisDevice();
  if (isPhone(device)) return null;
  return browser === 'edge' || browser === 'chrome' ? 'crossed-out bell' : browser === 'firefox' ? 'speech bubble' : null;
}

/** macOS asks for itself about a program that shows alerts. Its card has no button until the pointer is on it. */
const MAC_CARD = 'on a card in the top right corner of the screen. Point at it, press Options and choose Allow. You also find this in System Settings, under Notifications';

export function asks(): AlertMessage {
  const { device, browser } = thisDevice();
  // About an app of its own, as Chrome installs one or Safari adds it to the Dock, nobody else asks.
  if (device === 'mac' && browser === 'home') return ok(`Your Mac asks you now ${MAC_CARD}.`);
  const sign = signOfTheQuestion();
  return ok(`Your browser asks you now. Choose Allow.${sign ? ` If you see no question, press the ${sign} beside the address.` : ''}`);
}

export function noAnswer(): AlertMessage {
  const sign = signOfTheQuestion();
  return high(`Your browser asked and got no answer. ${sign ? `If you see a ${sign} beside the address, press it and allow notifications there. If not, turn` : 'Turn'} alerts on again and choose Allow.`);
}

export const SIGNS_UP = ok('Your browser signs up for alerts. The first time can take half a minute.');

/** A refusal in words, such as "Apple did not take it: 403 BadJwtToken." */
function refusalText({ service, answer }: AlertRefusal): string {
  return answer === null
    ? `The computer ${BRAND.name} runs on could not reach ${service}, which delivers alerts to this browser. Check its internet connection.`
    : `${service}, which delivers alerts to this browser, did not take it: ${answer}.`;
}

export const lastRefused = (refusal: AlertRefusal): AlertMessage => high(`The last alert did not get through. ${refusalText(refusal)}`);

/** Why alerts are still off. A browser's own words for it, such as "Registration failed - push service error", help nobody. */
export function notTurnedOn(err: unknown): AlertMessage {
  const why = () => {
    // The server takes every sign-up but one whose push service is not on its list.
    if (err instanceof ApiError && err.status === 400 && err.isServerJsonError) return `${err.message} ${useAnother()}`;
    if (!(err instanceof DOMException)) return failureText(err);
    // No push service was asked then.
    if (refusesWorker(err)) {
      return `Your browser does not let ${BRAND.name} work in the background, which alerts need. If it warned you about this address, open ${BRAND.name} at one with a certificate that it trusts. If not, let this address keep data, in the browser's settings.`;
    }
    // With its service on, Brave fails like any other browser: too late, or without a connection.
    if ('brave' in navigator && err.name !== 'TimeoutError' && !/could not connect/.test(err.message)) {
      return 'Brave comes with its service for alerts switched off. Open brave://settings/privacy, switch on “Use Google services for push messaging”, start Brave again and turn on alerts.';
    }
    if (/not available/.test(err.message)) return `This browser has no service that brings alerts. ${useAnother()}`;
    return 'Your browser could not reach the service that brings its alerts. Check your internet connection, or a firewall that keeps it away, and try again.';
  };
  return high(`Could not turn alerts on. ${why()}`);
}

export const notTurnedOff = (err: unknown): AlertMessage => high(`Could not turn alerts off. ${failureText(err)}`);
export const noTest = (err: unknown): AlertMessage => high(`Could not send a test. ${failureText(err)}`);

export const TEST_SENT = ok('A test alert is on its way. The first one can take ten seconds.');

export function testRefused(refusal: AlertRefusal | null): AlertMessage {
  return high(refusal ? `The test did not get through. ${refusalText(refusal)}` : 'The test did not reach this browser. Turn alerts on again.');
}

/** The browser showed the test. Whether the person saw it is up to the device, which tells the browser nothing. */
export function testCame(): AlertMessage {
  const { device, browser } = thisDevice();
  const from = browser === 'home' ? BRAND.name : 'this browser';
  const quiet = ['mac', 'iphone', 'ipad'].includes(device) ? 'A Focus' : '“Do not disturb”';
  let where = `allow notifications from ${from} in the settings of this ${deviceWord(device)}`;
  if (device === 'mac') {
    where = browser === 'safari'
      // macOS lists the page itself, by the name that Safari's question has.
      ? `allow notifications from “${window.location.hostname}” in System Settings, under Notifications`
      : `your Mac may ask about ${from} ${MAC_CARD}`;
  }
  return ok(`The test alert reached this browser. If you did not see it, ${where}. ${quiet} hides alerts too.`);
}

export function testLate(): AlertMessage {
  return high(`No sign of the test alert yet. If you saw none, check the internet connection of this ${deviceWord(thisDevice().device)} and send another test.`);
}
