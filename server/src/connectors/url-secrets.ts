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

function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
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

/** True when a path segment holds a credential, judged by itself or by the segment before it. */
export function isSecretPathSegment(segment: string, previous?: string): boolean {
  const value = decoded(segment);
  if (!value) return false;
  if (previous && KEY_SEGMENT.test(decoded(previous))) return true;
  return looksLikeSecretValue(value);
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

  const segments = parsed.pathname.split('/').slice(1);
  const kept: string[] = [];
  let secretAt = -1;
  for (let i = 0; i < segments.length; i++) {
    if (isSecretPathSegment(segments[i], segments[i - 1])) {
      secretAt = i;
      break;
    }
    kept.push(segments[i]);
  }
  if (secretAt >= 0) {
    let secrets = 0;
    for (let i = secretAt; i < segments.length; i++) {
      if (isSecretPathSegment(segments[i], segments[i - 1])) secrets++;
    }
    count('URL path secrets', Math.max(1, secrets));
    // A key word such as `token` stays out too, so the address never ends on a dangling label.
    while (kept.length > 0 && KEY_SEGMENT.test(decoded(kept[kept.length - 1]))) kept.pop();
  }

  const clean = new URL(`${parsed.protocol}//${parsed.host}`);
  clean.pathname = secretAt >= 0 ? `/${kept.join('/')}` : parsed.pathname;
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
