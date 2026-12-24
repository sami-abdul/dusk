import { getT3ThreadMessages, isValidThreadId } from '../actions/t3-dispatch.js';
import { isExcludedThreadTitle, isMetaThreadTitle } from '../config.js';
import type { RuntimeConfig, ThreadMessageItem } from '../types.js';
import { runT3Sql } from './t3.js';

const MASK = '[masked:high-entropy]';
const HTTPS_LINK = /https:\/\/(?:\[masked:[a-z-]+\]|[^\s<>"'`()[\]\\])+/gi;
const PUBLIC_FIELDS = new Set([
  'client_id', 'response_type', 'redirect_uri', 'state', 'scope', 'scopes', 'code_challenge',
  'code_challenge_method', 'nonce', 'prompt', 'access_type', 'response_mode',
  'audience', 'resource', 'include_granted_scopes', 'user_code',
]);
const RESTORABLE = new Set(['client_id', 'code_challenge', 'nonce', 'state', 'user_code']);
const DEVICE_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const NON_USER_ID = /^thread:(?:project|delegated-task|subagent):/i;

export function eligibleThread(config: RuntimeConfig, id: string, title: string): boolean {
  return isValidThreadId(id) && !NON_USER_ID.test(id) &&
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
  if (!isValidThreadId(threadId) || NON_USER_ID.test(threadId) ||
      !texts.some((text) => text.includes(MASK) && linksIn(text).some((url) => url.includes(MASK)))) {
    return texts;
  }
  const eligible = await runT3Sql<{ title: string }>(config, `SELECT title
    FROM orchestration_v2_projection_threads
    WHERE thread_id = '${threadId}' AND archived_at IS NULL AND deleted_at IS NULL
      AND json_extract(payload_json, '$.createdBy') = 'user'
      AND json_extract(payload_json, '$.parentThreadId') IS NULL
      AND json_extract(payload_json, '$.lineage.parentThreadId') IS NULL LIMIT 1`);
  if (eligible.error) missing?.();
  const title = eligible.rows[0]?.title;
  if (eligible.error || typeof title !== 'string' || !eligibleThread(config, threadId, title)) return texts;
  const response = await getT3ThreadMessages(config, threadId, 50);
  if (!response.ok) {
    missing?.();
    return texts;
  }
  const data = response.data as {
    thread?: { threadId?: string; title?: string; createdBy?: string; archived?: boolean; parentThreadId?: string };
    messages?: { role?: string; text?: unknown; runId?: string | null }[];
  } | null;
  const thread = data?.thread;
  if (!thread || thread.threadId !== threadId || thread.createdBy !== 'user' || thread.archived !== false ||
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

export async function restoreTimelineLinks(
  config: RuntimeConfig, threadId: string, messages: ThreadMessageItem[], missing?: () => void
): Promise<ThreadMessageItem[]> {
  const texts = await restoreThreadLinks(
    config, threadId, messages.map((m) => m.role === 'assistant' ? m.text : ''), messages.map((m) => m.runId), missing
  );
  return messages.map(({ runId: _runId, ...message }, index) =>
    message.role === 'assistant' ? { ...message, text: texts[index] } : message);
}
