import path from 'node:path';

/**
 * Finds the parts of an endpoint address that can carry a credential, so an address taken from an
 * imported file or from the paired T3 keeps only its scheme, host, port and the path before the
 * first secret. Query strings and fragments are always dropped; the ones that held a credential are
 * counted, never kept.
 */

/** Prefixes of well-known tokens and keys, and the start of a JSON web token. */
export const TOKEN_PREFIX =
  /^(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|glpat-|sk-|sk_|pk_|rk_|xox[abposr]-|AIza|AKIA|ASIA|lin_api_|lin_oauth_|plane_api_|ya29\.|eyJ[A-Za-z0-9_-]{8,})/;

/** A path segment that announces the next one as a credential, as in `/token/<value>`. */
const KEY_SEGMENT =
  /^(token|tokens|key|keys|apikey|api[-_]?key|secret|secrets|auth|access[-_]?token|bearer|password|passwd|pat|sig|signature|credential|credentials|session)$/i;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Query and fragment names that carry a credential. */
export const SENSITIVE_PARAM_NAME = /token|secret|key|auth|pass|bearer|sig|session|credential|jwt|^pat$|^code$/i;

/**
 * The text with every layer of percent-encoding removed, as a server that decodes more than once
 * reads it: `%253D` and `%3D` are both `=`. A malformed escape stays as it is and never stops the
 * escapes around it from being read.
 */
function decoded(part: string): string {
  let text = part;
  for (let layer = 0; layer < 32; layer++) {
    const next = text
      .replace(/%[0-7][0-9a-f]/gi, (hex) => String.fromCharCode(Number.parseInt(hex.slice(1), 16)))
      .replace(/(?:%[89a-f][0-9a-f])+/gi, (run) => {
        try {
          return decodeURIComponent(run);
        } catch {
          return run;
        }
      });
    if (next === text) break;
    text = next;
  }
  return text;
}

/** True for a value that looks like a token: a known prefix, or a long random-looking string. */
export function looksLikeSecretValue(raw: string): boolean {
  const value = decoded(raw).trim();
  if (!value) return false;
  if (TOKEN_PREFIX.test(value)) return true;
  if (/^bearer\s+/i.test(value)) return true;
  if (UUID.test(value)) return true;
  if (value.length >= 24 && /^[A-Za-z0-9._~+=/%-]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value)) {
    return true;
  }
  return value.length >= 32 && /^[A-Za-z0-9_-]+$/.test(value);
}

/**
 * A path segment split into its own text and the parameters after it. RFC 3986 lets any segment
 * carry `;name=value` parameters, as in `/v1/mcp;access_token=...`, and some servers read an encoded
 * `%3B`, or one encoded again as `%253B`, the same way.
 */
function segmentParts(segment: string): { base: string; params: string[] } {
  const [base, ...params] = segment.split(/;|%(?:25)*3B/i);
  return { base: base ?? '', params };
}

/**
 * True for a `name=value` pair whose name or value marks a credential, or a bare value that looks
 * like one. The pair is decoded before it is split, so `token%3Dabc` reads as `token=abc`.
 */
function isSecretPair(pair: string): boolean {
  const text = decoded(pair);
  const at = text.indexOf('=');
  if (at < 0) return looksLikeSecretValue(text);
  return SENSITIVE_PARAM_NAME.test(text.slice(0, at)) || looksLikeSecretValue(text.slice(at + 1));
}

/** True when a segment's own text, parameters aside, is a credential or announces one with `name=value`. */
function isSecretBase(base: string, previousBase?: string): boolean {
  const value = decoded(base);
  if (!value) return false;
  if (previousBase && KEY_SEGMENT.test(decoded(previousBase))) return true;
  if (looksLikeSecretValue(value)) return true;
  return value.includes('=') && value.split('&').some((pair) => pair.includes('=') && isSecretPair(pair));
}

/**
 * True when a path segment holds a credential, judged by itself, by its `;` parameters or by the
 * segment before it.
 */
export function isSecretPathSegment(segment: string, previous?: string): boolean {
  const { base, params } = segmentParts(segment);
  return isSecretBase(base, previous === undefined ? undefined : segmentParts(previous).base) ||
    params.some(isSecretPair);
}

export interface SanitizedEndpoint {
  /** `scheme://host[:port]` and the path before the first secret, or null for an unusable address. */
  url: string | null;
  /** How many credentials were removed: URL user and password, secret parameters and path segments. */
  redactedCount: number;
  redactedCategories: string[];
}

/**
 * Keeps an http or https address's scheme, host, port and the path up to the first segment that
 * looks like a credential. Drops user info, the whole query string and the fragment, and counts each
 * credential among them.
 */
export function sanitizeEndpointUrl(raw: string): SanitizedEndpoint {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { url: null, redactedCount: 0, redactedCategories: [] };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { url: null, redactedCount: 0, redactedCategories: [] };
  }

  let redactedCount = 0;
  const categories = new Set<string>();
  const count = (category: string, n = 1) => {
    redactedCount += n;
    categories.add(category);
  };

  // A Zoho MCP server's address is a key by itself: whoever has it can use the account behind it.
  if (/(^|\.)zohomcp\./i.test(parsed.hostname)) return { url: null, redactedCount: 1, redactedCategories: ['URL that is a key'] };

  if (parsed.username) count('URL credentials');
  if (parsed.password) count('URL credentials');

  for (const [name, value] of parsed.searchParams.entries()) {
    if (SENSITIVE_PARAM_NAME.test(name) || looksLikeSecretValue(value)) count('URL query secrets');
  }

  const fragment = parsed.hash.replace(/^#/, '');
  if (fragment) {
    const params = new URLSearchParams(fragment);
    let found = 0;
    for (const [name, value] of params.entries()) {
      if (SENSITIVE_PARAM_NAME.test(name) || looksLikeSecretValue(value)) found++;
    }
    if (found === 0 && looksLikeSecretValue(fragment)) found = 1;
    if (found > 0) count('URL fragment secrets', found);
  }

  // Segment parameters are dropped like a query string, and the ones that held a credential are
  // counted. A segment that is itself a credential ends the path kept.
  const segments = parsed.pathname.split('/').slice(1).map(segmentParts);
  const stripped = segments.some((segment) => segment.params.length > 0);
  const kept: string[] = [];
  let secretAt = -1;
  let secrets = 0;
  for (let i = 0; i < segments.length; i++) {
    const { base, params } = segments[i];
    if (secretAt < 0 && isSecretBase(base, segments[i - 1]?.base)) secretAt = i;
    if (secretAt >= 0 && isSecretBase(base, segments[i - 1]?.base)) secrets++;
    secrets += params.filter(isSecretPair).length;
    if (secretAt < 0) kept.push(base);
  }
  if (secretAt >= 0) {
    // A key word such as `token` stays out too, so the address never ends on a dangling label.
    while (kept.length > 0 && KEY_SEGMENT.test(decoded(kept[kept.length - 1]))) kept.pop();
  }
  if (secrets > 0) count('URL path secrets', secrets);

  const clean = new URL(`${parsed.protocol}//${parsed.host}`);
  clean.pathname = secretAt >= 0 || stripped ? `/${kept.join('/')}` : parsed.pathname;
  return { url: clean.toString(), redactedCount, redactedCategories: Array.from(categories) };
}

/**
 * The name of a local command, without its folder, arguments or anything that looks like a secret.
 */
export function sanitizeCommandSummary(rawCommand: string, fallback: string): string {
  const firstToken = rawCommand.trim().split(/\s+/)[0] ?? '';
  const base = path.posix.basename(firstToken.replace(/\\/g, '/')).split(/[?#]/)[0] ?? '';
  const cleaned = base.replace(/[^\w.@-]/g, '');
  if (!cleaned || looksLikeSecretValue(cleaned)) return fallback;
  return cleaned;
}
