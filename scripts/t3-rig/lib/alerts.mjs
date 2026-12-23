// The alerts Dusk sends, as a browser gets them. Dusk hands them to the push service of the browser's
// maker, encrypted for that browser alone. In a rig the service's name leads to the rig's own machine,
// which keeps them in files, and the rig is the browser that asked for them.
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';

/** One of the services Dusk sends to. */
export const PUSH_HOST = 'updates.push.services.mozilla.com';

/** What a browser makes when a person turns alerts on: `body` goes to Dusk, and `secret` stays here. */
export function subscription() {
  const pair = createECDH('prime256v1');
  const keys = { p256dh: pair.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
  return { body: { endpoint: `https://${PUSH_HOST}/wpush/v2/rig`, keys }, secret: pair.getPrivateKey('base64url') };
}

/** Opens one alert, as RFC 8291 says. */
export function openAlert(sealed, { body: { keys }, secret }) {
  const salt = sealed.subarray(0, 16);
  const sender = sealed.subarray(21, 21 + sealed[20]);
  const text = sealed.subarray(21 + sealed[20]);
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(secret, 'base64url');
  const about = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(keys.p256dh, 'base64url'), sender]);
  const shared = hkdfSync('sha256', pair.computeSecret(sender), Buffer.from(keys.auth, 'base64url'), about, 32);
  const part = (name, length) => Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from(`Content-Encoding: ${name}\0`), length));
  const open = createDecipheriv('aes-128-gcm', part('aes128gcm', 16), part('nonce', 12));
  open.setAuthTag(text.subarray(-16));
  const padded = Buffer.concat([open.update(text.subarray(0, -16)), open.final()]);
  // The text ends with a 2, and what follows only hides its length.
  return JSON.parse(padded.subarray(0, padded.lastIndexOf(2)).toString('utf8'));
}
