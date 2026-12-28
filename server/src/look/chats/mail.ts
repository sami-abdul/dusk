import { stripHtmlToText } from '../../collectors/comms.js';
import type { Writer } from '../places.js';
import type { Brought, Line, Talk } from './talk.js';

/** What stands quoted or passed on in a mail, by the name and the subject that the mail gives for it. `isRest`: the oldest of many, in one piece. */
export interface Quote extends Brought { who: string | null; isRest?: boolean }

/** The line above a quote: "On Mon, 3 Nov 2025 at 10:12, Lee Novak <lee@northwind.example> wrote:" It can be broken into three. */
const WROTE = /^(?:(?:On|Le|El|Am|Il)\b(?:(?!\n\s*\n)[\s\S]){6,220}?\b(?:wrote|schrieb[^\n:]{0,100}|a écrit|escribió|ha scritto)\s?:)[ \t]*(?=\n|$)/;
const PASSED_ON = /^(?:[-_*]{2,}\s*(?:original message|forwarded message|ursprüngliche nachricht|weitergeleitete nachricht|message transféré|message d'origine)\s*[-_*]{2,}|begin forwarded message:|anfang der weitergeleiteten nachricht:|_{10,})[ \t]*(?=\n|$)/i;
/** The head that Outlook puts above a mail: at least a sender, and a day, a recipient or a subject below it. */
const HEAD = /^\*{0,2}(?:from|von|de|da)\s?:\*{0,2}[ \t]*([^\n]+)(?:\n\*{0,2}(?:sent|date|to|cc|subject|gesendet|datum|an|betreff|envoyé|à|objet|enviado|para|asunto|inviato|a|oggetto)\s?:[^\n]*){1,8}(?=\n|$)/i;

const SUBJECT = /\n\*{0,2}(?:subject|betreff|objet|asunto|oggetto)\s?:\*{0,2}[ \t]*([^\n]*)/i;
/** So many mails that quote each other are told apart. */
const DEEPEST = 9;

const nameIn = (words: string): string | null =>
  words.replace(/\[?(?:mailto:)[^\s\]>]*\]?/g, '').replace(/[<[(][^>\])]*[>\])]?/g, '').replace(/["*]/g, '').trim().slice(0, 80) || /[^\s<>"]+@[^\s<>"]+/.exec(words)?.[0] || null;

/** What stands above a quote at the beginning of this text, and how many lines that takes. */
function headOf(text: string): { who: string | null; subject: string | null; lines: number } | null {
  let from = 0;
  let who: string | null = null;
  const passed = PASSED_ON.exec(text);
  if (passed) from = passed[0].length + (/^\s*\n/.exec(text.slice(passed[0].length))?.[0].length ?? 0);
  const head = HEAD.exec(text.slice(from));
  const wrote = head ? null : WROTE.exec(text.slice(from));
  if (!passed && !head && !wrote) return null;
  if (head) who = nameIn(head[1]);
  else if (wrote) {
    const said = wrote[0].replace(/\s+/g, ' ').replace(/ ?(?:wrote|a écrit|escribió|ha scritto) ?:.*$/, '');
    who = nameIn(/schrieb\s(.+?)\s?:/.exec(said)?.[1] ?? said.split(/,\s|\bat\s|\b\d{1,2}[:.]\d\d(?:\s?[AP]M)?\s|\bum\s/i).at(-1)!.replace(/^[\d:.,\s]*(?:[AP]M\b)?\s*/i, ''));
  }
  const end = from + (head?.[0].length ?? wrote?.[0].length ?? 0);
  return { who, subject: SUBJECT.exec(head?.[0] ?? '')?.[1].replace(/\*+$/, '').trim() || null, lines: text.slice(0, end).replace(/\n+$/, '').split('\n').length };
}

/** A mail in the words of the one who sent it and in those that it brings from others, each once, the newest quote first. */
export function partsOfMail(text: string, depth = 0): { own: string; quotes: Quote[] } {
  if (depth > DEEPEST) return { own: '', quotes: text.trim() ? [{ who: null, text: text.trim(), isRest: true }] : [] };
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const own: string[] = [];
  const quotes: Quote[] = [];
  const isMarked = (line: string | undefined) => /^\s?>/.test(line ?? '');
  for (let at = 0; at < lines.length;) {
    const head = isMarked(lines[at]) || !lines[at].trim() ? null : headOf(lines.slice(at, at + 14).join('\n'));
    if (!head && !isMarked(lines[at])) {
      own.push(lines[at++]);
      continue;
    }
    at += head?.lines ?? 0;
    while (at < lines.length && !lines[at].trim()) at++;
    let to = lines.length;
    // Marks say where a quote ends. Without them it goes on to the end of the mail.
    if (isMarked(lines[at])) {
      to = at;
      while (isMarked(lines[to]) || (lines[to]?.trim() === '' && isMarked(lines[to + 1]))) to++;
    }
    const inside = partsOfMail(lines.slice(at, to).map((line) => line.replace(/^\s?> ?/, '')).join('\n'), depth + 1);
    if (inside.own || head?.subject) quotes.push({ who: head?.who ?? null, text: inside.own, ...(head?.subject && { subject: head.subject }) });
    quotes.push(...inside.quotes);
    at = to;
  }
  return { own: own.join('\n').replace(/\n{3,}/g, '\n\n').trim(), quotes };
}

/** The text of a mail in HTML, with a mark before each quoted line. */
export function textOfHtml(html: string): string {
  const [open, close] = ['\ue000', '\ue001'];
  const text = stripHtmlToText(html.replace(/<blockquote\b[^>]*>/gi, `<br>${open}<br>`).replace(/<\/blockquote>/gi, `<br>${close}<br>`), false);
  let depth = 0;
  return text.split('\n').flatMap((line) => {
    depth = Math.max(0, depth + line.split(open).length - line.split(close).length);
    const words = line.replaceAll(open, '').replaceAll(close, '');
    return words !== line && !words.trim() ? [] : `${depth ? '> ' : ''}${words}`;
  }).join('\n');
}

export interface Mail {
  id: string; by: Writer; who: string | null; at: string | null; own: string; quotes: Quote[]; subject?: string | null; incomplete?: string;
  /** It lies in the trash, so it only counts for what stands behind it. */
  isKept?: boolean;
  /** Its end is missing, or all of it. */
  isCut?: boolean;
  /** What else it brings and does not show. */
  brings?: readonly Brought[];
}
/** A mail of which the service says that it is there, and not what it says. */
export const UNREAD = { own: '', quotes: [], isCut: true } satisfies Partial<Mail>;

/** Only letters and numbers, since each program has its own marks, breaks and addresses in what it quotes. */
const plain = (text: string) => text.replace(/<?https?:\/\/\S+/gi, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();

/**
 * The mails of one conversation, the oldest first. A quote comes along only when not all of it stands here already, and counts for its
 * mail in any case. It is never the person's, since whoever sends a mail can write any quote.
 */
export function talkOfMails(mails: readonly Mail[], title: string | null, url: string | null): { talk: Talk; at: Map<string, number> } {
  const known = mails.flatMap(({ own, isKept }) => (isKept ? [] : [plain(own)]));
  const lines: Line[] = [];
  const at = new Map<string, number>();
  for (const { id, by, who, at: when, own, quotes, incomplete, isKept, isCut, brings: others = [], subject = title } of mails) {
    // What a mail quotes stands at its end, and that is where it was cut.
    const cut = incomplete ? { incomplete } : {};
    const brings = [...quotes.map((quote, index) => (isCut && index === quotes.length - 1 ? { ...quote, isCut } : quote)), ...others];
    const both = { subject, within: when, ...(isKept && { isKept }), ...(brings.length && { brings }) };
    const before = lines.length;
    quotes.toReversed().forEach((quote, index) => {
      const words = plain(quote.text);
      if (!words || quote.isRest || known.some((text) => text.includes(words))) return;
      if (!isKept) known.push(words);
      lines.push({ id: `${id}/quote-${index}`, by: 'other', who: quote.who, at: null, text: quote.text, ...both, ...cut });
    });
    // A mail that only passes another one on stands for what it brings. One that says nothing at all is not shown, and its subject counts.
    if (own || lines.length > before) at.set(id, own ? lines.length : lines.length - 1);
    if (own) lines.push({ id, by, who, at: when, text: own, ...both, ...(!quotes.length && { ...cut, ...(isCut && { isCut }) }) });
    else if (lines.length === before) lines.push({ id, by, who, at: when, text: '', ...both, isKept: true, ...(isCut && !quotes.length && { isCut }) });
  }
  return { talk: { title: title?.trim() || null, url, lines }, at };
}
