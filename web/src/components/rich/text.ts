import { pointsToOtherDefaults, proposedDefaultAction, readDefaultNote } from '@dusk/shared';
import { DRAFT_BLOCK } from '@dusk/shared/drafts';
import type { NeedsOperatorItem } from '@/lib/types';

const CLOSING_WORD = /^(\*\*)?(?:NEEDS YOU|DONE|RUNNING|FAILED)\1$/;
/** A default below its own question can carry a bullet or a second word. */
const CLOSING_LABEL = /^[^\p{L}\p{N}]*(?:Proposed\s+)?(Needs operator|Default)(?:\s+action|\s+(?:for\s+)?#?\d{1,2})?[*_\s]*:/iu;
/** The server reads no further up for the closing word either. */
const MAX_CLOSING_CHARS = 12_000;
/** The number or bullet of a list, at the start of a line and inside one: "1. ", "(2) ", "**3.** ". */
const LIST_MARK = /^[^\p{L}\p{N}]*(?:\d{1,2}[.):]+(?=[\s*_]|$))?/u;
const INNER_MARK = /[;\s]\(?\d{1,2}[.)]\s/;
/** Words that only count the questions or point to them, as in "Two things are yours:" and "Decide 1 to 3 above." */
const LEADS_THERE = new Set(
  ('a an the this that these those them both all each and or to of for on in is are i you your yours my please only just still here there see ' +
    'above below following numbered open left last more short quick need needs wait waits waiting one two three four five six seven eight nine ' +
    'ten few some several thing things decision decisions question questions point points item items answer answers step steps ask asks approval ' +
    'approvals choice choices default defaults decide pick choose confirm approve reply').split(' ')
);

const wordsIn = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const leadsThere = (word: string) => LEADS_THERE.has(word) || /^\d{1,2}$/.test(word);
/** Whether the words stand in a text in this order. Others may stand between them, since the server spells out "the grant above". */
function standIn(words: readonly string[], text: readonly string[]): boolean {
  let at = 0;
  for (const word of text) if (word === words[at]) at++;
  return at === words.length;
}

/**
 * The words of an ask for its bubble. The closing lines (`NEEDS YOU`, then `Needs operator:` and `Default:`) are left
 * out when the decisions listed below say everything that they say. When one line is missing there, all of them stay, so
 * nothing that an agent asks is out of sight. What the agent wrote below them stays in any case.
 *
 * The closing word is the last one outside a code block, as for the server. With words of another kind below it, it is
 * no closing word.
 */
export function askWords(body: string, decisions: readonly Pick<NeedsOperatorItem, 'ask' | 'context' | 'defaultAction' | 'defaultNote'>[]): string {
  if (!decisions.length) return body;
  const lines = linesOf(body.replace(/\r\n/g, '\n'));
  const at = lines.findLastIndex(({ line, fenced }) => !fenced && CLOSING_WORD.test(line.trim()));
  if (at < 0) return body;
  const closing = lines.slice(at + 1).map(({ line }) => line);
  if (closing.join('\n').length > MAX_CLOSING_CHARS) return body;
  if (!closing.some((line) => CLOSING_LABEL.test(line)) && closing.some((line) => line.trim())) return body;

  const listed = decisions.map((item) => wordsIn([item.ask, item.context, item.defaultAction, item.defaultNote].join(' ')));
  let inDefault = false;
  /** The first line below all that the list says. */
  let end = 0;
  for (const [i, line] of closing.entries()) {
    const label = line.match(CLOSING_LABEL);
    if (label || !line.trim()) inDefault = label?.[1].toLowerCase() === 'default';
    const said = line.slice(label?.[0].length ?? 0).replace(LIST_MARK, '');
    // "None" and "wait" are what the list shows without a default, and "the defaults above" are those of its rows.
    const isNothing = inDefault && !proposedDefaultAction(said) && (!readDefaultNote(said) || pointsToOtherDefaults(said));
    const isListed = isNothing || said.split(INNER_MARK).map(wordsIn).every((words) =>
      words.every(leadsThere) || listed.some((item) => standIn(words.filter((word) => word !== 'above' && word !== 'below'), item)));
    if (!isListed || !line.trim()) continue;
    if (closing.slice(end, i).some((skipped) => skipped.trim())) return body;
    end = i + 1;
  }
  if (closing[end]?.trim()) return body;
  const above = lines.slice(0, at).map(({ line }) => line).join('\n').trimEnd();
  const below = closing.slice(end).join('\n').trim();
  return above && below ? `${above}\n\n${below}` : above || below;
}

/** What stands right below a draft without being a part of it. */
const CLOSES_DRAFT = /^(?:\*\*)?(?:NEEDS YOU|DONE|RUNNING|FAILED|Needs operator)\b/;

/**
 * Remove from an agent message the `**Draft for <contact>, <channel>**` blocks whose text is one of
 * `drafts`. A draft card shows each of those by itself, where it can be edited, so the ask does not
 * repeat them. Any other draft block stays, and so does a block whose text differs. Closing lines right
 * below a draft are no part of it, so they stay too.
 */
export function stripDraftBlocks(body: string, drafts: readonly string[]): string {
  const wanted = drafts.map((draft) => draft.trim()).filter(Boolean);
  if (wanted.length === 0) return body;
  const kept: string[] = [];
  let from = 0;
  for (const m of body.matchAll(DRAFT_BLOCK)) {
    const block = m[3].trim();
    const at = wanted.findIndex((draft) => block === draft || (block.startsWith(draft) && CLOSES_DRAFT.test(block.slice(draft.length).trim())));
    if (at < 0) continue;
    const [draft] = wanted.splice(at, 1);
    // The number of one in a list goes with it.
    kept.push(body.slice(from, m.index).replace(/(^|\n)[ \t]*(?:\d{1,9}[.)]|[-+*])[ \t]*$/, '$1'), block.slice(draft.length));
    from = m.index + m[0].length;
  }
  if (from === 0) return body;
  // An ask that was nothing but its drafts keeps its text: a bubble is never left empty.
  return [...kept, body.slice(from)].map((part) => part.trim()).filter(Boolean).join('\n\n') || body;
}

/** The lines of a text, and whether each stands in a fenced block, also one in a list or a quote. The marks of the block count as in it. */
function linesOf(body: string): { line: string; fenced: boolean }[] {
  let fence: string | null = null;
  return body.split('\n').map((line) => {
    const trimmed = line.trim();
    const marks = trimmed.match(/^(?:(?:[-+*>]|\d{1,9}[.)])[ \t]*)*(`{3,}(?!.*`)|~{3,})/)?.[1];
    if (!marks) return { line, fenced: fence !== null };
    if (fence === null) fence = marks;
    else if (marks.startsWith(fence) && trimmed.endsWith(marks)) fence = null;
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

/** A `Default:` with its own list below it. */
const DEFAULT_LIST = /^(?:\*\*)?Default(?:\*\*:|:\*\*|:)[ \t]*$/i;

/**
 * In Markdown a line right below a list belongs to the last point of it, and the next list goes on with its numbers.
 * The defaults of an agent's questions are a list of their own, so they start one.
 */
export function separateDefaults(body: string): string {
  if (!/\nDefault|\n\*\*Default/i.test(body)) return body;
  return linesOf(body).map(({ line, fenced }) => (!fenced && DEFAULT_LIST.test(line) ? `\n${line}` : line)).join('\n');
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
  if ((text.match(FENCES)?.length ?? 0) > MAX_FENCES) return true;
  let open = 0;
  let loose = 0;
  for (const { line, fenced } of linesOf(text)) {
    if (fenced) continue;
    if (DEEP_LINE.test(line) && !RULE.test(line)) return true;
    for (const mark of line) {
      if (mark === '[') open++;
      else if (mark === ']') {
        if (open > 0) open--;
        else if (++loose > MAX_LOOSE_BRACKETS) return true;
      }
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
