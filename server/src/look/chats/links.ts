const LINK = /\bhttps?:\/\/[^\s<>"'`\])]+/gi;
const SIGNS_IN = /^(?:magic|one[-_]?time|reset|recover|verif|confirm|activat|invit|join|log[-_]?in|sign[-_]?(?:in|up)|auth|oauth|sso|session|passwordless|password|otp|token|pair)/i;
const GIVES_A_KEY = /token|otp|oob|secret|passw|ticket|signature|magic|jwt|nonce|^(?:code|pin)$|(?:_|-)code$/i;
/** These can also be a time in a video or a part of a page, so what they hold has to look like a key. */
const CAN_BE_A_KEY = /^(?:key|sig|auth|hash|session|t|k|c)$|(?:_|-)(?:key|hash)$/i;
const UUID = /(?<![\da-f])[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?![\da-f])/i;
/** Long, or with letters and digits mixed: nobody chose such a word for a page. */
const isKey = (word: string): boolean => /^[\w.~=-]{8,}$/.test(word) && ((/\d/.test(word) && /[a-z]/i.test(word)) || word.length > 24 || /^\d+$/.test(word));

/** Whether whoever opens this address is signed in by it, or can set a password with it. A shared document is no such address. */
export function signsIn(link: string): boolean {
  if (!URL.canParse(link)) return false;
  const { origin, pathname, searchParams, hash, username, password } = new URL(link);
  if (username || password) return true;
  const parts = pathname.split('/').filter(Boolean);
  const names = parts.some((part) => SIGNS_IN.test(part));
  const given = [...searchParams, ...new URLSearchParams(hash.replace(/^#[!/]*/, ''))];
  if (given.some(([name, value]) => value.length > 3 && (GIVES_A_KEY.test(name) || ((names || CAN_BE_A_KEY.test(name)) && isKey(value)))) || (names && parts.some((part) => !SIGNS_IN.test(part) && isKey(part)))) return true;
  // Many apps keep their pages behind the "#", and some only the key. The name of a heading there has a "-".
  const behind = hash.replace(/^#!?\/*/, '');
  return Boolean(behind) && (signsIn(`${origin}/${behind.replaceAll('#', '%23')}`) || (names && (UUID.test(behind) || (!behind.includes('-') && isKey(behind)))));
}

/** Without the addresses that sign somebody in. Any other link stays, since it can be the one that is looked for. */
export const withoutSignInLinks = (text: string): string => text.replace(LINK, (link) => (signsIn(link.replace(/[.,;:!?]+$/, '')) ? '[redacted]' : link));
