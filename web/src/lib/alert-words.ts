import { BRAND, isPhone, type AlertRefusal, type DeviceKind } from '@dusk/shared';
import type { AlertChoice } from './alert-choice';
import { ApiError, failureText } from './api';
import { refusesWorker } from './browser-push';
import { isInsideT3 } from './inside-t3';
import { deviceWord, thisDevice } from './this-device';

/** What a person reads about alerts in this browser. Setup, Settings and a phone all have it from here. */

/** Whether this browser gets alerts, or why it cannot. */
export type BrowserAlertState =
  | 'checking'
  | 'on'
  | 'off'
  /** T3's window shows them for the page in it, and no browser signs up. */
  | 't3'
  /** The browser refuses notifications from this address, by the person's choice or its own. */
  | 'blocked'
  /** Browsers allow alerts on an https address and on the computer itself, nowhere else. */
  | 'insecure'
  /** Safari on an iPhone or iPad allows them only for an app opened from the Home Screen. */
  | 'home-screen'
  | 'unsupported'
  /** The server did not say. */
  | 'unknown';

/** Where the choice counts. */
export const alertPlace = () => (isInsideT3() ? "T3's window" : 'this browser');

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

/** Whether the system shows alerts of this browser with a sound, once the page is closed. */
export function systemRings(): 'yes' | 'no' | 'unknown' {
  const { device } = thisDevice();
  // Chrome, and every browser made from it, hands macOS its notifications without a sound, whatever a page asks for:
  // chrome/services/mac_notifications/mac_notification_service_un.mm in Chromium.
  if (device === 'mac' && /Chrome\//.test(navigator.userAgent)) return 'no';
  return device === 'linux' ? 'unknown' : 'yes';
}

/** What the choice leads to in T3's window. One built before it could show notices tells only of what is in view. */
export function alertsInT3Text(choice: AlertChoice, showsNotices: boolean): string {
  if (choice === 'off') return "Off. Nothing appears in T3's window.";
  return showsNotices
    ? `On. A card that needs you shows here, and as a notice from T3 while ${BRAND.name} is out of view. A browser on this computer that gets notifications tells you instead, if ${BRAND.name} can see that it is the same computer.`
    : `On while ${BRAND.name} is in view.`;
}

/** What the choice leads to in this browser. */
export function alertStateText(choice: AlertChoice | null, state: BrowserAlertState): string {
  if (choice !== 'off') {
    if (state === 'checking') return 'Checking this browser…';
    if (state === 'unknown') return 'Could not check whether notifications reach this browser.';
    if (state === 'on') return `On. A card that needs you shows here, and as a notification while ${BRAND.name} is closed or out of view.`;
    if (choice) return `On while ${BRAND.name} is open.`;
  }
  return 'Off. Nothing appears in this browser.';
}

/** What this browser does not do with the choices, and how to change that. Null where it does all of it. */
export function alertLimitText(choice: AlertChoice | null, state: BrowserAlertState, stopped: boolean): string | null {
  const { device, browser } = thisDevice();
  const only = `Only while ${BRAND.name} is open.`;
  switch (state) {
    case 'blocked':
      return `${only} ${blockedText()}`;
    case 'insecure':
      return `${only} Browsers allow notifications on a secure address only. Open ${BRAND.name} on the computer it runs on, or at an address that starts with https.`;
    case 'home-screen':
      return `${only} On an ${deviceWord(device)}, add ${BRAND.name} to the Home Screen and open it from there. Then choose notifications there, in Settings.`;
    case 'unsupported':
      return browser === 'home' && isPhone(device) && device !== 'android'
        ? `${only} This ${deviceWord(device)} is too old to show notifications. It needs version 16.4 or newer of its system.`
        : `${only} This browser cannot show notifications. ${useAnother()}`;
    case 'off':
      if (!choice || choice === 'off') break;
      if (stopped) return `Notifications stopped coming to this browser while ${BRAND.name} is closed.`;
      return Notification.permission === 'default'
        ? `Your browser has not allowed notifications yet, so nothing comes while ${BRAND.name} is closed.`
        : `Nothing comes to this browser while ${BRAND.name} is closed.`;
  }
  const rings = systemRings();
  return rings === 'yes' ? null : `With sound, ${BRAND.name} rings while it is open${browser === 'home' ? '' : ' in a tab'}. When it is closed, ${
    rings === 'no' ? 'the notification comes without a sound' : 'your desktop decides whether the notification has a sound'}.`;
}

/** What the button beside that line does about it, or null where only the person can. */
export function alertLimitAction(choice: AlertChoice | null, state: BrowserAlertState): string | null {
  if (!choice || choice === 'off' || state !== 'off') return null;
  return Notification.permission === 'default' ? 'Ask again' : 'Turn on again';
}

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
  return high(`Your browser asked and got no answer. ${sign ? `If you see a ${sign} beside the address, press it and allow notifications there. If not, press` : 'Press'} “Ask again” and choose Allow.`);
}

export const SIGNS_UP = ok('Your browser signs up for notifications. The first time can take half a minute.');

/** A refusal in words, such as "Apple did not take it: 403 BadJwtToken." */
function refusalText({ service, answer }: AlertRefusal): string {
  return answer === null
    ? `The computer ${BRAND.name} runs on could not reach ${service}, which delivers alerts to this browser. Check its internet connection.`
    : `${service}, which delivers alerts to this browser, did not take it: ${answer}.`;
}

export const lastRefused = (refusal: AlertRefusal): AlertMessage => high(`The last alert did not get through. ${refusalText(refusal)}`);

/** Why nothing comes while the page is closed. A browser's own words, such as "Registration failed - push service error", help nobody. */
export function notTurnedOn(err: unknown): AlertMessage {
  const why = () => {
    // The server takes every sign-up but one whose push service is not on its list.
    if (err instanceof ApiError && err.status === 400 && err.isServerJsonError) return `${err.message} ${useAnother()}`;
    if (!(err instanceof DOMException)) return failureText(err);
    // No push service was asked then.
    if (refusesWorker(err)) {
      return `Your browser does not let ${BRAND.name} work in the background, which notifications need. If it warned you about this address, open ${BRAND.name} at one with a certificate that it trusts. If not, let this address keep data, in the browser's settings.`;
    }
    // With its service on, Brave fails like any other browser: too late, or without a connection.
    if ('brave' in navigator && err.name !== 'TimeoutError' && !/could not connect/.test(err.message)) {
      return 'Brave comes with its service for notifications switched off. Open brave://settings/privacy, switch on “Use Google services for push messaging”, start Brave again and press “Turn on again” here.';
    }
    if (/not available/.test(err.message)) return `This browser has no service that brings notifications. ${useAnother()}`;
    return 'Your browser could not reach the service that brings its notifications. Check your internet connection, or a firewall that keeps it away, and try again.';
  };
  return high(`That did not work. ${why()}`);
}

export const notTurnedOff = (err: unknown): AlertMessage => high(`Could not turn notifications off. ${failureText(err)}`);
export const notChanged = (err: unknown): AlertMessage => high(`Could not change it. ${failureText(err)}`);
export const noSound = (): AlertMessage => high(`This browser played no sound. Let this address play sounds, in the browser's settings.`);
export const noTest = (err: unknown): AlertMessage => high(`Could not send a test. ${failureText(err)}`);

export const TEST_SENT = ok('A test alert is on its way. The first one can take ten seconds.');

export function testRefused(refusal: AlertRefusal | null): AlertMessage {
  return high(refusal ? `The test did not get through. ${refusalText(refusal)}` : 'The test did not reach this browser. Press “Turn on again”.');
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
