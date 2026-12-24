/**
 * What T3 asks for on its own card: a sign-in, a key or a password for an agent, or a yes to connect a machine. Its words
 * can hold a link or a code that signs somebody in. So the store, a list and an alert have its label alone, without either.
 */

/** What an agent wrote, without the signs that turn the reading direction, so that it stands in the order it was written in. */
export const inOrder = (text: string): string => text.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

/** Words with the shape of a code. */
const NO_CODES = new Set([
  'HTTP-ONLY', 'READ-ONLY', 'FULL-AUTO', 'REAL-TIME', 'AUTO-SAVE', 'SIGN-IN', 'LOG-IN',
  'ONE-TIME', 'USER-ID', 'AUTH-CODE', 'SELF-HOST', 'LONG-TERM', 'HIGH-RISK', 'ZERO-DOWN',
  'OPEN-AUTH', 'WORK-TREE', 'TEST-ONLY', 'PROD-ONLY', 'NONE-LEFT', 'FULL-TIME', 'PART-TIME',
  'USER-NAME', 'REAL-NAME', 'FIRST-NAME', 'LAST-NAME', 'HARD-CODE', 'SAFE-MODE', 'DARK-MODE',
]);
/** Groups of four, as many as belong together. A part of a longer code would not work at the sign-in page. */
const FOURS = /(?<!\w|\w-)[A-Z0-9]{4}(?:-[A-Z0-9]{4}){1,7}(?!\w|-\w)/g;
/** Whether groups of four are a code and no word, such as READ-ONLY. */
const isCode = (found: string) => !NO_CODES.has(found.toUpperCase().slice(0, 9));
/**
 * Right after the word itself, as in "Passcode: 123456" or "PIN 123456", come the other forms: 123456, E7ZK3Q2PD and
 * ABC-DEF-GHJK. An agent writes the text, so no part of this may go on without an end.
 */
const AFTER_CODE = /\b(?:(?:[Pp]ass)?[Cc]ode|(?:PASS)?CODE|[Pp]in|PIN|OTP)(?:\s{0,9}\([^()\n]{0,60}\))?(?:\s{1,9}(?:is|below))?\s{0,9}[:=]?[\s`*"'\u201c]{0,9}([A-Z0-9]{3,6}(?:-[A-Z0-9]{3,6}){1,3}|(?=[A-Z]*\d)[A-Z0-9]{6,12})(?![\w-])/g;

/** The code in a text that a sign-in page wants to have, or null. */
export function codeIn(text: string): string | null {
  // What the text itself calls a code goes before what only looks like one, such as the number of a ticket.
  for (const [, code] of text.matchAll(AFTER_CODE)) if (isCode(code)) return code;
  // Match uppercase XXXX-XXXX codes even across newlines or parentheticals after a cue keyword
  // (e.g. "Then enter the code:\n\nQCFK-NWBX", "Code (expires in 10 minutes): QCFK-NWBX")
  // while NEVER matching lowercase hyphenated English words like "full-time" or "user-name".
  for (const cue of text.matchAll(/\b(?:code|enter|use|type|input|verify|device|pair|pin)\b/gi)) {
    const after = cue.index + cue[0].length;
    // It begins soon after that word. The text is read further than that, so that a long code is not cut.
    for (const { 0: code, index } of text.slice(after, after + 128).matchAll(FOURS)) if (index < 64 && isCode(code)) return code;
  }
  // Standalone codes without explicit context should include a digit so hyphenated headings
  // like HTTP-ONLY or READ-ONLY never false-match as device codes. PROJ-1234 is the number of a ticket.
  for (const [code] of text.matchAll(FOURS)) if (isCode(code) && /\d/.test(code) && !/^[A-Z]{4}-\d{4}$/.test(code)) return code;
  return null;
}

/** A label without links and codes. `code` and `url` are those that the words name. */
export function withoutCodes(label: string, code?: string | null, url?: string | null): string {
  // Always strip full URLs via regex FIRST so a prefix `url` never leaves query parameters behind.
  let out = label.replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s)]+/gi, '[sign-in link]')
    // An address can stand there without its https, and what follows the "?" or "#" signs somebody in as well.
    .replace(/\b[\w-]+(?:\.[\w-]+)+(?::\d+)?\/[^\s)?#]*[?#][^\s)]+/g, '[sign-in link]');
  if (url) out = out.split(url).join('[sign-in link]');
  if (code) out = out.replace(new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[code redacted]');
  return out
    .replace(/(?:(?:device|user|verification)\s*|(?<!\s)\s*)(?:code|enter|use|pair|pin)\s*(?:[:=]\s*)?\b([A-Z0-9]{4}(?:-[A-Z0-9]{4})+(?:-\w+)*)/gi,
      (all, found: string) => (isCode(found) ? '[code redacted]' : all))
    .replace(/\b[A-Z0-9]{4}(?:-[A-Z0-9]{4})+(?:-\w+)*/g, (found) => (isCode(found) ? '[code redacted]' : found))
    // The label can have another code than the one that the words name.
    .replace(AFTER_CODE, (all, found: string) => (isCode(found) ? `${all.slice(0, -found.length)}[code redacted]` : all))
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
/** The same for an answer from a card, once T3 said that it took it. */
export const SIGN_IN_ANSWERS = { save: 'saved_in_dusk', decline: 'declined_in_dusk' } as const;
