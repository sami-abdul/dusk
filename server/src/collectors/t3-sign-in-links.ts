import { askTextHash, hashDecisionItem, sha256Hex } from '@dusk/shared/decisions';
import { CUT_MARK } from '@dusk/shared/long-text';
import type { AskItem } from '@dusk/shared/types';
import { getT3ThreadMessages, isValidThreadId } from '../actions/t3-dispatch.js';
import { isExcludedThreadTitle, isMetaThreadTitle } from '../config.js';
import { hide } from '../t3-host/types.js';
import type { CommsItem, InboxCard, NeedsOperatorItem, RuntimeConfig, ThreadMessageItem } from '../types.js';
import { runT3Sql, TOP_THREAD_SQL } from './t3.js';

const MASK = '[masked:high-entropy]';
const MASK_PREFIX = '[masked:';
const HTTPS_LINK = /https:\/\/(?:\[masked:[a-z-]+\]|[^\s<>"'`()[\]\\])+/gi;
const HTTP_LINK = /https?:\/\/(?:\[masked:[a-z-]+\]|[^\s<>"'`()[\]\\])+/gi;
const SECRET_PARAM = /token|secret|password|passwd|pwd|signature|credential|verifier|private|nonce|salt|cookie|grant|invite|share|magic|verify|confirm|activate|unsubscribe|webhook|hook|callback|rlkey|resourcekey|googleaccessid|x-amz|x-goog|api[_-]?key|access[_-]?key|signing[_-]?key|key[_-]?id|authorization|^auth(?:[_-]|$)|^key$|^sig$|^jwt$|^bearer$|^code$|^session(?:_?id)?$|^hmac$|^hash$|^otp$|^pin$|^passcode$|^ticket$|^(?:k|s|t|p|st|rk|ak|sk|tk|ck|pk|vk|a|h|m)$/i;
const SENSITIVE_PATH = /(?:^|\/)(?:api\/)?(?:webhooks?|hooks?|wh)(?:\/|$)|(?:^|\/)(?:reset[-_]?password|magic[-_]?link|one[-_]?time|pair(?:ing)?|sso[-_]?callback|oauth[-_]?callback|callback|invit(?:e|ations?)|join|shar(?:e|ed)|s|verif(?:y|ication)|confirm(?:ation)?|activat(?:e|ion)|log[-_]?in|sign[-_]?in|auth|oauth2?|sso|unsubscribe|opt[-_]?out|files-pri|download[-_]?token|pre?signed)(?:\/|$)|(?:^|\/)bot\d+:|(?:^|\/)bot[a-z0-9_-]{12,}(?:\/|$)|\.ics(?:$|\/)/i;
const SENSITIVE_PATH_WORD = /^(?:resets?|recover(?:y)?|passwords?|passwds?|webhooks?)$/i;
const SENSITIVE_PATH_SUBSTR = /password|passwd|webhook/i;
const SIMPLE_FRAGMENT = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const SECRET_FRAGMENT_WORD = /secret|token|key|auth|pass|sig|jwt|code|cred|session|bearer|hash|hmac|otp|pin|ticket|private|invite/i;
const GIT_SHA_PREDECESSOR = new Set(['commit', 'commits', 'tree', 'blob', 'compare', 'raw', 'releases']);
const UUID_ALLOWED_PREDECESSOR = new Set([
  'projects', 'project', 'issues', 'issue', 'tasks', 'task', 'threads', 'thread',
  'documents', 'document', 'workspaces', 'workspace', 'workstreams', 'workstream',
  'boards', 'board', 'cards', 'card', 'records', 'record',
]);
const READABLE_SLUG_CHUNK = /^(?:[A-Z]?[a-z]{1,24}|[A-Z]{2,10}|v?\d{1,8})$/;
const SAFE_FILE_EXT = /\.(?:md|markdown|txt|html?|pdf|png|jpe?g|webp|gif|svg|csv|tsv|json|ya?ml|toml|xml|ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|swift|c|cc|cpp|h|hpp|css|scss|sql|sh)$/i;
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISSUE_KEY_SEGMENT = /^[A-Z][A-Z0-9]{0,9}-\d{1,8}$/;
const GIT_SHA_SEGMENT = /^[0-9a-f]{7,40}(?:\.{2,3}[0-9a-f]{7,40})?$/;
const PUBLIC_FIELDS = new Set([
  'client_id', 'response_type', 'redirect_uri', 'state', 'scope', 'scopes', 'code_challenge',
  'code_challenge_method', 'nonce', 'prompt', 'access_type', 'response_mode',
  'audience', 'resource', 'include_granted_scopes', 'user_code',
]);
const RESTORABLE = new Set(['client_id', 'code_challenge', 'nonce', 'state', 'user_code']);
const DEVICE_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const WORKER_ID = /^thread:(?:delegated-task|subagent):/i;

export function eligibleThread(config: RuntimeConfig, id: string, title: string): boolean {
  return isValidThreadId(id) && !WORKER_ID.test(id) &&
    !isExcludedThreadTitle(config, title) && !isMetaThreadTitle(config, title);
}

function safeBase(raw: string): URL | null {
  if (raw.length > 8192 || !/^https:\/\//i.test(raw) || /[\s\\<>"'`\u0000-\u001f]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.port || url.protocol !== 'https:' ||
        !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

/** Preserve the history reader's redactions in arbitrary user-provided links. */
export function safeRequestUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const url = safeBase(raw);
  if (!url) return null;
  const fragment = new URLSearchParams(url.hash.slice(1).split('?').at(-1));
  for (const key of [...url.searchParams.keys(), ...fragment.keys()]) {
    if (/token|secret|password|signature|credential|verifier|api[_-]?key|^code$/i.test(key)) return null;
  }
  return raw;
}

function isPublicAuthorizationUrl(raw: string): boolean {
  const url = safeBase(raw);
  if (!url || url.hash || raw.includes('[masked:') || raw.includes('#')) return false;
  const authorize = /\/(?:authorize|oauth2?(?:\/v2)?\/auth)\/?$/i.test(url.pathname);
  const verify = /\/(?:device|activate|verify)\/?$/i.test(url.pathname) ||
    (url.pathname === '/' && /^device\.sso\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname));
  if (!authorize && !verify) return false;
  const keys = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (!PUBLIC_FIELDS.has(key) || keys.has(key) || /[\u0000-\u001f]/.test(value)) return false;
    if (key === 'response_type' && value !== 'code') return false;
    if (key === 'user_code' && !DEVICE_CODE.test(value)) return false;
    if (key === 'redirect_uri') {
      try {
        const redirect = new URL(value);
        if (redirect.username || redirect.password || redirect.search || redirect.hash) return false;
      } catch {
        return false;
      }
    }
    keys.add(key);
  }
  if (authorize) return keys.has('client_id') && (keys.has('response_type') || keys.has('code_challenge'));
  return keys.size === 1 && keys.has('user_code');
}

// Compare raw components so different escaping, origins, paths and unmasked fields never match.
// History sometimes hides the entire "name=value" pair, including the equals sign.
function matches(masked: string, candidate: string): boolean {
  const at = masked.indexOf('?');
  if (at <= 0 || candidate.slice(0, candidate.indexOf('?')) !== masked.slice(0, at)) return false;
  const parts = masked.slice(at + 1).split('&');
  const actual = candidate.slice(at + 1).split('&');
  if (parts.length !== actual.length) return false;
  return parts.every((part, i) => {
    if (!part.includes(MASK)) return part === actual[i];
    const [before, after, extra] = part.split(MASK);
    const field = actual[i].slice(0, actual[i].indexOf('='));
    if (!RESTORABLE.has(field) || extra !== undefined ||
        !actual[i].startsWith(before) || !actual[i].endsWith(after)) return false;
    const missing = actual[i].slice(before.length, actual[i].length - after.length);
    return /^[A-Za-z0-9_+=/-]{1,1024}$/.test(missing);
  });
}

/** A link in a sentence, without the marks that end the sentence. */
const withoutEndMarks = (link: string) => link.replace(/(?<![.,;:!])[.,;:!]+$/, '');

const linksIn = (text: string): string[] => (text.match(HTTPS_LINK) ?? []).map(withoutEndMarks);

const maskedQuery = (text: string) => text.includes(MASK) && linksIn(text).some((url) =>
  url.includes('?') && url.slice(url.indexOf('?')).includes(MASK));
const maskedPath = (text: string) => (text.match(HTTP_LINK) ?? []).some((url) => url.split(/[?#]/, 1)[0].includes(MASK));

async function linkTitle(config: RuntimeConfig, threadId: string, missing?: () => void) {
  const eligible = await runT3Sql<{ title: string }>(config, `SELECT title
    FROM orchestration_v2_projection_threads t
    WHERE thread_id = '${threadId}' AND archived_at IS NULL AND deleted_at IS NULL
      AND ${TOP_THREAD_SQL} LIMIT 1`);
  if (eligible.error) missing?.();
  const title = eligible.rows[0]?.title;
  return !eligible.error && typeof title === 'string' && eligibleThread(config, threadId, title) ? title : null;
}

/** The command can restore only masked query fields. A masked path needs the paired link. */
export async function restoreThreadLinks(
  config: RuntimeConfig, threadId: string, texts: string[], runIds: (string | null | undefined)[] = [], missing?: () => void
): Promise<string[]> {
  if (!isValidThreadId(threadId) || WORKER_ID.test(threadId) || !texts.some(maskedQuery) ||
      await linkTitle(config, threadId, missing) === null) return texts;
  return restoreQueries(config, threadId, texts, runIds, missing);
}

async function restoreQueries(
  config: RuntimeConfig, threadId: string, texts: string[], runIds: (string | null | undefined)[], missing?: () => void
): Promise<string[]> {
  const response = await getT3ThreadMessages(config, threadId, 50);
  if (!response.ok) {
    missing?.();
    return texts;
  }
  const data = response.data as {
    thread?: { threadId?: string; title?: string; archived?: boolean; parentThreadId?: string };
    messages?: { role?: string; text?: unknown; runId?: string | null }[];
  } | null;
  const thread = data?.thread;
  if (!thread || thread.threadId !== threadId || thread.archived !== false ||
      thread.parentThreadId || typeof thread.title !== 'string' || !eligibleThread(config, threadId, thread.title) ||
      !Array.isArray(data?.messages)) return texts;

  const candidates = new Map<string, Set<string>>();
  for (const message of data.messages) {
    if (message?.role !== 'assistant' || typeof message.text !== 'string') continue;
    for (const url of linksIn(message.text)) {
      if (!isPublicAuthorizationUrl(url)) continue;
      const runs = candidates.get(url) ?? new Set<string>();
      if (message.runId) runs.add(message.runId);
      candidates.set(url, runs);
      if (candidates.size > 100) return texts;
    }
  }
  return texts.map((text, index) => text.replace(HTTPS_LINK, (raw) => {
    if (!raw.includes(MASK) || raw.length > 8192) return raw;
    const url = withoutEndMarks(raw);
    const runId = runIds[index];
    const found = [...candidates.keys()].filter((candidate) =>
      (!runId || candidates.get(candidate)?.has(runId)) && matches(url, candidate)
    );
    return found.length === 1 ? found[0] + raw.slice(url.length) : raw;
  }));
}

export async function unmaskThreadLinksViaCli(
  config: RuntimeConfig, threadId: string, text: string
): Promise<string> {
  return (await restoreThreadLinks(config, threadId, [text]))[0];
}

/** Whole text of this device's own T3 over its paired connection, when paired with itself. */
export interface LocalLinkSource {
  /** Whether this device is paired with its own T3. */
  paired?(): boolean;
  /** Changes with this thread and its connection, while T3 tells us what happens. */
  news?(threadId: string): string | undefined;
  /** Whole thread title from T3's live list for an eligible thread, or null when unpaired/ineligible/unknown. */
  threadTitle(threadId: string): string | null;
  /** Whole assistant text of a message only if already held in memory (sync, never blocks). */
  cachedMessageText?(threadId: string, messageId: string): string | null;
  /** Whole assistant texts for a batch of message IDs in one bounded conversation read with one shared deadline. */
  messageTexts(threadId: string, messageIds: readonly string[], budgetMs?: number): Promise<{ texts: Map<string, string>; timedOut: boolean }>;
}

/** Fast check for whether text may contain a masked http(s) link. */
export function hasMaskedLink(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.includes(MASK_PREFIX) && /https?:\/\//i.test(text);
}

function shannonEntropy(text: string): number {
  if (!text) return 0;
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** True when a single token chunk (between delimiters) looks like an opaque capability secret rather than a readable word. */
function isOpaqueTokenChunk(chunk: string): boolean {
  if (!chunk) return false;
  if (/^\d{1,20}$/.test(chunk)) return false;
  if (/[=+:~]/.test(chunk)) return true;
  if (/^[0-9a-f]{24,}$/i.test(chunk)) return true;
  const hasLower = /[a-z]/.test(chunk);
  const hasUpper = /[A-Z]/.test(chunk);
  const hasDigit = /\d/.test(chunk);
  const classes = Number(hasLower) + Number(hasUpper) + Number(hasDigit);
  if (classes >= 3 && chunk.length >= 12) return true;
  if (hasDigit && (hasLower || hasUpper) && chunk.length >= 16) return true;
  if (chunk.length >= 20 && shannonEntropy(chunk) >= 3.7 && (classes >= 2 || !/[aeiouy]/i.test(chunk))) return true;
  return false;
}

/**
 * True when a URL path segment (or fragment/query value) looks like an opaque high-entropy capability token.
 * Allows ordinary issue keys, RFC-4122 UUIDs immediately behind known work-entity paths, numeric IDs,
 * readable hyphenated/underscored slugs, and git commit SHAs immediately under commit/tree/blob/compare paths.
 */
function isOpaqueHighEntropySegment(rawSegment: string, prevSegment?: string): boolean {
  let seg = rawSegment;
  try {
    seg = decodeURIComponent(rawSegment);
  } catch {
    return true;
  }
  if (!seg) return false;
  if (/[=+:]/.test(seg)) return true;
  const base = seg.replace(SAFE_FILE_EXT, '');
  if (!base || /^\d{1,20}$/.test(base)) return false;
  if (ISSUE_KEY_SEGMENT.test(base)) return false;
  if (UUID_SEGMENT.test(base)) {
    return !(prevSegment && UUID_ALLOWED_PREDECESSOR.has(prevSegment.toLowerCase()));
  }
  if (prevSegment && GIT_SHA_PREDECESSOR.has(prevSegment.toLowerCase()) && GIT_SHA_SEGMENT.test(base)) return false;
  // JWT-shaped or compact base64url multi-part secrets (e.g. `eyJ...`).
  if (/^eyJ[A-Za-z0-9_-]{8,}/.test(base)) return true;
  const chunks = base.split(/[-_.]+/).filter(Boolean);
  if (chunks.some(isOpaqueTokenChunk)) return true;
  // Also judge the segment with `-`, `_`, and `.` stripped so tokens split into short pieces cannot bypass.
  const compact = base.replace(/[-_.]+/g, '');
  if (/^[0-9a-f]{24,}$/i.test(compact)) return true;
  if (chunks.every((chunk) => READABLE_SLUG_CHUNK.test(chunk))) {
    if (compact.length >= 20 && shannonEntropy(compact) >= 3.7 && !/[aeiouy]/i.test(compact)) return true;
    return false;
  }
  if (isOpaqueTokenChunk(compact)) return true;
  return false;
}

/** True when any word inside a decoded path segment names a password/reset/recovery/webhook capability path. */
function hasSensitivePathWord(rawSegment: string): boolean {
  let seg = rawSegment;
  try {
    seg = decodeURIComponent(rawSegment);
  } catch {
    return true;
  }
  if (SENSITIVE_PATH_SUBSTR.test(seg)) return true;
  return seg.split(/[-_.]+/).some((word) => word.length > 0 && SENSITIVE_PATH_WORD.test(word));
}

/**
 * Whether an http(s) URL from this computer's paired T3 is safe to restore in place of a
 * `[masked:high-entropy]` segment in the origin or path. Refuses credentials, non-trivial fragments,
 * secret or high-entropy query parameters, sensitive/capability paths, opaque high-entropy path tokens,
 * and known token patterns anywhere in the URL.
 */
export function isSafeRestorableUrl(raw: string): boolean {
  if (!raw || raw.length > 8192 || !/^https?:\/\//i.test(raw)) return false;
  if (/[\s\\<>"'`\u0000-\u001f]/.test(raw) || raw.includes(MASK_PREFIX)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) return false;
  if (url.username || url.password) return false;
  if (url.hostname.split('.').some((label) => isOpaqueTokenChunk(label))) return false;
  if (SENSITIVE_PATH.test(url.pathname) || (url.hostname === 'hooks.slack.com' && url.pathname.startsWith('/services/'))) {
    return false;
  }
  const segments = url.pathname.split('/').filter(Boolean);
  for (let i = 0; i < segments.length; i++) {
    if (hasSensitivePathWord(segments[i])) return false;
    if (isOpaqueHighEntropySegment(segments[i], i > 0 ? segments[i - 1] : undefined)) return false;
  }
  if (url.search) {
    for (const [key, value] of url.searchParams.entries()) {
      if (SECRET_PARAM.test(key) || (value && isOpaqueHighEntropySegment(value))) return false;
    }
  }
  const hash = url.hash.slice(1);
  if (hash) {
    if (!SIMPLE_FRAGMENT.test(hash) || SECRET_FRAGMENT_WORD.test(hash) || isOpaqueHighEntropySegment(hash)) {
      return false;
    }
  }
  // `hide()` skips scanning inside `https?://` URLs; check raw and percent-decoded bodies for known secret tokens.
  const body = raw.replace(/^https?:\/\//i, '');
  if (hide(body) !== body) return false;
  try {
    const decoded = decodeURIComponent(body);
    if (decoded !== body && hide(decoded) !== decoded) return false;
  } catch {
    return false;
  }
  return true;
}

/**
 * Matches a masked http(s) URL containing `[masked:high-entropy]` ONLY in its origin/path against
 * a candidate URL's literal prefix/suffix shape. For safe restoration (`allowQueryHash = false`),
 * gaps may never contain `?` or `#`. For refused candidates (`allowQueryHash = true`), a gap may
 * span `?` or `#` so a refused link still competes for the same masked slot and blocks a neighbour
 * from stealing its address.
 */
function matchesMaskedHttpShape(masked: string, candidate: string, allowQueryHash = false): boolean {
  if (!masked.includes(MASK) || /\[masked:(?!high-entropy\])/.test(masked)) return false;
  const qAt = masked.search(/[?#]/);
  if (qAt !== -1 && masked.slice(qAt).includes(MASK)) return false;
  if (!candidate || candidate.length > 8192 || !/^https?:\/\//i.test(candidate)) return false;
  const parts = masked.split(MASK);
  if (parts.length < 2 || parts.length > 10) return false;
  if (!candidate.startsWith(parts[0]) || !candidate.endsWith(parts[parts.length - 1])) return false;
  const badGap = allowQueryHash ? /[\s<>"'`\\]/ : /[\s<>"'`\\?#]/;
  let pos = parts[0].length;
  const end = candidate.length - parts[parts.length - 1].length;
  if (pos > end) return false;
  for (let i = 1; i < parts.length - 1; i++) {
    const lit = parts[i];
    const next = lit ? candidate.indexOf(lit, pos + 1) : pos + 1;
    if (next === -1 || next + lit.length > end) return false;
    const gap = candidate.slice(pos, next);
    if (!gap || gap.length > 1024 || badGap.test(gap)) return false;
    pos = next + lit.length;
  }
  const lastGap = candidate.slice(pos, end);
  return lastGap.length > 0 && lastGap.length <= 1024 && !badGap.test(lastGap);
}

interface MarkdownLinkSpan {
  start: number;
  end: number;
  label: string;
  target: string;
  url: string;
  truncated: boolean;
}

/**
 * Linear O(N) scanner for Markdown links with http(s) destinations outside fenced code blocks
 * and inline backtick code spans. Also detects a link truncated at end-of-string inside a masked URL.
 */
function scanMarkdownHttpLinks(text: string): { links: MarkdownLinkSpan[]; codeRanges: [number, number][] } {
  const links: MarkdownLinkSpan[] = [];
  const codeRanges: [number, number][] = [];
  const len = text.length;
  let i = 0;
  let lineStart = true;
  let noCloseBracketUntil = -1;
  let noCloseParenUntil = -1;

  while (i < len) {
    // Skip fenced code blocks (``` or ~~~) at the start of a line.
    if (lineStart) {
      let j = i;
      while (j < len && (text[j] === ' ' || text[j] === '\t') && j - i < 3) j++;
      const ch = text[j];
      if (ch === '`' || ch === '~') {
        let k = j;
        while (k < len && text[k] === ch) k++;
        const fenceLen = k - j;
        if (fenceLen >= 3) {
          const fenceStart = i;
          let pos = text.indexOf('\n', k);
          if (pos === -1) {
            codeRanges.push([fenceStart, len]);
            break;
          }
          pos += 1;
          while (pos < len) {
            let ls = pos;
            while (ls < len && (text[ls] === ' ' || text[ls] === '\t') && ls - pos < 3) ls++;
            let closeEnd = ls;
            while (closeEnd < len && text[closeEnd] === ch) closeEnd++;
            const nextNl = text.indexOf('\n', pos);
            const lineEnd = nextNl === -1 ? len : nextNl;
            if (closeEnd - ls >= fenceLen && text.slice(closeEnd, lineEnd).trim() === '') {
              pos = nextNl === -1 ? len : nextNl + 1;
              break;
            }
            pos = nextNl === -1 ? len : nextNl + 1;
          }
          codeRanges.push([fenceStart, pos]);
          i = pos;
          lineStart = true;
          continue;
        }
      }
    }

    const c = text[i];
    if (c === '\n') {
      lineStart = true;
      i += 1;
      continue;
    }
    lineStart = false;

    // Skip inline backtick code spans on the same line.
    if (c === '`') {
      let ticks = 1;
      while (i + ticks < len && text[i + ticks] === '`') ticks++;
      const close = text.indexOf('`'.repeat(ticks), i + ticks);
      const nl = text.indexOf('\n', i + ticks);
      if (close !== -1 && (nl === -1 || close < nl)) {
        const end = close + ticks;
        codeRanges.push([i, end]);
        i = end;
        continue;
      }
      i += ticks;
      continue;
    }

    // Markdown link: `[label](https?://...)`, skipping image syntax `![alt](...)`.
    if (c === '[' && (i === 0 || text[i - 1] !== '!') && i >= noCloseBracketUntil) {
      let depth = 1;
      let j = i + 1;
      let badLabel = false;
      let sawCloseBracket = false;
      while (j < len && depth > 0) {
        const lc = text[j];
        if (lc === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (lc === '\n' && text[j + 1] === '\n') {
          badLabel = true;
          break;
        }
        if (lc === '[') {
          if (depth >= 2) {
            badLabel = true;
            break;
          }
          depth += 1;
        } else if (lc === ']') {
          sawCloseBracket = true;
          depth -= 1;
          if (depth === 0) break;
        }
        j += 1;
      }
      if (!sawCloseBracket && depth > 0) {
        noCloseBracketUntil = j;
      }
      if (!badLabel && depth === 0 && j + 1 < len && text[j + 1] === '(') {
        const label = text.slice(i + 1, j);
        let uStart = j + 2;
        while (uStart < len && (text[uStart] === ' ' || text[uStart] === '\t')) uStart++;
        if (label.trim().length > 0 && /^https?:\/\//i.test(text.slice(uStart, uStart + 8))) {
          if (uStart >= noCloseParenUntil) {
            const nl = text.indexOf('\n', uStart);
            const lineEnd = nl === -1 ? len : nl;
            const firstClose = text.indexOf(')', uStart);
            if (firstClose === -1 || firstClose >= lineEnd) {
              noCloseParenUntil = lineEnd;
            }
          }
          if (uStart < noCloseParenUntil) {
            // No ')' exists on this line; check truncated end-of-string link only on the final link near EOF.
            if (noCloseParenUntil === len && len - uStart <= 8192 && text.indexOf('](', uStart) === -1) {
              const target = text.slice(uStart, len).trim();
              const url = target.split(/\s/)[0] ?? '';
              if (/^https?:\/\//i.test(url) && /\[masked:/i.test(url)) {
                links.push({ start: i, end: len, label, target, url, truncated: true });
                i = len;
                continue;
              }
            }
            i += 1;
            continue;
          }
          let p = uStart;
          const maxP = Math.min(len, uStart + 8192);
          let parenDepth = 0;
          let closedAt = -1;
          while (p < maxP && text[p] !== '\n') {
            const uc = text[p];
            if (uc === '(') {
              parenDepth += 1;
            } else if (uc === ')') {
              if (parenDepth === 0) {
                closedAt = p;
                break;
              }
              parenDepth -= 1;
            }
            p += 1;
          }
          if (closedAt !== -1) {
            const target = text.slice(uStart, closedAt).trim();
            const url = target.split(/\s/)[0] ?? '';
            if (/^https?:\/\//i.test(url)) {
              links.push({ start: i, end: closedAt + 1, label, target, url, truncated: false });
              i = closedAt + 1;
              continue;
            }
          }
        }
      }
    }
    i += 1;
  }

  return { links, codeRanges };
}

const CONTEXT_WINDOW = 24;

/** Normalized non-masked literal slice immediately preceding `pos` on the same line, clipped at any `[masked:` or cut mark. */
function contextBefore(text: string, pos: number): string {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  let slice = text.slice(Math.max(lineStart, pos - CONTEXT_WINDOW * 2), pos);
  const cutAt = slice.lastIndexOf(CUT_MARK);
  if (cutAt !== -1) slice = slice.slice(cutAt + CUT_MARK.length);
  const maskAt = slice.lastIndexOf(MASK_PREFIX);
  if (maskAt !== -1) {
    const close = slice.indexOf(']', maskAt);
    slice = close !== -1 ? slice.slice(close + 1) : '';
  }
  // If another Markdown link or bare URL ends right before this one, clip to after its end.
  const norm = slice.replace(/\s+/g, ' ');
  return norm.length > CONTEXT_WINDOW ? norm.slice(-CONTEXT_WINDOW) : norm;
}

/** Normalized non-masked literal slice immediately following `pos` on the same line, clipped at any `[masked:` or cut mark. */
function contextAfter(text: string, pos: number): string {
  const nl = text.indexOf('\n', pos);
  const lineEnd = nl === -1 ? text.length : nl;
  let slice = text.slice(pos, Math.min(lineEnd, pos + CONTEXT_WINDOW * 2));
  const cutAt = slice.indexOf(CUT_MARK);
  if (cutAt !== -1) slice = slice.slice(0, cutAt);
  const maskAt = slice.indexOf(MASK_PREFIX);
  if (maskAt !== -1) slice = slice.slice(0, maskAt);
  const norm = slice.replace(/\s+/g, ' ');
  return norm.length > CONTEXT_WINDOW ? norm.slice(0, CONTEXT_WINDOW) : norm;
}

interface PositionedCandidate {
  url: string;
  safe: boolean;
  before: string;
  after: string;
}

function contextMatches(maskedBefore: string, maskedAfter: string, candidate: PositionedCandidate): boolean {
  const mb = maskedBefore.trimStart();
  const ma = maskedAfter.trimEnd();
  if (mb && !candidate.before.endsWith(mb)) return false;
  if (ma && !candidate.after.startsWith(ma)) return false;
  return true;
}

/**
 * Replaces `[masked:high-entropy]` inside Markdown link targets and bare http(s) addresses
 * using safe URLs from `wholeText` (the same message or title over this computer's paired T3).
 * Requires exact label match for Markdown links and surrounding text agreement for both Markdown
 * and bare links so an in-place edit never swaps one link's URL onto another.
 */
export function restoreSafeLinksFromText(maskedText: string, wholeText: string): string {
  if (!maskedText.includes(MASK) || !wholeText || !/https?:\/\//i.test(wholeText)) return maskedText;
  const wholeScan = scanMarkdownHttpLinks(wholeText);
  const byLabel = new Map<string, PositionedCandidate[]>();
  const bareCandidates: PositionedCandidate[] = [];
  let totalCandidates = 0;
  let safeCandidates = 0;

  // Keep refused URLs in the candidate pools alongside safe ones so a refused address still competes
  // for the same masked shape and prevents a neighbouring safe link from taking its place.
  for (const link of wholeScan.links) {
    if (totalCandidates >= 400) break;
    if (link.truncated) continue;
    const url = withoutEndMarks(link.url);
    const safe = isSafeRestorableUrl(url);
    totalCandidates++;
    if (safe) safeCandidates++;
    const list = byLabel.get(link.label) ?? [];
    list.push({
      url,
      safe,
      before: contextBefore(wholeText, link.start),
      after: contextAfter(wholeText, link.end),
    });
    byLabel.set(link.label, list);
  }

  // Collect bare http(s) URLs outside code blocks and Markdown link spans.
  const wholeSkipped: [number, number][] = [
    ...wholeScan.codeRanges,
    ...wholeScan.links.map((l): [number, number] => [l.start, l.end]),
  ].sort((a, b) => a[0] - b[0]);
  const addBareInSegment = (segStart: number, segEnd: number) => {
    const seg = wholeText.slice(segStart, segEnd);
    const re = new RegExp(HTTP_LINK.source, 'gi');
    let m: RegExpExecArray | null;
    while ((m = re.exec(seg)) !== null) {
      if (totalCandidates >= 400) return;
      const raw = m[0];
      const url = withoutEndMarks(raw);
      const safe = isSafeRestorableUrl(url);
      totalCandidates++;
      if (safe) safeCandidates++;
      const absStart = segStart + m.index;
      const absEnd = absStart + url.length;
      bareCandidates.push({
        url,
        safe,
        before: contextBefore(wholeText, absStart),
        after: contextAfter(wholeText, absEnd),
      });
    }
  };
  let wCur = 0;
  for (const [s, e] of wholeSkipped) {
    if (s > wCur) addBareInSegment(wCur, s);
    wCur = Math.max(wCur, e);
  }
  if (wCur < wholeText.length) addBareInSegment(wCur, wholeText.length);

  if (safeCandidates === 0) return maskedText;

  const uniqueMatch = (
    maskedUrl: string,
    maskedBefore: string,
    maskedAfter: string,
    pool: readonly PositionedCandidate[]
  ): string | null => {
    let hit: PositionedCandidate | null = null;
    for (const candidate of pool) {
      if (!matchesMaskedHttpShape(maskedUrl, candidate.url, !candidate.safe)) continue;
      if (!contextMatches(maskedBefore, maskedAfter, candidate)) continue;
      if (hit !== null && hit.url !== candidate.url) return null;
      hit = candidate;
    }
    return hit?.safe ? hit.url : null;
  };

  const scan = scanMarkdownHttpLinks(maskedText);
  const skipped: [number, number][] = [
    ...scan.codeRanges,
    ...scan.links.map((l): [number, number] => [l.start, l.end]),
  ].sort((a, b) => a[0] - b[0]);

  const replaceBareInSegment = (segStart: number, segEnd: number): string => {
    const segment = maskedText.slice(segStart, segEnd);
    if (!segment.includes(MASK) || bareCandidates.length === 0) return segment;
    const re = new RegExp(HTTP_LINK.source, 'gi');
    let out = '';
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(segment)) !== null) {
      const raw = m[0];
      out += segment.slice(last, m.index);
      last = m.index + raw.length;
      if (!raw.includes(MASK) || raw.length > 8192) {
        out += raw;
        continue;
      }
      const url = withoutEndMarks(raw);
      const absStart = segStart + m.index;
      const absEnd = absStart + url.length;
      const hit = uniqueMatch(url, contextBefore(maskedText, absStart), contextAfter(maskedText, absEnd), bareCandidates);
      out += hit ? hit + raw.slice(url.length) : raw;
    }
    return out + segment.slice(last);
  };

  const parts: string[] = [];
  let cursor = 0;
  let linkIdx = 0;
  let skipIdx = 0;
  while (cursor < maskedText.length) {
    const nextSkip = skipIdx < skipped.length ? skipped[skipIdx] : null;
    if (!nextSkip) {
      parts.push(replaceBareInSegment(cursor, maskedText.length));
      break;
    }
    if (nextSkip[0] > cursor) {
      parts.push(replaceBareInSegment(cursor, nextSkip[0]));
    }
    const mdLink = linkIdx < scan.links.length && scan.links[linkIdx].start === nextSkip[0] ? scan.links[linkIdx] : null;
    if (mdLink) {
      linkIdx += 1;
      if (!mdLink.truncated && mdLink.url.includes(MASK)) {
        // Require the same Markdown label and matching surrounding text; never fall back to unrelated URLs.
        const labelPool = byLabel.get(mdLink.label);
        const hit = labelPool
          ? uniqueMatch(mdLink.url, contextBefore(maskedText, mdLink.start), contextAfter(maskedText, mdLink.end), labelPool)
          : null;
        if (hit) {
          const rest = mdLink.target.slice(mdLink.url.length);
          parts.push(`[${mdLink.label}](${hit}${rest})`);
        } else {
          parts.push(maskedText.slice(mdLink.start, mdLink.end));
        }
      } else {
        parts.push(maskedText.slice(mdLink.start, mdLink.end));
      }
    } else {
      parts.push(maskedText.slice(nextSkip[0], nextSkip[1]));
    }
    cursor = Math.max(cursor, nextSkip[1]);
    skipIdx += 1;
  }
  return parts.join('');
}

/**
 * Replaces Markdown links whose http(s) destination still contains `[masked:...]` with their
 * link words alone (or `<words> (link missing)` when `markMissing` is set for outbound drafts),
 * outside code blocks. Bare masked addresses and non-link masks stay untouched.
 */
export function stripMaskedMarkdownLinks(text: string, opts?: { markMissing?: boolean }): string {
  if (!hasMaskedLink(text)) return text;
  const { links } = scanMarkdownHttpLinks(text);
  const maskedLinks = links.filter((l) => l.url.includes(MASK_PREFIX));
  if (maskedLinks.length === 0) return text;
  const parts: string[] = [];
  let cursor = 0;
  for (const link of maskedLinks) {
    if (link.start > cursor) parts.push(text.slice(cursor, link.start));
    parts.push(opts?.markMissing ? `${link.label} (link missing)` : link.label);
    cursor = link.end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.join('');
}

/** Restores safe masked links when `wholeText` is available, then drops remaining broken Markdown links to their words. */
export function cleanMaskedText(text: string, wholeText?: string | null): string {
  if (!hasMaskedLink(text)) return text;
  const restored = wholeText ? restoreSafeLinksFromText(text, wholeText) : text;
  return stripMaskedMarkdownLinks(restored);
}

/**
 * True when `shown` matches `raw` directly, or matches `raw` after safe masked-link restoration and/or
 * stripping broken Markdown link targets to their label words. Rejects any edit to the non-link text
 * and any unsafe/secret URL.
 */
export function matchesCleanedMaskedText(raw: string | null | undefined, shown: string | null | undefined): boolean {
  const a = (raw ?? '').trim();
  const b = (shown ?? '').trim();
  if (a === b) return true;
  if (!hasMaskedLink(a)) return false;
  return b === stripMaskedMarkdownLinks(a).trim() || b === cleanMaskedText(a, b).trim();
}

/** What a plan read of an item. Its answers go to the agent with the words of a link alone, so what they say and name is without its address in any case. */
function cleanReading(reading: AskItem, wholeBody?: string | null): AskItem {
  if (!hasMaskedLink(JSON.stringify(reading))) return reading;
  const { about, quote, wrote, default: own, brings } = reading;
  const shown = (text: string) => cleanMaskedText(text, wholeBody);
  return {
    ...reading, about: shown(about), quote: stripMaskedMarkdownLinks(quote), ...(wrote && { wrote: shown(wrote) }),
    default: own && { ...own, does: shown(own.does), says: stripMaskedMarkdownLinks(own.says) },
    brings: brings.map((one) => ({ ...one, text: shown(one.text) })),
  };
}

/**
 * Cleans masked links across a card's display fields for the browser without mutating stored source text.
 * Preserves the raw item hashes (`sourceHash`), body hash (`sourceTextHash`), and draft body hash
 * (`sourceDraftBodyHash`) so answering, replying and confirming still validate against raw source data.
 */
export function cleanMaskedCard<
  T extends Pick<InboxCard, 'kind' | 'title' | 'threadTitle' | 'sender' | 'summary' | 'body' | 'recommendedDefault' | 'items' | 'metadata' | 'askReading'>
>(card: T, wholeTitle?: string | null, wholeBody?: string | null): T {
  const cleanItem = (item: NeedsOperatorItem): NeedsOperatorItem => {
    const ask = cleanMaskedText(item.ask, wholeBody);
    const context = item.context ? cleanMaskedText(item.context, wholeBody) : item.context;
    const beside = item.beside ? cleanMaskedText(item.beside, wholeBody) : item.beside;
    const defaultAction = cleanMaskedText(item.defaultAction, wholeBody);
    const defaultNote = item.defaultNote ? cleanMaskedText(item.defaultNote, wholeBody) : item.defaultNote;
    const reading = item.reading && cleanReading(item.reading, wholeBody);
    if (
      ask === item.ask &&
      context === item.context &&
      beside === item.beside &&
      defaultAction === item.defaultAction &&
      defaultNote === item.defaultNote &&
      reading === item.reading
    ) {
      return item;
    }
    return { ...item, ask, context, beside, defaultAction, defaultNote, ...(reading && { reading }) };
  };

  const titleWhole = [wholeTitle, wholeBody].filter(Boolean).join('\n') || null;
  const title = cleanMaskedText(card.title, titleWhole);
  // The headline of a card that was read. It can be the words of the agent.
  const headline = card.askReading && cleanMaskedText(card.askReading.title, titleWhole);
  const threadTitle = card.threadTitle ? cleanMaskedText(card.threadTitle, wholeTitle) : card.threadTitle;
  const sender = card.sender ? cleanMaskedText(card.sender, wholeTitle) : card.sender;
  const summary = cleanMaskedText(card.summary, wholeBody);
  const body = cleanMaskedText(card.body, wholeBody);
  const recommendedDefault = card.recommendedDefault ? cleanMaskedText(card.recommendedDefault, wholeBody) : card.recommendedDefault;
  let itemsChanged = false;
  const cleanedItems = card.items.map((item) => {
    const next = cleanItem(item);
    if (next !== item) itemsChanged = true;
    return next;
  });
  // By its words also where a plan gave it those, since the next reading can have others for the same item.
  const items = itemsChanged
    ? cleanedItems.map((item, idx) => ({ ...item, sourceHash: item.sourceHash ?? hashDecisionItem({ ...card.items[idx], mark: undefined }) }))
    : card.items;

  let metadata = card.metadata;
  let metadataChanged = false;
  if (body !== card.body && typeof metadata.sourceTextHash !== 'string') {
    metadata = { ...metadata, sourceTextHash: askTextHash(card) };
    metadataChanged = true;
  }
  if (typeof metadata.draftBody === 'string' && hasMaskedLink(metadata.draftBody)) {
    const rawDraftBody = metadata.draftBody;
    const nextDraftBody = cleanMaskedText(rawDraftBody, wholeBody);
    if (nextDraftBody !== rawDraftBody) {
      metadata = {
        ...metadata,
        draftBody: nextDraftBody,
        ...(typeof metadata.sourceDraftBodyHash !== 'string' ? { sourceDraftBodyHash: sha256Hex(rawDraftBody) } : {}),
      };
      metadataChanged = true;
    }
  }
  if (Array.isArray(metadata.drafts)) {
    let draftsChanged = false;
    const nextDrafts = metadata.drafts.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const rec = entry as Record<string, unknown>;
      if (typeof rec.body === 'string' && hasMaskedLink(rec.body)) {
        const nextBody = cleanMaskedText(rec.body, wholeBody);
        if (nextBody !== rec.body) {
          draftsChanged = true;
          return { ...rec, body: nextBody };
        }
      }
      return entry;
    });
    if (draftsChanged) {
      metadata = { ...metadata, drafts: nextDrafts };
      metadataChanged = true;
    }
  }

  if (
    title === card.title &&
    headline === card.askReading?.title &&
    threadTitle === card.threadTitle &&
    sender === card.sender &&
    summary === card.summary &&
    body === card.body &&
    recommendedDefault === card.recommendedDefault &&
    !itemsChanged &&
    !metadataChanged
  ) {
    return card;
  }
  return {
    ...card,
    title,
    threadTitle,
    sender,
    summary,
    body,
    recommendedDefault,
    items,
    metadata: metadataChanged ? metadata : card.metadata,
    ...(card.askReading && { askReading: { ...card.askReading, title: headline! } }),
  };
}

/**
 * Cleans masked links in a local Comms draft for display while preserving `sourceBodyHash` of the raw `fullText`.
 * When any masked link in `fullText` cannot be safely restored, marks it explicitly as `(link missing)` and
 * sets `missingLinks: true` so the composer holds Copy as it does for a cut draft.
 */
export function cleanMaskedCommsItem(item: CommsItem, wholeBody?: string | null): CommsItem {
  if (!hasMaskedLink(item.fullText) && !hasMaskedLink(item.preview) && !hasMaskedLink(item.subject)) return item;
  const restoredFull = hasMaskedLink(item.fullText) && wholeBody
    ? restoreSafeLinksFromText(item.fullText, wholeBody)
    : item.fullText;
  const missingLinks = hasMaskedLink(restoredFull);
  const fullText = missingLinks
    ? stripMaskedMarkdownLinks(restoredFull, { markMissing: true })
    : restoredFull;
  const preview = cleanMaskedText(item.preview, wholeBody);
  const subject = cleanMaskedText(item.subject, wholeBody);
  if (fullText === item.fullText && preview === item.preview && subject === item.subject && !missingLinks) return item;
  return {
    ...item,
    subject,
    preview,
    fullText,
    ...(fullText !== item.fullText && !item.sourceBodyHash ? { sourceBodyHash: sha256Hex(item.fullText) } : {}),
    ...(missingLinks ? { missingLinks: true } : {}),
  };
}

/** Keep only what a page could show. A new message version, even under the same ID, starts over. */
type LinkAnswer = { text: string; again: number; news?: string; failed: boolean; expires: NodeJS.Timeout };
const keptLinks = new WeakMap<RuntimeConfig, Map<string, LinkAnswer>>();

function remember(kept: Map<string, LinkAnswer>, key: string, answer: Omit<LinkAnswer, 'expires'>) {
  clearTimeout(kept.get(key)?.expires);
  kept.delete(key);
  if (kept.size >= 320) {
    const oldest = kept.keys().next().value!;
    clearTimeout(kept.get(oldest)?.expires);
    kept.delete(oldest);
  }
  const expires = setTimeout(() => kept.delete(key), 10 * 60_000).unref();
  kept.set(key, { ...answer, expires });
}

export async function restoreTimelineLinks(
  config: RuntimeConfig, threadId: string, messages: ThreadMessageItem[], missing?: (retryAt?: number) => void, localLinks?: LocalLinkSource,
  mode: 'page' | 'single' = 'page'
): Promise<ThreadMessageItem[]> {
  const merged = messages.map(({ runId: _runId, ...message }) => message);
  const targets = messages.flatMap((m, i) => m.role === 'assistant' && hasMaskedLink(m.text) && m.text.includes(MASK) ? [i] : []);
  const title = targets.length && isValidThreadId(threadId) && !WORKER_ID.test(threadId)
    ? await linkTitle(config, threadId, missing) : null;
  if (title !== null) {
    // A single message, including a reply target, always gets a fresh lookup.
    const kept = (mode === 'page' && keptLinks.get(config)) || new Map<string, LinkAnswer>();
    if (mode === 'page') keptLinks.set(config, kept);
    // Check the history title above and the paired list below even for a hit. Never store raw answers from T3.
    const restore = async (source: string, needs: (text: string) => boolean,
      read: (indices: number[], failed: () => void) => Promise<string[]>, news?: string) => {
      const began = performance.now();
      const due = new Map<number, string>();
      for (const i of targets) {
        const { id, runId, createdAt, finishedAt, text } = messages[i];
        if (!needs(merged[i].text)) continue;
        const key = sha256Hex(JSON.stringify([config.t3EnvironmentId, threadId, title, id, runId, createdAt, finishedAt, text, source, merged[i].text]));
        const last = kept.get(key);
        if (last && (began < last.again || (news && last.news === news))) {
          last.expires.refresh();
          merged[i].text = last.text;
          if (last.failed) missing?.(last.again);
        } else due.set(i, key);
      }
      if (!due.size) return;
      const indices = [...due.keys()];
      let failed = false;
      const results = await read(indices, () => { failed = true; });
      const again = began + Math.max(30_000, 10 * (performance.now() - began));
      indices.forEach((i, j) => {
        const text = results[j];
        merged[i].text = text;
        const unresolved = needs(text);
        // Only a completed search can rule out a match until the thread changes.
        if (failed && unresolved) missing?.(again);
        if (mode === 'page') remember(kept, due.get(i)!, {
          text, news: failed ? undefined : news, again: unresolved ? again : Infinity, failed: failed && unresolved,
        });
      });
    };
    await restore('command', maskedQuery, (indices, failed) => restoreQueries(config, threadId,
      indices.map((i) => messages[i].text), indices.map((i) => messages[i].runId), failed));
    const pairedTitle = localLinks?.threadTitle(threadId);
    if (localLinks && pairedTitle != null) {
      await restore('paired/' + pairedTitle, maskedPath, async (indices, failed) => {
        const { texts, timedOut } = await localLinks.messageTexts(threadId, indices.map((i) => messages[i].id), 3_000);
        if (timedOut) failed();
        return indices.map((i) => {
          const whole = texts.get(messages[i].id);
          return whole ? restoreSafeLinksFromText(merged[i].text, whole) : merged[i].text;
        });
      }, localLinks.news?.(threadId));
    }
  }

  return merged.map((message) => {
    const cleaned = stripMaskedMarkdownLinks(message.text);
    return cleaned === message.text ? message : { ...message, text: cleaned };
  });
}
