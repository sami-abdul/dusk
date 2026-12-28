import { decodeHtmlEntities, looksLikeHtml, stripHtmlToText } from '../collectors/comms.js';

/**
 * What somebody wrote in a mail, as plain text: without the mail they answer, which the person wrote themself, and
 * without anything that a page could load or run. A mail can have megabytes, so every step here goes through it once.
 */

/** Drops everything from each `opening` to the next `closing`. One that nothing closes ends the search. */
function without(html: string, opening: RegExp, closing: RegExp): string {
  let kept = '';
  let from = 0;
  for (let start = opening.exec(html); start; start = opening.exec(html)) {
    closing.lastIndex = opening.lastIndex;
    if (!closing.exec(html)) break;
    kept += html.slice(from, start.index);
    from = opening.lastIndex = closing.lastIndex;
  }
  opening.lastIndex = closing.lastIndex = 0;
  return kept + html.slice(from);
}

/** Outlook puts the mail it answers below one of these, with nothing around it. */
const OUTLOOK_QUOTE = /<(?:div|hr)\b[^<>]{0,400}\bid=["']?(?:x_)*(?:appendonsend|divRplyFwdMsg)\b/i;
/**
 * What mail programs write above such a mail as text: its sender, on the next line its time, and then whom it went to or
 * its subject. A person can write the first two themself, about a journey for example, and so can a form on a website.
 */
const HEADER_BLOCK = new RegExp(String.raw`^\*?(?:From|Von|De|Da|Van|Från|Fra)\s?:\*?\s.{1,300}\n+\*?` +
  String.raw`(?:Sent|Date|Gesendet|Datum|Enviado(?: el)?|Fecha|Envoyé|Inviato|Data|Verzonden|Skickat|Sendt)\s?:.{0,300}\n+\*?` +
  String.raw`(?:To|Cc|Bcc|Reply-To|Subject|Importance|An|Betreff|Para|Asunto|À|A|Objet|Oggetto|Assunto|Aan|Onderwerp|Till|Ämne|Til|Emne|Kopie)\s?:`, 'im');
const ORIGINAL = /^\s?-{3,}\s?(?:Original Message|Ursprüngliche Nachricht|Mensaje original|Message d'origine|Messaggio originale|Oorspronkelijk bericht)\s?-{3,}/im;
/** The line above a quoted mail that says who wrote it and when. In any language, Gmail's names the address. It ends in a colon, Zoho's in dashes. */
const ATTRIBUTION = new RegExp(String.raw`^(?=.*\d)(?:-{2,}\s?)?(?:.{0,300}<[^\s<>@]{1,100}@[^\s<>]{1,200}>.{0,60}|` +
  String.raw`(?:On|Am|Le|El|Il|Em|Op)\s.{6,300}\b(?:wrote|schrieb|a écrit|escribió|ha scritto|escreveu|schreef)\b.{0,200}?)\s?(?::|-{2,})$`, 'i');

function withoutQuotedLines(text: string, hadQuote: boolean): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  /** Whether the next line that says something is quoted, or there is none. Read from the end, so each line is seen once. */
  let quoteFollows = true;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    if (line.startsWith('>')) {
      quoteFollows = true;
      continue;
    }
    // A long one is broken over two lines, and its end alone says whose it is.
    if (line.length > 0 && line.length <= 600 && (quoteFollows || hadQuote)) {
      const both = `${lines[index - 1]?.trim() ?? ''} ${line}`;
      if (ATTRIBUTION.test(line)) continue;
      if (both.length <= 600 && /^(?:On|Am|Le|El|Il|Em|Op)\s/i.test(both) && ATTRIBUTION.test(both)) {
        index--;
        continue;
      }
    }
    kept.push(lines[index]);
    if (line) quoteFollows = false;
  }
  return kept.reverse().join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A mail that was passed on is what its sender wants read, so nothing of it goes. */
const isForward = (subject: string) => /^\s*(?:fwd?|wg|tr|rv|enc|doorst)\s*:/i.test(subject);

/** The text of a mail, from its HTML or from plain text. */
export function mailText(content: string, subject: string): string {
  const isHtml = looksLikeHtml(content);
  let html = without(content, /<!--/g, /-->/g);
  for (const name of ['head', 'title', 'style', 'script']) html = without(html, new RegExp(`<${name}\\b[^<>]*>`, 'gi'), new RegExp(`</${name}\\s*>`, 'gi'));
  const read = (part: string, dropQuotes: boolean) => (isHtml ? stripHtmlToText(part, dropQuotes) : decodeHtmlEntities(part).replace(/\r\n?/g, '\n').trim());
  if (isForward(subject)) return read(html, false);
  const below = isHtml ? OUTLOOK_QUOTE.exec(html)?.index ?? html.length : html.length;
  let text = read(html.slice(0, below), true);
  const cut = Math.min(...[HEADER_BLOCK, ORIGINAL].map((quote) => quote.exec(text)?.index ?? text.length));
  text = withoutQuotedLines(text.slice(0, cut), /<blockquote\b/i.test(html) || cut < text.length || below < html.length);
  // Somebody who answers inside the quoted mail alone still said something.
  return text || read(html, false);
}
