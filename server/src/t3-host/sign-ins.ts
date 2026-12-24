/**
 * What T3 asks for on its own card: a sign-in, a key or a password for an agent, or a yes to connect a machine. Its words
 * can hold a link or a code that signs somebody in. So the store, a list and an alert have its label alone, without either.
 */

/** Words with the shape of a code. */
const NO_CODES = new Set([
  'HTTP-ONLY', 'READ-ONLY', 'FULL-AUTO', 'REAL-TIME', 'AUTO-SAVE', 'SIGN-IN', 'LOG-IN',
  'ONE-TIME', 'USER-ID', 'AUTH-CODE', 'SELF-HOST', 'LONG-TERM', 'HIGH-RISK', 'ZERO-DOWN',
  'OPEN-AUTH', 'WORK-TREE', 'TEST-ONLY', 'PROD-ONLY', 'NONE-LEFT', 'FULL-TIME', 'PART-TIME',
  'USER-NAME', 'REAL-NAME', 'FIRST-NAME', 'LAST-NAME', 'HARD-CODE', 'SAFE-MODE', 'DARK-MODE',
]);
const TWO_FOURS = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/g;
/** Right after the word itself come the other forms: 123456, E7ZK3Q2PD and ABC-DEF-GHJK. */
const AFTER_CODE = /\b[Cc]ode(?:\s*\([^()\n]{0,60}\))?(?:\s+(?:is|below))?\s*[:=]?[\s`*"'\u201c]*([A-Z0-9]{3,6}(?:-[A-Z0-9]{3,6}){1,3}|(?=[A-Z]*\d)[A-Z0-9]{6,12})(?![\w-])/g;

/** The code in a text that a sign-in page wants to have, or null. */
export function codeIn(text: string): string | null {
  // Match uppercase XXXX-XXXX codes even across newlines or parentheticals after a cue keyword
  // (e.g. "Then enter the code:\n\nQCFK-NWBX", "Code (expires in 10 minutes): QCFK-NWBX")
  // while NEVER matching lowercase hyphenated English words like "full-time" or "user-name".
  for (const cue of text.matchAll(/\b(?:code|enter|use|type|input|verify|device|pair|pin)\b/gi)) {
    const after = cue.index + cue[0].length;
    for (const [, code] of text.slice(after, after + 64).matchAll(TWO_FOURS)) if (!NO_CODES.has(code)) return code;
  }
  // Standalone codes without explicit context should include a digit so hyphenated headings
  // like HTTP-ONLY or READ-ONLY never false-match as device codes.
  for (const [, code] of text.matchAll(TWO_FOURS)) if (!NO_CODES.has(code) && /\d/.test(code)) return code;
  for (const [, code] of text.matchAll(AFTER_CODE)) if (!NO_CODES.has(code)) return code;
  return null;
}

/** A label without links and codes. `code` and `url` are those that the words name. */
export function withoutCodes(label: string, code?: string | null, url?: string | null): string {
  // Always strip full URLs via regex FIRST so a prefix `url` never leaves query parameters behind.
  let out = label.replace(/https?:\/\/[^\s)]+/gi, '[sign-in link]');
  if (url) out = out.split(url).join('[sign-in link]');
  if (code) out = out.replace(new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[code redacted]');
  return out
    .replace(/(?:(?:device|user|verification)\s*|(?<!\s)\s*)(?:code|enter|use|pair|pin)\s*(?:[:=]\s*)?\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/gi,
      (all, found) => (NO_CODES.has(String(found).toUpperCase()) ? all : '[code redacted]'))
    .replace(TWO_FOURS, (found) => (NO_CODES.has(found) ? found : '[code redacted]'))
    .replace(/\s+/g, ' ').trim();
}

/**
 * With which note its card closes, by what T3 says of how it ended. T3 says of one that nobody answered only that it is
 * cancelled: when its time was up, after ten minutes unless the agent asked for more, when somebody wrote to the agent
 * meanwhile, and when the agent was stopped.
 */
export const SIGN_IN_ENDS = {
  saved: 'saved_in_t3', declined: 'declined_in_t3', cancelled: 't3_request_withdrawn', linked: 'connected_in_t3', failed: 'not_connected_in_t3',
} as const;
