import { getT3ThreadMessages, isValidThreadId } from '../actions/t3-dispatch.js';
import { isExcludedThreadTitle, isMetaThreadTitle } from '../config.js';
import { hide } from '../t3-host/types.js';
import type { InboxCard, NeedsOperatorItem, RuntimeConfig, ThreadMessageItem } from '../types.js';
import { runT3Sql, TOP_THREAD_SQL } from './t3.js';

const MASK = '[masked:high-entropy]';
const MASK_PREFIX = '[masked:';
const HTTPS_LINK = /https:\/\/(?:\[masked:[a-z-]+\]|[^\s<>"'`()[\]\\])+/gi;
const HTTP_LINK = /https?:\/\/(?:\[masked:[a-z-]+\]|[^\s<>"'`()[\]\\])+/gi;
const SECRET_PARAM = /token|secret|password|passwd|pwd|signature|credential|verifier|api[_-]?key|private[_-]?key|authorization|^auth(?:[_-]|$)|^key$|^sig$|^jwt$|^bearer$|^code$|^session(?:_?id)?$|^hmac$|^hash$|^otp$|^pin$|^passcode$|^ticket$/i;
const SENSITIVE_PATH = /(?:^|\/)(?:api\/)?webhooks?(?:\/|$)|(?:^|\/)(?:reset[-_]?password|magic[-_]?link|one[-_]?time|pair(?:ing)?|sso[-_]?callback|oauth[-_]?callback)(?:\/|$)/i;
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

/** One bounded read for all masked URLs on this page. Never return a raw CLI message or error. Calls `missing` when T3 could not be asked. */
export async function restoreThreadLinks(
  config: RuntimeConfig, threadId: string, texts: string[], runIds: (string | null | undefined)[] = [], missing?: () => void
): Promise<string[]> {
  if (!isValidThreadId(threadId) || WORKER_ID.test(threadId) ||
      !texts.some((text) => text.includes(MASK) && linksIn(text).some((url) => url.includes(MASK)))) {
    return texts;
  }
  const eligible = await runT3Sql<{ title: string }>(config, `SELECT title
    FROM orchestration_v2_projection_threads t
    WHERE thread_id = '${threadId}' AND archived_at IS NULL AND deleted_at IS NULL
      AND ${TOP_THREAD_SQL} LIMIT 1`);
  if (eligible.error) missing?.();
  const title = eligible.rows[0]?.title;
  if (eligible.error || typeof title !== 'string' || !eligibleThread(config, threadId, title)) return texts;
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
  /** Whole thread title from T3's live list, or null when unpaired or unknown. */
  threadTitle(threadId: string): string | null;
  /** Whole text of a message only if already held in memory (sync, never blocks). */
  cachedMessageText?(threadId: string, messageId: string): string | null;
  /** Whole text of a message over T3's paired connection, or null when unavailable. */
  messageText(threadId: string, messageId: string): Promise<string | null>;
}

/** Fast check for whether text may contain a masked http(s) link. */
export function hasMaskedLink(text: string | null | undefined): boolean {
  return typeof text === 'string' && text.includes(MASK_PREFIX) && /https?:\/\//i.test(text);
}

/**
 * Whether an http(s) URL from this computer's paired T3 is safe to restore in place of a
 * `[masked:high-entropy]` segment. Refuses credentials, secret query/fragment parameters,
 * known token patterns anywhere in the URL, and incoming webhook endpoints.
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
  if (SENSITIVE_PATH.test(url.pathname) || (url.hostname === 'hooks.slack.com' && url.pathname.startsWith('/services/'))) {
    return false;
  }
  const hasSecretParam = (params: string): boolean => {
    if (!params) return false;
    for (const key of new URLSearchParams(params).keys()) {
      if (SECRET_PARAM.test(key)) return true;
    }
    return false;
  };
  if (hasSecretParam(url.search.slice(1))) return false;
  const hash = url.hash.slice(1);
  if (hash) {
    const hashParams = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : hash;
    if (hash.includes('=') && hasSecretParam(hashParams)) return false;
  }
  // `hide()` skips scanning inside `https?://` URLs; check raw and percent-decoded bodies for known secret tokens.
  const body = raw.replace(/^https?:\/\//i, '');
  if (hide(body) !== body) return false;
  try {
    const decoded = decodeURIComponent(body);
    if (decoded !== body && hide(decoded) !== decoded) return false;
  } catch {
    // malformed percent escape is harmless for non-token check
  }
  return true;
}

/**
 * Matches a masked http(s) URL containing only `[masked:high-entropy]` placeholders against
 * a safe unmasked candidate URL. Refuses any other `[masked:...]` kind (such as `[masked:token]`).
 */
function matchesMaskedHttpUrl(masked: string, candidate: string): boolean {
  if (!masked.includes(MASK) || /\[masked:(?!high-entropy\])/.test(masked)) return false;
  if (!isSafeRestorableUrl(candidate)) return false;
  const parts = masked.split(MASK);
  if (parts.length < 2 || parts.length > 10) return false;
  if (!candidate.startsWith(parts[0]) || !candidate.endsWith(parts[parts.length - 1])) return false;
  let pos = parts[0].length;
  const end = candidate.length - parts[parts.length - 1].length;
  if (pos > end) return false;
  for (let i = 1; i < parts.length - 1; i++) {
    const lit = parts[i];
    const next = lit ? candidate.indexOf(lit, pos + 1) : pos + 1;
    if (next === -1 || next + lit.length > end) return false;
    const gap = candidate.slice(pos, next);
    if (!gap || gap.length > 1024 || /[\s<>"'`\\]/.test(gap)) return false;
    pos = next + lit.length;
  }
  const lastGap = candidate.slice(pos, end);
  return lastGap.length > 0 && lastGap.length <= 1024 && !/[\s<>"'`\\]/.test(lastGap);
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
    if (c === '[' && (i === 0 || text[i - 1] !== '!')) {
      let depth = 1;
      let j = i + 1;
      let badLabel = false;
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
          depth -= 1;
          if (depth === 0) break;
        }
        j += 1;
      }
      if (!badLabel && depth === 0 && j + 1 < len && text[j + 1] === '(') {
        const label = text.slice(i + 1, j);
        let uStart = j + 2;
        while (uStart < len && (text[uStart] === ' ' || text[uStart] === '\t')) uStart++;
        if (label.trim().length > 0 && /^https?:\/\//i.test(text.slice(uStart, uStart + 8))) {
          let p = uStart;
          let parenDepth = 0;
          let closedAt = -1;
          while (p < len && text[p] !== '\n') {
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
          } else if (p === len) {
            // Unclosed link at the very end of a truncated string (e.g. a 90-char card title cut inside `[masked:...`).
            const target = text.slice(uStart, len).trim();
            const url = target.split(/\s/)[0] ?? '';
            if (/^https?:\/\//i.test(url) && /\[masked:/i.test(url)) {
              links.push({ start: i, end: len, label, target, url, truncated: true });
              i = len;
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

/**
 * Replaces `[masked:high-entropy]` inside Markdown link targets and bare http(s) addresses
 * using safe URLs from `wholeText` (the same message or title over this computer's paired T3).
 * Never copies prose, non-URL text, or URLs containing tokens/secrets.
 */
export function restoreSafeLinksFromText(maskedText: string, wholeText: string): string {
  if (!maskedText.includes(MASK) || !wholeText || !/https?:\/\//i.test(wholeText)) return maskedText;
  const wholeScan = scanMarkdownHttpLinks(wholeText);
  const byLabel = new Map<string, Set<string>>();
  const allSafe = new Set<string>();
  const addSafe = (raw: string, label?: string) => {
    if (allSafe.size >= 200) return;
    const url = withoutEndMarks(raw);
    if (!isSafeRestorableUrl(url)) return;
    allSafe.add(url);
    if (label !== undefined) {
      const set = byLabel.get(label) ?? new Set<string>();
      set.add(url);
      byLabel.set(label, set);
    }
  };
  for (const link of wholeScan.links) {
    if (!link.truncated) addSafe(link.url, link.label);
  }
  for (const raw of wholeText.match(HTTP_LINK) ?? []) {
    addSafe(raw);
  }
  if (allSafe.size === 0) return maskedText;

  const uniqueMatch = (maskedUrl: string, pool: Iterable<string>): string | null => {
    let hit: string | null = null;
    for (const candidate of pool) {
      if (!matchesMaskedHttpUrl(maskedUrl, candidate)) continue;
      if (hit !== null && hit !== candidate) return null;
      hit = candidate;
    }
    return hit;
  };

  const scan = scanMarkdownHttpLinks(maskedText);
  const skipped: [number, number][] = [
    ...scan.codeRanges,
    ...scan.links.map((l): [number, number] => [l.start, l.end]),
  ].sort((a, b) => a[0] - b[0]);

  const replaceBareInSegment = (segment: string): string => {
    if (!segment.includes(MASK)) return segment;
    return segment.replace(HTTP_LINK, (raw) => {
      if (!raw.includes(MASK) || raw.length > 8192) return raw;
      const url = withoutEndMarks(raw);
      const hit = uniqueMatch(url, allSafe);
      return hit ? hit + raw.slice(url.length) : raw;
    });
  };

  const parts: string[] = [];
  let cursor = 0;
  let linkIdx = 0;
  let skipIdx = 0;
  while (cursor < maskedText.length) {
    const nextSkip = skipIdx < skipped.length ? skipped[skipIdx] : null;
    if (!nextSkip) {
      parts.push(replaceBareInSegment(maskedText.slice(cursor)));
      break;
    }
    if (nextSkip[0] > cursor) {
      parts.push(replaceBareInSegment(maskedText.slice(cursor, nextSkip[0])));
    }
    const mdLink = linkIdx < scan.links.length && scan.links[linkIdx].start === nextSkip[0] ? scan.links[linkIdx] : null;
    if (mdLink) {
      linkIdx += 1;
      if (!mdLink.truncated && mdLink.url.includes(MASK)) {
        const labelPool = byLabel.get(mdLink.label);
        const hit = (labelPool ? uniqueMatch(mdLink.url, labelPool) : null) ?? uniqueMatch(mdLink.url, allSafe);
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
 * link words alone, outside code blocks. Bare masked addresses and non-link masks stay untouched.
 */
export function stripMaskedMarkdownLinks(text: string): string {
  if (!hasMaskedLink(text)) return text;
  const { links } = scanMarkdownHttpLinks(text);
  const maskedLinks = links.filter((l) => l.url.includes(MASK_PREFIX));
  if (maskedLinks.length === 0) return text;
  const parts: string[] = [];
  let cursor = 0;
  for (const link of maskedLinks) {
    if (link.start > cursor) parts.push(text.slice(cursor, link.start));
    parts.push(link.label);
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

/** Cleans masked links across a card's display fields without altering its fingerprint or secret sign-in data. */
export function cleanMaskedCard<
  T extends Pick<InboxCard, 'title' | 'threadTitle' | 'sender' | 'summary' | 'body' | 'recommendedDefault' | 'items' | 'metadata'>
>(card: T, wholeTitle?: string | null, wholeBody?: string | null): T {
  const cleanItem = (item: NeedsOperatorItem): NeedsOperatorItem => {
    const ask = cleanMaskedText(item.ask, wholeBody);
    const context = item.context ? cleanMaskedText(item.context, wholeBody) : item.context;
    const beside = item.beside ? cleanMaskedText(item.beside, wholeBody) : item.beside;
    const defaultAction = cleanMaskedText(item.defaultAction, wholeBody);
    const defaultNote = item.defaultNote ? cleanMaskedText(item.defaultNote, wholeBody) : item.defaultNote;
    if (
      ask === item.ask &&
      context === item.context &&
      beside === item.beside &&
      defaultAction === item.defaultAction &&
      defaultNote === item.defaultNote
    ) {
      return item;
    }
    return { ...item, ask, context, beside, defaultAction, defaultNote };
  };

  const titleWhole = [wholeTitle, wholeBody].filter(Boolean).join('\n') || null;
  const title = cleanMaskedText(card.title, titleWhole);
  const threadTitle = card.threadTitle ? cleanMaskedText(card.threadTitle, wholeTitle) : card.threadTitle;
  const sender = card.sender ? cleanMaskedText(card.sender, wholeTitle) : card.sender;
  const summary = cleanMaskedText(card.summary, wholeBody);
  const body = cleanMaskedText(card.body, wholeBody);
  const recommendedDefault = card.recommendedDefault ? cleanMaskedText(card.recommendedDefault, wholeBody) : card.recommendedDefault;
  let itemsChanged = false;
  const items = card.items.map((item) => {
    const next = cleanItem(item);
    if (next !== item) itemsChanged = true;
    return next;
  });

  let metadata = card.metadata;
  let metadataChanged = false;
  if (typeof metadata.draftBody === 'string' && hasMaskedLink(metadata.draftBody)) {
    const nextDraftBody = cleanMaskedText(metadata.draftBody, wholeBody);
    if (nextDraftBody !== metadata.draftBody) {
      metadata = { ...metadata, draftBody: nextDraftBody };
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
    items: itemsChanged ? items : card.items,
    metadata: metadataChanged ? metadata : card.metadata,
  };
}

export async function restoreTimelineLinks(
  config: RuntimeConfig, threadId: string, messages: ThreadMessageItem[], missing?: () => void, localLinks?: LocalLinkSource
): Promise<ThreadMessageItem[]> {
  const cliTexts = await restoreThreadLinks(
    config, threadId, messages.map((m) => m.role === 'assistant' ? m.text : ''), messages.map((m) => m.runId), missing
  );
  const merged = messages.map(({ runId: _runId, ...message }, index) =>
    message.role === 'assistant' ? { ...message, text: cliTexts[index] } : message);

  if (localLinks) {
    const targets = merged
      .map((m, index) => ({ m, index }))
      .filter(({ m }) => hasMaskedLink(m.text) && m.text.includes(MASK));
    for (let i = 0; i < targets.length; i += 3) {
      await Promise.all(targets.slice(i, i + 3).map(async ({ m, index }) => {
        const whole = await localLinks.messageText(threadId, m.id);
        if (whole) {
          const next = restoreSafeLinksFromText(m.text, whole);
          if (next !== m.text) merged[index] = { ...m, text: next };
        } else if (localLinks.paired?.()) {
          missing?.();
        }
      }));
    }
  }

  return merged.map((message) => {
    const cleaned = stripMaskedMarkdownLinks(message.text);
    return cleaned === message.text ? message : { ...message, text: cleaned };
  });
}
