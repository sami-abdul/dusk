const LINK = /\bhttps?:\/\/[^\s<>"'`\])]+/gi;
const SIGNS_IN = /^(?:magic|one[-_]?time|reset|recover|verif|confirm|activat|invit|join|log[-_]?in|sign[-_]?(?:in|up)|auth|oauth|sso|session|passwordless|password|otp|token|pair)/i;
const GIVES_A_KEY = /token|otp|oob|secret|passw|ticket|signature|magic|jwt|nonce|^(?:code|key|sig|auth|hash|pin|session|t|k|c)$|(?:_|-)(?:code|key|hash)$/i;
/** Long, or with letters and digits mixed: nobody chose such a word for a page. */
const isKey = (word: string): boolean => /^[\w.~=-]{8,}$/.test(word) && ((/\d/.test(word) && /[a-z]/i.test(word)) || word.length > 24 || /^\d+$/.test(word));

/** Whether whoever opens this address is signed in by it, or can set a password with it. A shared document is no such address. */
export function signsIn(link: string): boolean {
  if (!URL.canParse(link)) return false;
  const { pathname, searchParams, hash, username, password } = new URL(link);
  if (username || password) return true;
  const parts = pathname.split('/').filter(Boolean);
  const names = parts.some((part) => SIGNS_IN.test(part));
  const given = [...searchParams, ...new URLSearchParams(hash.replace(/^#\/?/, ''))];
  return given.some(([name, value]) => value.length > 3 && (GIVES_A_KEY.test(name) || (names && isKey(value)))) || (names && parts.some((part) => !SIGNS_IN.test(part) && isKey(part)));
}

/** Without the addresses that sign somebody in. Any other link stays, since it can be the one that is looked for. */
export const withoutSignInLinks = (text: string): string => text.replace(LINK, (link) => (signsIn(link.replace(/[.,;:!?]+$/, '')) ? '[redacted]' : link));
