// Shared by the composer preview and dispatch. Keep this module free of server dependencies.
type ReplyAsk = { summary: string; title: string; buriedTurns: number; askCreatedAt: string; metadata?: Record<string, unknown> };

const MAX_REPLY_CONTEXT_CHARS = 100;

const GENERIC_URL_TAIL_RE =
  /^(?:\d+|preview|staging|stage|prod|production|dev|deploy|deployment|index|home|view|edit|new|latest|status|details|overview|settings|review|diff|files|checks|runs|jobs|build|builds|release|releases|commit|commits|tree|blob|raw|app|web|site|doc|docs|page|item|ticket|file|spec|plan|report|issue|issues|pull|pulls|api|v\d+)$/i;

function extractSafeUrlRef(url: string, extraDepth = 0): string {
  const pathOnly = url
    .replace(/[?#][^]*$/, '')
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '')
    .replace(/^\/+|(?<!\/)\/+$/g, '');
  if (!pathOnly) return '';
  const segs = pathOnly
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segs.length === 0) return '';
  const last = segs[segs.length - 1];
  const prev = segs.length >= 2 ? segs[segs.length - 2] : '';
  const prev2 = segs.length >= 3 ? segs[segs.length - 3] : '';
  if (extraDepth === 0) {
    if (prev2 && /^(?:pull|pulls|issues?|merge_requests)$/i.test(prev) && /^\d+$/.test(last)) {
      return `${prev2}#${last}`;
    }
    if (prev && GENERIC_URL_TAIL_RE.test(last)) {
      return `${prev}/${last}`;
    }
    return last;
  }
  const count = Math.min(segs.length, 2 + extraDepth);
  return segs.slice(-count).join('/');
}

/** An address ends where the next link would begin, so no part of a text is read for two links. */
const MARKDOWN_LINK = /\[([^[\]]+)\]\(((?:[^)\s\]]|\](?!\())+)\)/g;

export function expandReplyContextLinks(raw: string, extraDepth = 0): string {
  return raw
    .replace(MARKDOWN_LINK, (_m, label: string, url: string) => {
      const cleanLabel = label.trim();
      const ref = extractSafeUrlRef(url, extraDepth).replace(/[\[\]]/g, '').trim();
      if (!ref || cleanLabel.toLowerCase().includes(ref.toLowerCase())) return cleanLabel;
      return `${cleanLabel} (${ref})`;
    })
    .replace(/[\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function condenseReplySummary(expanded: string): string {
  const chars = Array.from(expanded);
  if (chars.length <= MAX_REPLY_CONTEXT_CHARS) return expanded;

  // When distinct trailing words sit past character 100, keep both the leading context and the
  // distinguishing tail inside the 100-character cap using a middle ellipsis. Fall back to a
  // simple 100-character prefix when the tail is one unbroken token with no word boundary.
  const tailWindow = chars.slice(-48).join('');
  if (/\s/.test(tailWindow.trim())) {
    const headRaw = chars.slice(0, 47).join('').trimEnd();
    const headCut = headRaw.lastIndexOf(' ');
    const head = headCut >= 20 ? headRaw.slice(0, headCut).trimEnd() : headRaw;
    const tailBudget = MAX_REPLY_CONTEXT_CHARS - Array.from(head).length - 5; // " ... "
    const tailSlice = chars.slice(-Math.max(20, tailBudget)).join('').trimStart();
    const firstSpace = tailSlice.indexOf(' ');
    const tail =
      firstSpace > 0 && tailSlice.length - firstSpace - 1 >= 16
        ? tailSlice.slice(firstSpace + 1).trimStart()
        : tailSlice;
    const combined = `${head} ... ${tail}`.trim();
    if (Array.from(combined).length <= MAX_REPLY_CONTEXT_CHARS) return combined;
  }

  return chars.slice(0, MAX_REPLY_CONTEXT_CHARS).join('').trimEnd();
}

function buildDiffCenteredSummary(expanded: string, diffStart: number): string {
  const chars = Array.from(expanded);
  if (chars.length <= MAX_REPLY_CONTEXT_CHARS) return expanded;

  // Back up to include a short readable phrase around the first differing token.
  let windowStart = Math.max(0, diffStart - 12);
  if (windowStart > 0) {
    const preSpace = expanded.lastIndexOf(' ', windowStart);
    if (preSpace >= 0 && diffStart - preSpace <= 24) {
      windowStart = preSpace + 1;
    }
  }

  if (windowStart <= 28) {
    return chars.slice(0, MAX_REPLY_CONTEXT_CHARS).join('').trimEnd();
  }

  const headRaw = chars.slice(0, 26).join('').trimEnd();
  const headCut = headRaw.lastIndexOf(' ');
  const head = headCut >= 12 ? headRaw.slice(0, headCut).trimEnd() : headRaw;
  const prefix = `${head} ... `;
  const remainingBudget = MAX_REPLY_CONTEXT_CHARS - Array.from(prefix).length;
  if (remainingBudget < 20) {
    return chars.slice(0, MAX_REPLY_CONTEXT_CHARS).join('').trimEnd();
  }

  const rest = chars.slice(windowStart).join('');
  if (Array.from(rest).length <= remainingBudget) {
    return `${prefix}${rest}`.trim();
  }

  const midBudget = remainingBudget - 4; // " ..."
  const midRaw = Array.from(rest).slice(0, Math.max(12, midBudget)).join('').trimEnd();
  const midCut = midRaw.lastIndexOf(' ');
  const diffOffsetInMid = Math.max(0, diffStart - windowStart);
  const mid = midCut > diffOffsetInMid + 4 ? midRaw.slice(0, midCut).trimEnd() : midRaw;
  return `${prefix}${mid} ...`.trim();
}

export function formatReplyContextSummary(raw: string, siblingSummaries?: readonly string[]): string {
  let expanded = expandReplyContextLinks(raw, 0);
  if (siblingSummaries && siblingSummaries.length > 0) {
    // If deeper safe URL path segments are needed to distinguish sibling links (never query/hash),
    // try 1..2 additional path segments before condensing.
    for (let depth = 1; depth <= 2; depth++) {
      const hasRawDiffSameExpanded = siblingSummaries.some(
        (sibRaw) => Boolean(sibRaw) && sibRaw !== raw && expandReplyContextLinks(sibRaw, depth - 1) === expanded
      );
      if (!hasRawDiffSameExpanded) break;
      const deeper = expandReplyContextLinks(raw, depth);
      if (deeper !== expanded) expanded = deeper;
    }
  }
  const defaultConcise = condenseReplySummary(expanded);
  if (
    !siblingSummaries ||
    siblingSummaries.length === 0 ||
    Array.from(expanded).length <= MAX_REPLY_CONTEXT_CHARS
  ) {
    return defaultConcise;
  }

  const collidingSiblings: string[] = [];
  for (const sibRaw of siblingSummaries) {
    if (!sibRaw) continue;
    const sibExpanded = expandReplyContextLinks(sibRaw);
    if (!sibExpanded || sibExpanded === expanded) continue;
    if (condenseReplySummary(sibExpanded) === defaultConcise) {
      collidingSiblings.push(sibExpanded);
    }
  }
  if (collidingSiblings.length === 0) return defaultConcise;

  const selfChars = Array.from(expanded);
  let earliestDiff = selfChars.length;
  for (const sib of collidingSiblings) {
    const sibChars = Array.from(sib);
    const limit = Math.min(selfChars.length, sibChars.length);
    let idx = 0;
    while (idx < limit && selfChars[idx] === sibChars[idx]) idx++;
    if (idx < earliestDiff) earliestDiff = idx;
  }
  if (earliestDiff >= selfChars.length) return defaultConcise;

  const focused = buildDiffCenteredSummary(expanded, earliestDiff);
  if (
    Array.from(focused).length <= MAX_REPLY_CONTEXT_CHARS &&
    collidingSiblings.every((sib) => buildDiffCenteredSummary(sib, earliestDiff) !== focused)
  ) {
    return focused;
  }
  return defaultConcise;
}

/**
 * Whether the quote above an answer is this ask, word for word. Of a long one the quote leaves out the middle or the end, and of a link
 * it can have more than the last part.
 */
export function isQuoteOf(quote: string, raw: string): boolean {
  const said = quote.trim();
  const parts = said.split(/ \.\.\.(?: |$)/);
  return (raw.includes('](') ? [0, 1, 2] : [0]).some((depth) => {
    const whole = expandReplyContextLinks(raw, depth);
    if (whole === said) return said !== '';
    if (Array.from(whole).length <= MAX_REPLY_CONTEXT_CHARS) return false;
    if (parts.length === 1) return Array.from(said).length >= MAX_REPLY_CONTEXT_CHARS - 1 && whole.startsWith(said);
    let from = 0;
    return parts.every((part, i) => {
      const at = part && i === parts.length - 1 ? whole.length - part.length : whole.indexOf(part, from);
      const isThere = (i === 0 ? at === 0 : at >= from) && whole.startsWith(part, at);
      from = at + part.length;
      return isThere;
    });
  });
}

export function needsReplyContext(card: ReplyAsk, otherOpen: boolean, latestAssistantAt?: string): boolean {
  // An agent that went on or was done is somewhere else by now, and its card can leave out what is dealt with.
  const state = card.metadata?.closingState;
  return otherOpen || card.buriedTurns > 0 || state === 'RUNNING' || state === 'DONE' ||
    Date.parse(latestAssistantAt ?? '') > Date.parse(card.askCreatedAt);
}

const askSummary = (card: ReplyAsk, siblingSummaries?: readonly string[]) =>
  formatReplyContextSummary(card.summary.trim() || card.title.trim(), siblingSummaries);

/** Whether the words themselves say which ask they answer, by a quote of it or in passing. A quote of another ask does not. */
export function namesItsAsk(card: ReplyAsk, message: string, siblingSummaries?: readonly string[]): boolean {
  const concise = askSummary(card, siblingSummaries).toLowerCase();
  const body = message.replace(/\s+/g, ' ').trim().toLowerCase();
  return concise !== '' && body.includes(concise) && (concise.length >= 12 || /^(?:>|["“']|(?:(?:min|max) lane )?\[re: )/.test(body));
}

export function withReplyContext(
  card: ReplyAsk,
  message: string,
  needed: boolean,
  siblingSummaries?: readonly string[]
): string {
  if (!needed || !message.trim() || /^(?:(?:min|max) lane\s+)?(?:Confirmed sent\.|(?:\[Re: [^\n]+\]))(?:\s|$)/i.test(message)) {
    return message;
  }
  const concise = askSummary(card, siblingSummaries);
  return !concise || namesItsAsk(card, message, siblingSummaries) ? message : `[Re: ${concise}]\n\n${message}`;
}

/**
 * What T3 gets when the operator confirms a draft or asks for a change. It quotes the draft, so an
 * agent with two drafts for one person knows which one is meant. `others` are the thread's other
 * drafts for that person and channel: when one starts the same, the quote takes the part that differs.
 * The first words and the final period are how the collector tells a note from an answer.
 */
export function draftNote(
  draft: { contact: string; channel: string; body: string },
  opts: { change?: string; newer?: boolean; others?: readonly string[] } = {}
): string {
  const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
  const quote = formatReplyContextSummary(draft.body, opts.others).replace(/"/g, "'");
  const which = `This is about your ${flat(draft.channel)} draft that reads "${quote}"${opts.newer ? ', not the newest one' : ''}.`;
  return opts.change === undefined
    ? `Sent message to ${flat(draft.contact)}. ${which}`
    : `Revise the draft for ${flat(draft.contact)}: ${opts.change}\n\n${which}`;
}
