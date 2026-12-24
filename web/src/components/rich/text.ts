const STATE_LINES = new Set(['NEEDS YOU', 'DONE', 'RUNNING', 'FAILED']);

/**
 * Remove the closing status block (`NEEDS YOU`, then `Needs operator:` and `Default:` lines)
 * from the end of an agent message. The decision panel shows those items one by one, so the
 * bubble does not repeat them. A state word inside a fenced code block is an example, not the
 * closing block, and stays. The rule mirrors the server's closing-block parser: the last state
 * line outside a fence, within the tail of the message, and everything after it.
 */
export function stripClosingBlock(body: string): string {
  if (!body) return body;
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  let fence: { char: string; len: number } | null = null;
  let stateIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const char = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fence) {
        // A one-line fence (```code```) opens and closes on the same line.
        const rest = trimmed.slice(len);
        if (!(rest.includes(char.repeat(len)) && char === '`')) fence = { char, len };
      } else if (char === fence.char && len >= fence.len && trimmed.slice(len).trim() === '') {
        fence = null;
      }
      continue;
    }
    if (!fence && STATE_LINES.has(trimmed)) stateIdx = i;
  }
  if (stateIdx === -1) return body;

  const tail = lines.slice(stateIdx + 1);
  const tailChars = tail.join('\n').length;
  // Only a block at the end of the message is the closing block.
  if (tailChars > 3500) return body;
  const hasKeywordLine = tail.some((l) => /^\s*(Needs operator|Default):/i.test(l));
  const tailIsBlank = tail.every((l) => !l.trim());
  if (!hasKeywordLine && !tailIsBlank) return body;

  return lines.slice(0, stateIdx).join('\n').trimEnd();
}

const DRAFT_BLOCK_SOURCE = String.raw`\*\*Draft for ([^,\n*]+),\s*([^*\n]+)\*\*\s*\n+([\s\S]*?)(?=\n(?:Used:|Assumed:|NEEDS YOU|DONE|\*\*Draft for)|$)`;

/**
 * Remove from an agent message the `**Draft for <contact>, <channel>**` block whose text is
 * `draft`. A draft card shows that text in its own bubble, where it can be edited, so the ask
 * does not repeat it. Any other draft block stays, and so does a block whose text differs. The
 * pattern is the one the server reads drafts with.
 */
export function stripDraftBlock(body: string, draft: string): string {
  const wanted = draft.trim();
  if (!body || !wanted) return body;
  const re = new RegExp(DRAFT_BLOCK_SOURCE, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    if (m[3].trim() !== wanted) continue;
    const before = body.slice(0, m.index).trimEnd();
    const after = body.slice(m.index + m[0].length).trimStart();
    const rest = [before, after].filter(Boolean).join('\n\n');
    // An ask that was nothing but the draft keeps its text: a bubble is never left empty.
    return rest || body;
  }
  return body;
}

/** The lines of a text, and whether each stands in a fenced block. The marks of the block count as in it. */
function linesOf(body: string): { line: string; fenced: boolean }[] {
  let fence: { char: string; len: number } | null = null;
  return body.split('\n').map((line) => {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (!fenceMatch) return { line, fenced: fence !== null };
    const char = fenceMatch[1][0];
    const len = fenceMatch[1].length;
    if (!fence) fence = { char, len };
    else if (char === fence.char && len >= fence.len && trimmed.slice(len).trim() === '') fence = null;
    return { line, fenced: true };
  });
}

/**
 * Messages from chat apps often list with a typed bullet (`•`), which Markdown reads as plain
 * text. Rewrite those to `-` so they render as a list. Lines inside a fenced block are left
 * exactly as written.
 */
export function normalizeTypedBullets(body: string): string {
  if (!body.includes('•')) return body;
  return linesOf(body).map(({ line, fenced }) => (fenced ? line : line.replace(/^(\s*)•\s+/, '$1- '))).join('\n');
}

/** The longest text drawn as Markdown. A longer one is a log or a whole file. */
export const MAX_MARKDOWN_CHARS = 60_000;
/** A line whose quotes, lists and footnotes stand a hundred deep in each other, or one of a list that has as many steps of indent. */
const DEEP_LINE = /^(?:[ \t]{200,}(?:>|[-+*][ \t]|\d{1,9}[.)][ \t])|(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t])|\[\^[^\]\s]+\]:)){100})/;
/** A line of nothing but `- - -` or `* * *`, which is a rule and no list. */
const RULE = /^[ \t]*([-*])[ \t]*(?:\1[ \t]*)+$/;
/** Each closing bracket with no opening one before it makes the reader of Markdown look through the whole text. */
const MAX_LOOSE_BRACKETS = 1_000;
/** Each block of code gets a frame with buttons of its own. */
const FENCES = /^[ \t]{0,20}(?:```|~~~)/gm;
const MAX_FENCES = 600;

/**
 * Whether a text is shown as it was written, without its marks turned into a page. Lists in lists
 * and quotes in quotes, thousands deep, end the drawing of a page in an error, and a text without an
 * end keeps the browser busy for as long as it takes.
 */
export function isTooMuchMarkdown(text: string): boolean {
  if (text.length > MAX_MARKDOWN_CHARS) return true;
  if (linesOf(text).some(({ line, fenced }) => !fenced && DEEP_LINE.test(line) && !RULE.test(line))) return true;
  if ((text.match(FENCES)?.length ?? 0) > MAX_FENCES) return true;
  let open = 0;
  let loose = 0;
  for (let i = 0; i < text.length; i++) {
    const mark = text[i];
    if (mark === '[') open++;
    else if (mark === ']') {
      if (open > 0) open--;
      else if (++loose > MAX_LOOSE_BRACKETS) return true;
    }
  }
  return false;
}

export type LocalMediaKind = 'image' | 'table' | 'html';

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const TABLE_EXT = /\.(csv|tsv)$/i;
const HTML_EXT = /\.html?$/i;

/** What a local path can be shown as, or null when it is not something the app renders. */
export function classifyLocalPath(path: string): LocalMediaKind | null {
  if (IMAGE_EXT.test(path)) return 'image';
  if (TABLE_EXT.test(path)) return 'table';
  if (HTML_EXT.test(path)) return 'html';
  return null;
}

/** An absolute POSIX path with at least one folder and a renderable extension. */
const LOCAL_PATH_SOURCE = String.raw`(?<![\w/.:~-])(\/(?:[\w.@%+~-]+\/)+[\w.@%+~-]+\.(?:png|jpe?g|webp|gif|csv|tsv|html?))(?![\w/])`;

/** True when the whole string is one local media path (as in a path wrapped in backticks). */
export function isLocalMediaPath(value: string): boolean {
  return new RegExp(`^${LOCAL_PATH_SOURCE}$`, 'i').test(value.trim());
}

/**
 * The same test for a path given as an explicit address (a link or an image target), where
 * nothing has to be guessed from running prose: spaces and other characters are allowed.
 */
export function isExplicitLocalMediaPath(value: string): boolean {
  return /^\/(?!\/)(?:[^/\0\n]+\/)+[^/\0\n]+\.(?:png|jpe?g|webp|gif|csv|tsv|html?)$/i.test(value);
}

export type TextSegment =
  | { type: 'text'; value: string }
  | { type: 'media'; path: string; kind: LocalMediaKind };

/**
 * Split prose into plain text and the local file paths it mentions. A path inside a URL
 * (`https://host/a/b.png`) is left alone: the lookbehind refuses a path that follows a host.
 */
export function splitLocalMedia(value: string): TextSegment[] {
  const re = new RegExp(LOCAL_PATH_SOURCE, 'gi');
  const segments: TextSegment[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value)) !== null) {
    const kind = classifyLocalPath(m[1]);
    if (!kind) continue;
    if (m.index > last) segments.push({ type: 'text', value: value.slice(last, m.index) });
    segments.push({ type: 'media', path: m[1], kind });
    last = m.index + m[1].length;
  }
  if (segments.length === 0) return [{ type: 'text', value }];
  if (last < value.length) segments.push({ type: 'text', value: value.slice(last) });
  return segments;
}

export function fileNameOf(path: string): string {
  const clean = path.split(/[?#]/)[0];
  return clean.slice(clean.lastIndexOf('/') + 1) || path;
}

/**
 * Whether a message is long enough to fold. Counts written lines plus the lines long paragraphs
 * wrap into at a reading measure of about 80 characters.
 */
export function exceedsLineBudget(text: string, maxLines = 14, measure = 80): boolean {
  let lines = 0;
  for (const line of text.split('\n')) {
    lines += Math.max(1, Math.ceil(line.length / measure));
    if (lines > maxLines) return true;
  }
  return false;
}

/** Looks like a whole HTML document or fragment worth previewing, not a one-line tag mention. */
export function looksLikeHtmlDocument(code: string): boolean {
  const head = code.trimStart().slice(0, 400).toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html') || /<body[\s>]/.test(head);
}

/** A unified diff: a hunk header plus at least one added or removed line. */
export function looksLikeDiff(code: string): boolean {
  return /^@@ .* @@/m.test(code) && /^[+-](?![+-])/m.test(code);
}

const CSP_BASE =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/** Strip `<meta http-equiv="refresh" ...>` quote-aware so previews cannot navigate via meta refresh. */
function stripMetaRefresh(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const idx = html.indexOf('<', i);
    if (idx === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, idx);
    if (/^<meta(?=[\s/>])/i.test(html.slice(idx, idx + 6))) {
      let j = idx + 5;
      let quote: '"' | "'" | null = null;
      while (j < html.length) {
        const ch = html[j];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '>') {
          j++;
          break;
        }
        j++;
      }
      const tag = html.slice(idx, j);
      if (/http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh(?=[\s/>]))/i.test(tag)) {
        i = j;
        continue;
      }
      out += tag;
      i = j;
      continue;
    }
    out += '<';
    i = idx + 1;
  }
  return out;
}

/**
 * The document handed to the preview iframe. Always emits a controlled doctype, `<html>`, and
 * `<head>` with the Content-Security-Policy meta BEFORE any author markup so quoted `>` inside
 * `<html data-x=">">`, `<head data-x=">">`, or `<!-->` can never swallow or bypass the policy.
 */
export function buildPreviewDocument(code: string, allowScripts: boolean): string {
  const policy = allowScripts ? `${CSP_BASE}; script-src 'unsafe-inline'` : `${CSP_BASE}; script-src 'none'`;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const sanitized = stripMetaRefresh(code).replace(/^\s*<!doctype\b[^>]*>/i, '');
  return `<!doctype html><html><head>${meta}</head><body>${sanitized}</body></html>`;
}
