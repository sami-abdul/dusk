import type { Store } from '../db.js';
import type { CardStateSnapshot, InboxCard } from '../types.js';
import { allItems, asksOf } from '../asks/laid.js';
import { asksInPassing } from '../collectors/reports.js';
import { classifyDefaultAction, tellUnread } from '../collectors/t3.js';
import { keeping, withoutLongBlanks } from '../long-texts.js';
import { extractDecisionProgress, hashDecisionItem } from './decisions.js';

type Candidate = Omit<InboxCard, 'id' | 'updatedAt'>;
type Reason = NonNullable<InboxCard['resolutionReason']>;
export type PullRequestState = { repository: string; number: number; state: string; title?: string };

export function trackedPullRequests(raw: unknown): PullRequestState[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((pr) => {
    if (!pr || typeof pr.repository !== 'string' || !Number.isSafeInteger(pr.number) || pr.number <= 0) return [];
    const title = pr.snapshot?.title ?? pr.title;
    return [{ repository: pr.repository.toLowerCase(), number: pr.number,
      ...(typeof title === 'string' && title.trim() ? { title: title.trim() } : {}),
      state: String(pr.snapshot?.state ?? pr.state ?? '').toUpperCase() }];
  });
}

/**
 * What a card asks, also what only a plan found. One without a list of items asks what its summary says, and where a plan found just that
 * it says so in those words, like a card of the same ask that nobody has read.
 */
export function asks(card: Candidate): string[] {
  const items = allItems(card);
  if (!items.length) return [card.summary];
  const own = card.items.length ? null : hashDecisionItem(asksOf(card)[0]);
  return items.map(({ ask, mark }) => (own && mark === own ? card.summary : ask));
}

const PR_DEADLINE_TZ = '(?:pkt|utc|gmt|est|edt|pst|pdt|cst|cdt|bst|ist|cet|cest)';
const PR_DEADLINE_WEEKDAY =
  '(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)';
const PR_DEADLINE_MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const PR_DEADLINE_DAY = `(?:today|tomorrow|tonight|eod|eow|end\\s+of\\s+(?:the\\s+)?(?:day|week|business)|noon|midnight|(?:(?:this|next)\\s+)?${PR_DEADLINE_WEEKDAY}|(?:this|next)\\s+week)`;
const PR_DEADLINE_PART = '(?:morning|afternoon|evening|night|noon|midnight|eod|end\\s+of\\s+day)';
const PR_DEADLINE_TIME = `(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)|\\d{1,2}:\\d{2}|\\d{1,2}\\s*${PR_DEADLINE_TZ})(?:\\s*${PR_DEADLINE_TZ})?`;
const PR_DEADLINE_DATE = `(?:\\d{1,2}(?:st|nd|rd|th)?\\s+${PR_DEADLINE_MONTH}|${PR_DEADLINE_MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{4}-\\d{2}-\\d{2})`;
const PR_DEADLINE_UNIT = `(?:${PR_DEADLINE_TIME}|${PR_DEADLINE_DATE}|${PR_DEADLINE_DAY}(?:\\s+${PR_DEADLINE_PART})?)`;
const PR_DEADLINE_AT_TIME = `(?:${PR_DEADLINE_TIME}|\\d{1,2}(?:\\s*${PR_DEADLINE_TZ})?)`;
const PR_DEADLINE_SUFFIX_RE = new RegExp(
  `\\s*(?:by|before)\\s+${PR_DEADLINE_UNIT}(?:(?:,?\\s+|\\s+on\\s+)${PR_DEADLINE_UNIT}|\\s+at\\s+${PR_DEADLINE_AT_TIME}){0,2}(?:\\s*${PR_DEADLINE_TZ})?\\s*[.!)]*$`,
  'i'
);

function normalizeGithubPrLinks(text: string): string | null {
  let mismatch = false;
  // Normalize Markdown PR links [label](https://github.com/owner/repo/pull/123) only when any
  // repo or #num named in the label agrees with the target URL.
  const afterMd = text.replace(
    /\[([^[\]]{1,500})\]\((https?:\/\/(?:[^\s)\]]|\](?!\())+)\)/gi,
    (full, label: string, url: string) => {
      const gh = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:\/(?:files|commits)?)?(?:[?#][^\s)]*)?$/i);
      if (!gh) {
        mismatch = true;
        return full;
      }
      const repo = gh[1].toLowerCase();
      const num = gh[2];
      const trimmedLabel = label.trim().replace(/\s+/g, ' ');
      const labelGhUrl = trimmedLabel.match(
        /^https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:\/(?:files|commits)?)?(?:[?#][^\s)]*)?$/i
      );
      if (labelGhUrl) {
        if (labelGhUrl[1].toLowerCase() !== repo || labelGhUrl[2] !== num) {
          mismatch = true;
          return full;
        }
        return `${gh[1]}#${num}`;
      }
      const bareRepoOnly = trimmedLabel.match(/^([a-z0-9_.-]+\/[a-z0-9_.-]+)$/i);
      if (bareRepoOnly && bareRepoOnly[1].toLowerCase() !== repo) {
        mismatch = true;
        return full;
      }
      const labelRepos = [
        ...trimmedLabel.matchAll(
          /\b([a-z0-9_.-]+\/[a-z0-9_.-]+)(?=\s*[:,\-(]?\s*(?:pr|pull(?:\s+request)?)?\s*#?\d+\b)/gi
        ),
        ...trimmedLabel.matchAll(
          /\b(?:(?:in|from|on|repo(?:sitory)?)\s+|repo(?:sitory)?\s*:\s*)([a-z0-9_.-]+\/[a-z0-9_.-]+)\b/gi
        ),
      ];
      for (const [, lblRepo] of labelRepos) {
        if (lblRepo.toLowerCase() !== repo) {
          mismatch = true;
          return full;
        }
      }
      const labelRefs = [...label.matchAll(/(?:\b([\w.-]+\/[\w.-]+))?#(\d+)\b/g)];
      for (const [, lblRepo, lblNum] of labelRefs) {
        if (lblNum !== num || (lblRepo && lblRepo.toLowerCase() !== repo)) {
          mismatch = true;
          return full;
        }
      }
      const labelBareNums = [...label.matchAll(/\bpr\s+#?(\d+)\b/gi)];
      for (const [, bareNum] of labelBareNums) {
        if (bareNum !== num) {
          mismatch = true;
          return full;
        }
      }
      return `${gh[1]}#${num}`;
    }
  );
  if (mismatch) return null;
  // Normalize bare GitHub PR URLs; reject any remaining non-GitHub or non-PR URLs.
  const afterBare = afterMd.replace(
    /https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:\/(?:files|commits)?)?(?:[?#][^\s),.;!?]*)?/gi,
    (_m, repo: string, num: string) => `${repo}#${num}`
  );
  if (/https?:\/\//i.test(afterBare)) return null;
  return afterBare;
}

function resolvedPullRequest(card: Candidate, prs: PullRequestState[]): Reason | undefined {
  if (!prs.length || card.kind === 'auth_grant') return;
  let reason: Reason | undefined;
  for (const ask of asks(card)) {
    // Require a review/merge request for the reference itself. Incidental PR mentions are not proof.
    const plain = normalizeGithubPrLinks(withoutLongBlanks(ask.replace(/[*\x60]/g, '')));
    if (plain === null) return;
    const matches = [...plain.matchAll(/(?:\b(?<!\b[\w.-]+?)([\w.-]+\/[\w.-]+))?#(\d+)\b/g)];
    if (matches.length !== 1) return;
    const [ref, repository, number] = matches[0];
    const [before, after] = plain.split(ref);
    // What asks for the review alone is short. A title on GitHub has at most 256 characters.
    if (before.length > 300 || after.length > 600) return;
    const matchesBeforeVerb =
      /\b(?:review|merge|approve)(?:\s+(?:the|this|pr|pull request|changes in|and|then|review|merge|approve))*\s*$/i.test(before);
    const matchesAfterVerb =
      /^\s*(?:needs?|awaits?|for)\s+(?:your\s+)?(?:review|merge|approval)\b/i.test(after);
    if (!matchesBeforeVerb && !matchesAfterVerb) return;
    if (/\b(?:do not|don't|never|after)\b/i.test(before)) return;
    // Reject compound prerequisites before the PR action (e.g. "Get signoff from staff, then merge org/repo#47").
    const beforeResidual = (
      matchesBeforeVerb
        ? before.replace(
            /\b(?:review|merge|approve)(?:\s+(?:the|this|pr|pull request|changes in|and|then|review|merge|approve))*\s*$/i,
            ''
          )
        : before
    )
      .replace(/^(?:\s*(?:please|can you|could you|need(?:s|ed)?(?:\s+you)?\s+to|ready\s+to|the|this|pr|pull\s+request))+/i, '')
      .replace(/^[\s:,-]+|(?<![\s:,-])[\s:,-]+$/g, '')
      .trim();
    if (beforeResidual.length > 0) return;
    // Reject compound asks with remaining actions after the PR reference (e.g. ", publish results",
    // "by 5pm and deploy the site", "before deploying the site"). Strip ONLY a pure time/date deadline.
    const trailingAfter = after
      .replace(/^\s*(?:needs?|awaits?|for)\s+(?:your\s+)?(?:review|merge|approval)\b/i, '')
      .replace(PR_DEADLINE_SUFFIX_RE, '')
      .replace(/(?<![\s.!)])[\s.!)]+$/, '')
      .trim();
    const tracked = prs.filter((pr) => pr.number === Number(number) &&
      (!repository || pr.repository === repository.toLowerCase()));
    if (tracked.length !== 1) return;
    // A plain-text reference may include its exact tracked title. Any other
    // trailing request still needs the operator, even after this PR merges.
    if (trailingAfter && trailingAfter.replace(/^[:\s-]+/, '') !== tracked[0].title) return;
    // Also reject when the full card body includes a separate action line (e.g. publish/deploy/notify)
    // alongside the PR review/merge ask, even if that extra line also mentions the PR reference.
    if (card.items.length <= 1 && card.body) {
      const normalizedAsk = ask.trim().toLowerCase();
      const extraLines = card.body
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => {
          if (!l || /^(?:NEEDS YOU|DONE|RUNNING|FAILED|Needs operator:|Default:)/i.test(l)) return false;
          const stripped = l.replace(/^[-*•\d.)\s]+/, '').trim().toLowerCase();
          return stripped !== normalizedAsk;
        });
      if (
        extraLines.some((l) =>
          /\b(?:publish|deploy|release|send|email|notify|sign-?off|migrate|cutover|announce|post|run|execute|restart|rollback)\b/i.test(l) &&
          !/^(?:background|context|summary|note|rehearsal|tests?)\b/i.test(l)
        )
      ) {
        return;
      }
    }
    const state = tracked[0].state;
    if (state !== 'MERGED' && state !== 'CLOSED') return;
    const next = state === 'MERGED' ? 'pr_merged' : 'pr_closed';
    if (reason && reason !== next) return;
    reason = next;
  }
  return reason;
}

const LOGIN_URL_IDENTITY_PARAMS =
  /^(?:account(?:_?id)?|tenant(?:_?id)?|org|service|provider|login_hint|email|scope|client_id|profile|role|access|permission|permissions|env|environment|region)$/;

const STABLE_LOGIN_SEGMENTS = new Set([
  'prod', 'production', 'live', 'staging', 'stage', 'dev', 'development', 'qa', 'uat',
  'sandbox', 'test', 'testing', 'preview', 'local', 'admin', 'administrator', 'readonly',
  'read-only', 'reader', 'writer', 'editor', 'viewer', 'owner', 'member', 'billing',
  'ops', 'infra', 'root', 'north', 'south', 'east', 'west', 'central', 'eu', 'us', 'uk',
  'ap', 'apac', 'emea', 'latam', 'default', 'primary', 'secondary', 'personal', 'work',
  'team', 'org', 'enterprise', 'sso', 'oauth', 'oidc', 'saml', 'callback', 'device',
]);

function isStableLoginSegment(seg: string): boolean {
  const lower = seg.toLowerCase();
  if (STABLE_LOGIN_SEGMENTS.has(lower)) return true;
  const parts = lower.split(/[-_]+/).filter(Boolean);
  return parts.length > 1 && parts.every((p) => STABLE_LOGIN_SEGMENTS.has(p));
}

function canonicalLoginUrlIdentity(raw: string): string {
  const cleaned = raw.replace(/(?<![.,!?;:)'"`*\]>])[.,!?;:)'"`*\]>]+$/, '');
  try {
    const url = new URL(cleaned);
    const identity = [...url.searchParams]
      .filter(([key]) => LOGIN_URL_IDENTITY_PARAMS.test(key))
      .map(([key, val]) => `${key}=${val}`)
      .sort()
      .join(' ');
    let basePath = url.pathname.replace(/(?<!\/)\/+$/, '');
    const hostLower = url.host.toLowerCase();
    // Strip Tailscale one-time `/a/<token>` auth codes ONLY on tailscale.com hosts so generic
    // account paths like `/a/finance` and `/a/legal` stay distinct.
    if (/(?:^|\.)tailscale\.com$/i.test(hostLower) && /^\/a\/[^/]+$/i.test(basePath)) {
      basePath = '/a';
    } else {
      const m = basePath.match(/^(.*\/(?:device|activate|login|verify|authorize|auth|link))\/([^/]+)$/i);
      if (m && !isStableLoginSegment(m[2])) {
        basePath = m[1];
      }
    }
    return `${hostLower}${basePath}${identity ? ' ' + identity : ''}`.trim();
  } catch {
    return cleaned.toLowerCase();
  }
}

const asksForLogin = keeping((text) =>
  /\b(?:log[ -]?in(?:to)?|sign[ -]?in(?:to)?|re-?auth(?:enticate)?|oauth|sso|device code|auth(?:orize|entication)? link)\b/i.test(text));

// Keep account names, email addresses, profiles, access levels, scopes and service domains.
// Only volatile link material and link-introduction phrasing change on refreshed sign-in asks.
const loginWords = keeping((text) => text.toLowerCase()
  .replace(/\b(?:please|again|still|now)\b/g, ' ')
  .replace(
    /^\s*(?:use|open|visit|follow|click)\s+(?:https?:\/\/[^\s)]+\s+(?:and|to)\s+|(?:(?:the|this|that|your|a|an)\s+)?(?:(?:fresh|refreshed|updated|replacement|new|latest)\s+)?(?:(?:sign[ -]?in|log[ -]?in|login|auth(?:orize|entication)?|oauth|sso|device)\s+)?\b(?:link|url|page)\s+(?:and\s+|to\s+)?)/i,
    ''
  )
  .replace(/\b(?:sign|log)[ -]?into\b/g, 'login to')
  .replace(/\b(?:sign|log)[ -]?in\b/g, 'login')
  .replace(
    /(?:\b(?:via|using|with|through|from|at|on|open|visit|follow|click)\s+)?(?:(?:the|this|that|your|a|an)\s+)?(?:(?:fresh|refreshed|updated|replacement|new|latest)\s+)?(?:(?:login|auth(?:orize|entication)?|oauth|sso|device)\s+)?\b(?:link|url|page)(?=\s*(?:https?:\/\/|[:=.,!?;)]|$))/gi,
    ' '
  )
  .replace(/\b(?:via|using|with|through|from|at|on|open|visit|follow|click)\s+https?:\/\/[^\s)]+/gi, ' ')
  .replace(/https?:\/\/[^\s)]+/gi, ' ')
  .replace(/\b(?:fresh|refreshed|updated|replacement|new|latest)\s+(?=(?:login )?(?:link|url|code)\b)/g, '')
  .replace(/\b(?:the )?(?:link )?expires? (?:in|at|by) [\d:]+(?:\s*(?:seconds?|minutes?|mins?|hours?|pkt|utc))?/g, '')
  .replace(/\b(?:device |user )?code\s*[:=]\s*[\w-]+/g, '')
  .replace(/[^\p{L}\p{N}@._+-]+/gu, ' ').replace(/\.(?=\s|$)/g, '').trim());

// Preserve host + normalized path + identity query params (role, profile, access, etc.)
// for URLs appearing anywhere in asks or card.body, not only the hostname.
const loginLinks = keeping((text) =>
  [...new Set([...text.matchAll(/https?:\/\/[^\s)]+/gi)].map((m) => canonicalLoginUrlIdentity(m[0])))].sort());

function loginIdentity(card: Candidate): string | null {
  const text = asks(card).join('\n');
  if (!asksForLogin(text)) return null;
  const scope = ['provider', 'account', 'service', 'accountId', 'accountEmail', 'providerId', 'tenant']
    .map((field) => card.metadata[field] ?? null);
  return JSON.stringify([scope, loginWords(text), loginLinks(`${text}\n${card.body}`)]);
}

// Each open card of a thread is compared with each newer one, so what a pair is compared by is kept.
const orderedWords = keeping((text): readonly string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+(?:[._@/-][\p{L}\p{N}]+)*/gu) ?? []);

const tokens = keeping((text): ReadonlySet<string> => new Set(orderedWords(text)
  .filter((word) => !/^(?:a|an|the|your|you|i|this|that|please|to|of|for|in|on|and|or|can|need|needs|operator|default|wait|still|again)$/.test(word))));

const wordPairs = keeping((text): ReadonlySet<string> => {
  const words = orderedWords(text);
  return new Set(words.slice(1).map((word, i) => `${words[i]} ${word}`));
});

const isNegative = keeping((text) => /\b(?:do not|never|don't|cancel|ignore|stop|without|not yet)\b/i.test(text));

const envBuckets = keeping((text): ReadonlySet<string> => {
  const low = text.toLowerCase();
  const out = new Set<string>();
  if (/\b(?:prod|production|live)\b/.test(low)) out.add('prod');
  if (/\b(?:staging|stage|preview|sandbox|qa|dev|development|local|test)\b/.test(low)) out.add('nonprod');
  return out;
});

const directionalPairs = keeping((text): ReadonlySet<string> => {
  const pairs: string[] = [];
  const low = text.toLowerCase();
  for (const m of low.matchAll(/\bfrom\s+([\p{L}\p{N}._-]+)\s+to\s+([\p{L}\p{N}._-]+)/gu)) {
    pairs.push(`${m[1]}->${m[2]}`);
  }
  for (const m of low.matchAll(/\b(?<!\b[\p{L}\p{N}._-]+?)([\p{L}\p{N}._-]+)\s*(?:->|→)\s*([\p{L}\p{N}._-]+)/gu)) {
    pairs.push(`${m[1]}->${m[2]}`);
  }
  return new Set(pairs);
});

const scopeBuckets = keeping((text): ReadonlyMap<string, ReadonlySet<string>> => {
  const low = text.toLowerCase();
  const groups: Array<[string, RegExp[]]> = [
    ['region', [/\b(?:us-)?east(?:-\d)?\b/g, /\b(?:us-)?west(?:-\d)?\b/g, /\bnorth\b/g, /\bsouth\b/g, /\bcentral\b/g, /\beu(?:-[a-z0-9-]+)?\b/g, /\bap(?:ac|-[a-z0-9-]+)?\b/g, /\bemea\b/g]],
    ['tier', [/\bprimary\b/g, /\bsecondary\b/g, /\bcanary\b/g, /\bstable\b/g, /\bblue\b/g, /\bgreen\b/g]],
    ['platform', [/\bios\b/g, /\bandroid\b/g, /\bweb\b/g, /\bmobile\b/g, /\bdesktop\b/g]],
  ];
  const out = new Map<string, Set<string>>();
  for (const [axis, regexes] of groups) {
    const found = new Set<string>();
    for (const re of regexes) {
      for (const m of low.matchAll(re)) found.add(m[0]);
    }
    if (found.size > 0) out.set(axis, found);
  }
  return out;
});

const NON_ENTITY_CAPITALIZED = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'our', 'your', 'their', 'his', 'her', 'its',
  'i', 'we', 'you', 'they', 'he', 'she', 'it', 'yes', 'no', 'none', 'null', 'true', 'false', 'ok', 'okay',
  'today', 'tomorrow', 'yesterday', 'now', 'soon', 'asap', 'urgent', 'high', 'normal', 'low', 'default',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'pkt', 'utc', 'gmt', 'est', 'edt', 'cst', 'cdt', 'mst', 'mdt', 'pst', 'pdt', 'bst', 'cet', 'cest', 'ist',
  'prod', 'production', 'staging', 'stage', 'preview', 'sandbox', 'dev', 'development', 'local', 'live', 'qa',
  'east', 'west', 'north', 'south', 'central', 'primary', 'secondary', 'canary', 'stable', 'blue', 'green',
  'ios', 'android', 'web', 'mobile', 'desktop',
  'choose', 'confirm', 'approve', 'please', 'review', 'reply', 'select', 'pick', 'decide', 'check', 'file',
  'send', 'run', 'use', 'update', 'merge', 'deploy', 'release', 'wait', 'needs', 'type', 'sign', 'log',
  'open', 'close', 'keep', 'set', 'add', 'remove', 'delete', 'fix', 'verify', 'test', 'schedule', 'done',
  'running', 'failed', 'note', 'pull', 'request', 'issue', 'ticket', 'grant', 'account', 'profile',
  'workspace', 'team', 'report', 'window', 'draft', 'message', 'email', 'thread', 'card', 'item', 'task',
]);

const namedTargetEntities = keeping((text): ReadonlySet<string> => {
  const entities = new Set<string>();
  const add = (raw: string) => {
    const low = raw.toLowerCase();
    if (low.length < 2 || NON_ENTITY_CAPITALIZED.has(low) || /^[a-z]{2,10}-\d+$/i.test(raw)) return;
    entities.add(low);
  };
  // Capitalized targets after a sentence-leading preposition (e.g. "For Amber on QA-148")
  for (const m of text.matchAll(
    /(?:^|[.!?]\s+)(?:For|On|In|To|From|Of|With|About|Against|Under|By|Per)\s+(?:the\s+)?([A-Z][a-z][A-Za-z0-9_-]{1,28})\b/g
  )) {
    add(m[1]);
  }
  // Mid-sentence capitalized entities (e.g. "for the France report", "for Amber on QA-148")
  for (const m of text.matchAll(
    /(?<=[a-z0-9,;:)\]"'”’]\s+)([A-Z][a-z][A-Za-z0-9_-]{1,28})\b/g
  )) {
    add(m[1]);
  }
  return entities;
});

const references = keeping((text): ReadonlySet<string> => new Set(text.toLowerCase()
  .match(/(?:[\w.-]{1,100}\/[\w.-]+)?#\d+|\b[a-z]+-\d+\b|[\w.+-]{1,100}@[\w.-]+|\bv?\d+(?:\.\d+)*\b/g) ?? []));

// A shared workstream is insufficient when the source names different issues, environments, regions, or accounts.
export function compatibleTargets(older: Candidate, newer: Candidate): boolean {
  const olderText = asks(older).join(' ');
  const newerText = asks(newer).join(' ');
  const olderEnvs = envBuckets(olderText);
  const newerEnvs = envBuckets(newerText);
  if (olderEnvs.size > 0 && newerEnvs.size > 0) {
    for (const env of olderEnvs) {
      if (!newerEnvs.has(env)) return false;
    }
  }
  const olderEntities = namedTargetEntities(olderText);
  const newerEntities = namedTargetEntities(newerText);
  if (olderEntities.size > 0 && newerEntities.size > 0) {
    for (const ent of olderEntities) {
      if (!newerEntities.has(ent)) return false;
    }
  }
  const olderScopes = scopeBuckets(olderText);
  const newerScopes = scopeBuckets(newerText);
  for (const [axis, oldVals] of olderScopes.entries()) {
    const newVals = newerScopes.get(axis);
    if (newVals && newVals.size > 0) {
      for (const val of oldVals) {
        if (!newVals.has(val)) return false;
      }
    } else {
      return false;
    }
  }
  // Distinct region/platform qualifiers (e.g. "Copper" vs "Copper East") must never collapse into each other.
  for (const axis of ['region', 'platform'] as const) {
    const newVals = newerScopes.get(axis);
    if (!newVals || newVals.size === 0) continue;
    const oldVals = olderScopes.get(axis);
    if (!oldVals || oldVals.size === 0) return false;
    for (const val of newVals) {
      if (!oldVals.has(val)) return false;
    }
  }
  const newerDirs = directionalPairs(newerText);
  if ([...directionalPairs(olderText)].some((pair) => !newerDirs.has(pair))) return false;
  const current = references(newerText);
  return [...references(olderText)].every((key) => current.has(key));
}

const GENERIC_SUPERSEDE_WORDS = new Set([
  'approve', 'approved', 'approval', 'confirm', 'confirmed', 'review', 'decide', 'decision',
  'check', 'update', 'change', 'request', 'proceed', 'continue', 'action', 'item', 'card',
  'task', 'issue', 'thread', 'today', 'tomorrow', 'now', 'ready', 'help', 'make', 'take',
  'give', 'send', 'run', 'use', 'keep', 'pick', 'choose', 'select', 'merge', 'deploy',
  'release', 'delete', 'remove', 'create', 'enable', 'disable', 'sign', 'grant', 'plan',
  'publish', 'published', 'publishing', 'post', 'posted', 'email', 'notify', 'pay', 'paid',
  'buy', 'charge', 'refund', 'cancel', 'revoke', 'rotate', 'write', 'draft', 'prepare',
  'schedule', 'fix', 'resolve', 'new', 'old', 'final', 'next', 'first', 'second', 'before',
  'after', 'with', 'from', 'into',
]);

/**
 * Whether a newer card can stand for an older one. What an agent asks while it goes on leaves with its next
 * report, and what it asks once it is done is no urgent question, so neither takes the place of one it stopped for.
 */
const lastsAsLong = (older: Candidate, newer: Candidate): boolean =>
  (!newer.metadata.agentTurn || older.metadata.agentTurn === true) &&
  (!asksInPassing(newer) || (newer.metadata.closingState === 'DONE' && asksInPassing(older)));

export function canSafelySupersede(older: Candidate, newer: Candidate): boolean {
  if (older.kind !== newer.kind || !lastsAsLong(older, newer)) return false;
  if (older.kind === 'failed_run' || newer.kind === 'failed_run') return false;
  if (older.kind === 'auth_grant' || older.kind === 'outbound_draft') return false;
  if (!compatibleTargets(older, newer)) return false;
  const priorText = asks(older).join(' ');
  const currentText = asks(newer).join(' ');
  // Production-scoped asks can never be superseded by a non-production or unscoped ask.
  const olderEnvs = envBuckets(priorText);
  const newerEnvs = envBuckets(currentText);
  if (olderEnvs.has('prod') !== newerEnvs.has('prod')) return false;
  if (isNegative(priorText) !== isNegative(currentText)) return false;
  const prioRank: Record<string, number> = { urgent: 3, high: 2, normal: 1, low: 0 };
  if ((prioRank[older.priority] ?? 1) > (prioRank[newer.priority] ?? 1)) return false;
  const olderIrreversible =
    allItems(older).some((item) => !item.reversible) ||
    !classifyDefaultAction(priorText, priorText).reversible;
  if (olderIrreversible) {
    // Never let an unrelated ask (e.g. a logo approval) supersede an irreversible or
    // production/database request: require matching risk class AND shared concrete domain nouns.
    const newerIrreversible =
      allItems(newer).some((item) => !item.reversible) ||
      !classifyDefaultAction(currentText, currentText).reversible;
    if (!newerIrreversible) return false;
    const olderDomain = [...tokens(priorText)].filter((t) => !GENERIC_SUPERSEDE_WORDS.has(t));
    const newerDomain = new Set([...tokens(currentText)].filter((t) => !GENERIC_SUPERSEDE_WORDS.has(t)));
    if (olderDomain.length === 0) return false;
    const overlap = olderDomain.filter((t) => newerDomain.has(t));
    if (overlap.length === 0 || overlap.length < Math.ceil(olderDomain.length / 2)) return false;
  }
  return true;
}

/** Such as "abc-12". */
const ISSUE_KEY = /(?<![a-z])[a-z]+-\d+/;

function subsumes(older: Candidate, newer: Candidate): boolean {
  const priorText = asks(older).join(' ');
  const currentText = asks(newer).join(' ');
  if (isNegative(priorText) !== isNegative(currentText)) return false;
  if (older.kind === 'auth_grant') {
    if (older.kind !== newer.kind) return false;
    const prior = loginIdentity(older);
    if (prior) return prior === loginIdentity(newer);
    // Grant lists may grow, but a login is never evidence for a different grant.
    if (loginIdentity(newer)) return false;
  }
  if (!compatibleTargets(older, newer)) return false;
  if (older.kind === 'failed_run' || newer.kind === 'failed_run') return false;
  const current = tokens(currentText);
  const currentSeq = orderedWords(currentText);
  const currentBigrams = wordPairs(currentText);
  return asks(older).every((ask) => {
    const prior = tokens(ask);
    if (prior.size === 0) return false;
    const missing = [...prior].filter((word) => !current.has(word));
    if (missing.some((word) => /[\d@/._-]/.test(word) ||
        /^(?:approve|decide|merge|reject|review|delete|pay|grant|sign|deploy|send|revoke|confirm|staging|stage|prod|production|live|dev|preview|sandbox|qa|test)$/.test(word))) return false;
    if (older.kind === 'auth_grant' && missing.length) return false;
    const priorSeq = orderedWords(ask);
    if (priorSeq.length >= 3) {
      let matchedBigrams = 0;
      const totalBigrams = priorSeq.length - 1;
      for (let i = 0; i < totalBigrams; i++) {
        if (currentBigrams.has(`${priorSeq[i]} ${priorSeq[i + 1]}`)) matchedBigrams++;
      }
      if (matchedBigrams / totalBigrams < 0.6) return false;
    }
    const sharedKey = [...prior].some((word) => ISSUE_KEY.test(word) && current.has(word));
    if (sharedKey && prior.size >= 2 && missing.length / prior.size <= 0.25) {
      const missingDomain = missing.filter(
        (word) => !GENERIC_SUPERSEDE_WORDS.has(word) && !ISSUE_KEY.test(word)
      );
      const addedDomain = [...current].filter(
        (word) => !prior.has(word) && !GENERIC_SUPERSEDE_WORDS.has(word) && !ISSUE_KEY.test(word)
      );
      if (missingDomain.length > 0 && addedDomain.length > 0) return false;
      return true;
    }
    if (prior.size < 3 || missing.length !== 0) return false;
    // Prevent distinct compound names (e.g. "the Copper label" vs "the Copper East/Studio label")
    // from falsely collapsing when a new content modifier is inserted inside the older ask phrase.
    if (priorSeq.length >= 2 && currentSeq.length > priorSeq.length) {
      let hasContiguousMatch = false;
      for (let start = 0; start <= currentSeq.length - priorSeq.length; start++) {
        let allEqual = true;
        for (let k = 0; k < priorSeq.length; k++) {
          if (currentSeq[start + k] !== priorSeq[k]) {
            allEqual = false;
            break;
          }
        }
        if (allEqual) {
          hasContiguousMatch = true;
          break;
        }
      }
      if (!hasContiguousMatch) {
        let cursor = 0;
        const matchedIdx: number[] = [];
        for (const word of priorSeq) {
          const found = currentSeq.indexOf(word, cursor);
          if (found === -1) break;
          matchedIdx.push(found);
          cursor = found + 1;
        }
        if (matchedIdx.length === priorSeq.length) {
          const spanStart = matchedIdx[0];
          const spanEnd = matchedIdx[matchedIdx.length - 1];
          for (let pos = spanStart + 1; pos < spanEnd; pos++) {
            const word = currentSeq[pos];
            if (current.has(word) && !prior.has(word)) return false;
          }
        }
      }
    }
    return true;
  });
}

/**
 * Whether a newer ask holds, word for word, all that is still open on a card with answers. The agent goes on from those
 * answers there. Words that are only alike are no proof of that.
 */
function goesOn(card: Candidate, newer: Candidate): boolean {
  const { items: answered } = extractDecisionProgress(card);
  const open = asks(card).filter((_, index) => !answered[String(index)]);
  const asked = new Set(asks(newer));
  return open.length > 0 && open.every((ask) => asked.has(ask));
}

/**
 * Whether a card is over because the agent asks for the same on a newer one. One that the person opened again gives way only
 * to what the agent asked after that, and only when nothing of it is lost.
 */
function givesWay(card: Candidate, newer: Candidate): boolean {
  const asked = Date.parse(newer.askCreatedAt);
  if (!(asked > Date.parse(card.askCreatedAt)) || !lastsAsLong(card, newer) || (card.reopenedAt && !(asked > Date.parse(card.reopenedAt)))) return false;
  return card.metadata.answeredDecisions ? goesOn(card, newer) : !card.reopenedAt && subsumes(card, newer);
}

export function eligibleCard(card: Candidate): boolean {
  return card.status === 'open' && Boolean(card.threadId) && !card.metadata.t3RuntimeRequest &&
    card.kind !== 'outbound_draft' && card.kind !== 'connector_alert' && card.kind !== 'tracker_triage';
}

export function groupedCards<T extends Candidate>(cards: T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const card of cards.filter(eligibleCard)) {
    const key = JSON.stringify([card.workspace, card.threadId]);
    const group = groups.get(key) ?? [];
    group.push(card);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) =>
    group.sort((a, b) => Date.parse(b.askCreatedAt) - Date.parse(a.askCreatedAt)));
}

// Both a fresh collector batch and a persisted queue use the same conservative rules.
export function cardResolutions<T extends Candidate>(
  cards: T[], snapshots: ReadonlyMap<string, PullRequestState[]> = new Map()
): Map<T, Reason> {
  const result = new Map<T, Reason>();
  for (const group of groupedCards(cards)) {
    const prs = snapshots.get(group[0].threadId!) ??
      trackedPullRequests(group.find((c) => Array.isArray(c.metadata.pullRequests))?.metadata.pullRequests);
    const retained: T[] = [];
    for (const card of group) {
      const reason = resolvedPullRequest(card, prs);
      if (reason) result.set(card, reason);
      else if (retained.some((newer) => givesWay(card, newer))) result.set(card, 'superseded_duplicate');
      else retained.push(card);
    }
  }
  return result;
}

/** Closes a card, and gives back what "Undo" needs to put it where it was. */
export function putAway(store: Store, card: InboxCard, resolutionNote: string): CardStateSnapshot {
  store.updateCardStatus(card.id, 'done', { resolutionNote });
  return {
    id: card.id, status: card.status, snoozedUntil: card.snoozedUntil ?? null, resolvedAt: card.resolvedAt ?? null,
    resolutionNote: card.resolutionNote ?? null, expectedStatus: 'done', expectedSnoozedUntil: null, expectedResolutionNote: resolutionNote,
  };
}

/** Closes what the fixed rules find to be over, and says which cards those were. */
export function reconcileCards(store: Store, snapshots?: ReadonlyMap<string, PullRequestState[]>): CardStateSnapshot[] {
  const decisions = groupedCards(store.listCards('open')).flatMap((cards) => {
    try {
      // Its pull request was over by then, and the person opened it all the same.
      return [...cardResolutions(cards, snapshots)].filter(([card, reason]) => !card.reopenedAt || reason === 'superseded_duplicate');
    } catch (error) {
      // A rule failed on a card of this thread. Its cards stay, and those of the other threads are compared as always.
      tellUnread(`a card of thread ${cards[0].threadId}`, error);
      return [];
    }
  });
  const closed = decisions.map(([card, reason]) => putAway(store, card, reason));
  if (closed.length) store.reconcileWorkstreamsFromOpenCards();
  return closed;
}
