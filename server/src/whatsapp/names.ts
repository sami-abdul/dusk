/**
 * Which of the texts that WhatsApp keeps in the place of a name is one.
 *
 * WhatsApp also writes its own notes there, such as `+GIDDu8IGIAE=`: a small protobuf message in base64, with
 * times in it. And it writes IDs. Since 2025 a person has two: the phone number, and a "linked ID" of 14 or 15
 * digits, which says nothing to anybody.
 */

/** The marks that WhatsApp puts around a name or a number. Nobody sees them. */
const INVISIBLE_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const BASE64_RE = /^(\+?)([A-Za-z\d+/_-]{2,}={0,2})$/;
/** Phone numbers are shorter, and are written with a plus or in groups. */
export const LINKED_ID_DIGITS = 14;
/** With the server it belongs to, or the bare digits of a linked ID. */
const ID_RE = new RegExp(`^\\+?\\d[\\d.:-]*@[a-z.]+$|^\\d{${LINKED_ID_DIGITS},}$`, 'i');
const NUMBER_RE = /^\+?[\d\s().\u2010-\u2015-]+$/;

/** What a field of a protobuf message holds: a time in seconds, something else, or nothing that can be read. */
function readField(bytes: Uint8Array, start: number): { end: number; isTime: boolean } | null {
  let at = start;
  const varint = (): number | null => {
    let value = 0;
    for (let scale = 1; at < bytes.length && scale < 2 ** 64; scale *= 128) {
      const byte = bytes[at++];
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
    }
    return null;
  };
  const tag = varint();
  if (tag === null || tag < 8) return null;
  const kind = tag % 8;
  if (kind === 0) {
    const value = varint();
    return value === null ? null : { end: at, isTime: value > 1_400_000_000 && value < 4_000_000_000 };
  }
  const size = kind === 1 ? 8 : kind === 5 ? 4 : kind === 2 ? varint() : null;
  return size === null || at + size > bytes.length ? null : { end: at + size, isTime: false };
}

/** Whether a text is one of WhatsApp's own notes. Somebody may be called `+Love`, and nobody `+GIDDu8IGIAE=`. */
export function isWhatsAppCode(text: string): boolean {
  const [, plus, code] = BASE64_RE.exec(text) ?? [];
  if (!code || /^\d+$/.test(code)) return false;
  const padded = code.endsWith('=');
  if (plus && padded && code.length >= 8) return true;
  const bytes = Buffer.from(code, 'base64');
  let hasTime = false;
  for (let at = 0; at < bytes.length;) {
    const field = readField(bytes, at);
    if (!field) return false;
    hasTime ||= field.isTime;
    at = field.end;
  }
  return hasTime || (Boolean(plus) && padded);
}

/** The name in what WhatsApp keeps, without its invisible marks. Empty for a note or an ID. */
export function whatsappName(value: unknown): string {
  const text = typeof value === 'string' ? value.replace(INVISIBLE_RE, '').trim() : '';
  return ID_RE.test(text) || isWhatsAppCode(text) ? '' : text;
}

/** WhatsApp keeps the number in the name's place when nobody saved a name, also with hyphens that do not break. */
export const isNumber = (name: string): boolean => NUMBER_RE.test(name);

/** How somebody shows of whom only the ID is known. Its end tells them from the next one. */
export const unnamedMember = (digits: string): string => (digits ? `Group member ${digits.slice(-4)}` : 'Group member');
const isUnnamedMember = (name: string): boolean => /^Group member(?: \d{4})?$/.test(name);
/** Whether a stored name may give way to a better one, since it is WhatsApp's or was made here for want of one. */
export const isNoName = (name: string): boolean => !whatsappName(name) || isUnnamedMember(name);

/** A mention as it stands in a text: the digits of an ID behind the sign. An address such as `info@123456.example` is none. */
const MENTION_RE = /(?<![\p{L}\p{N}._%+-])@\u2068?\+?(\d{6,20})\u2069?(?![\p{L}\p{N}@])/gu;

export interface Mention {
  /** The digits of the ID. */
  digits: string;
  /** Whether it stands where one speaks to somebody, and not of them. */
  isAddressed: boolean;
}

const words = (list: string) => list.trim().split(/\s+/);

/** "Hi @Riley", "Thank you so much @Riley" and "Ok, now @Riley" call Riley. "If @Riley" and "Tomorrow @Riley" do not. */
const CALLING = new Set(words(`
  hi hey hello hallo hej hoi moin servus hola ola olá oi ciao salut bonjour bonsoir coucou buongiorno buonasera salam salaam namaste merhaba selam привет
  good morning afternoon evening night guten morgen tag abend buenos buenas días dias tardes noches bom boa dia tarde noite buon giorno bon
  thanks thank thx ty tysm you so much very many a lot again danke dank vielen besten gracias muchas merci beaucoup grazie mille obrigado obrigada muito bedankt
  please pls plz bitte dear all team everyone everybody folks guys there and but also now then
  ok okay yes yeah yep yup no nope sure sorry great nice perfect awesome cool well done bravo congrats congratulations happy birthday welcome fyi attn`));

/** "Can you ask @Riley?" and "Who goes with @Riley?" speak of Riley. */
const SPEAKS_OF_RE = new RegExp(`(?<!\\p{L})(?:${words(`
  about ask asked asking add added and at before behind between by call called cc contact contacted email emailed for from give gave given got has have heard help helped
  if in include inform informed invite invited is know knows like meet message messaged met near of on or paid pay phone phoned ping reach reached remind reminded
  see seen saw send sent tell than text texted that to told towards via was what when where who whether with without`).join('|')})$`, 'iu');
/** "@Riley is late", "@Riley's van" and "@Riley and I" do too. "@Riley is it ready?" speaks to Riley. */
const SPOKEN_OF_RE = new RegExp(`^(?:['’]s(?!\\p{L})|\\s+(?:(?:and|&|or)\\s+(?:i|me|my|you)|said|says|told|asked|asks|wants|needs|knows|sent\\s+(?:me|us)|` +
  `(?:is|was|has|had|will|would|can|could|should|does|did)(?:n['’]?t)?(?!\\s+(?:you|u|it|this|that|these|those|there|the|your|my|our|we|he|she|they|i|any|anyone|all|everything|everyone)(?!\\p{L}))|` +
  `won['’]?t|can['’]?t|may|might|must)(?!\\p{L}))`, 'iu');
/** "The deck is ready, @Riley can you print it?" */
const REQUEST_RE = /^[\s,&+-]*(?:please|pls|plz|(?:(?:when|what|where|why|how|which|who)\s+)?(?:can|could|would|will|are|were|do|did|have|should)\s+(?:you|u))(?!\p{L})/iu;

const SENTENCE_END = '.!?\\n;:\\]。！？؟\\p{Extended_Pictographic}';
const LAST_SENTENCE_RE = new RegExp(`[^${SENTENCE_END}]*$`, 'u');
const ENDS_SENTENCE_RE = new RegExp(`^[ \\t,&+]*(?:[${SENTENCE_END}]|$)`, 'u');

/**
 * Whether a mention at this place speaks to the one it names. It does when it opens a sentence or closes one, when only
 * words that call somebody stand before it, and when a request follows it.
 */
function isAddressed(text: string, start: number, end: number): boolean {
  // Several in a row are one: "@Riley @Sam can you".
  const sentence = LAST_SENTENCE_RE.exec(text.slice(0, start).replace(MENTION_RE, ' '))![0].replace(/[\s,&+]+$/, '');
  const after = text.slice(end).replace(MENTION_RE, ' ');
  if (SPEAKS_OF_RE.test(sentence) || SPOKEN_OF_RE.test(after)) return false;
  const before = sentence.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return before.every((word) => CALLING.has(word)) || REQUEST_RE.test(after) || ENDS_SENTENCE_RE.test(after);
}

export function mentionsIn(text: string): Mention[] {
  return [...text.matchAll(MENTION_RE)].map((match) => ({
    digits: match[1], isAddressed: isAddressed(text, match.index, match.index + match[0].length),
  }));
}

/** The text with a name for each mention that `nameOf` knows. The others stay as they are written. */
export const withNames = (text: string, nameOf: (digits: string) => string | null): string =>
  text.replace(MENTION_RE, (whole, digits: string) => {
    const name = nameOf(digits);
    return name ? `@${name}` : whole;
  });

/**
 * Whom the mentions in a message speak to. `isOwn` says of an ID whether it is the person's own, null when nobody can
 * tell, and undefined for a number that is no ID. Undefined when the message speaks to everybody, or nobody can tell.
 */
export function speaksTo(text: string, isOwn: (digits: string) => boolean | null | undefined): 'you' | 'others' | undefined {
  const mentions = mentionsIn(text).map((mention) => ({ ...mention, own: isOwn(mention.digits) }));
  if (mentions.some(({ own }) => own)) return 'you';
  if (mentions.some(({ own }) => own === null)) return undefined;
  return mentions.some((mention) => mention.own === false && mention.isAddressed) ? 'others' : undefined;
}
