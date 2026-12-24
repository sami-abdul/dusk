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
/** With the code of its country a phone number has at least so many. */
export const PHONE_DIGITS = 10;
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
  hi hey hello hallo hej hoi moin servus hola ola olá oi ciao salut bonjour bonsoir coucou buongiorno buonasera salam salaam assalam assalamu assalamualaikum o u alaikum alaykum walaikum jee ji namaste merhaba selam привет
  good morning afternoon evening night guten morgen tag abend buenos buenas días dias tardes noches bom boa dia tarde noite buon giorno bon
  thanks thank thx ty tysm you so much very many a lot again danke dank vielen besten gracias muchas merci beaucoup grazie mille obrigado obrigada muito bedankt shukriya jazakallah
  please kindly pls plz bitte dear all team everyone everybody folks guys there and but also now then
  ok okay yes yeah yep yup no nope sure sorry great nice perfect awesome cool well done bravo congrats congratulations happy birthday welcome fyi attn`));

/** What one does with a person: "Can you ask @Riley?" */
const VERBS = words(`
  add alert ask assist block brief bring call catch chase consult contact convince copy cover drive drop email fetch find follow forward get help hire inform introduce
  invite involve join know leave loop meet mention message miss need notify nudge pay phone pick ping reach remind remove replace report see send show support tag take
  teach tell text trust update visit want warn`);
const VERB_FORMS = VERBS.map((verb) => (verb.endsWith('e') ? `${verb.slice(0, -1)}(?:e|es|ed|ing)` : `${verb}(?:s|ed|ing)?`)).join('|');
/** "Can you ask @Riley?", "Who goes with @Riley?" and "Where's @Riley?" speak of Riley. A word too many here only leaves open whom it is for. */
const SPEAKS_OF_RE = new RegExp(`(?:[&+]|['’]s|(?<!\\p{L})(?:(?:${VERB_FORMS})(?:\\s+(?:off|out|up))?|(?:is|was)\\s+(?:he|it|she|that|this)|${words(`
  about after against and around at because before behind besides between brought by caught cc during except for found from gave given got had has have heard hows if in
  into is knew known left like met near not of on only or over paid saw seen sent shown since taken than thank through to told took towards under until via was what when
  where wheres who whos whether with without a à an avec bei con de del di für mit par para per por pour von zu`).join('|')}))$`, 'iu');
/** The mention is all that the verb before it has: "Can you train @Riley?" */
const HAS_NO_OBJECT_RE = /(?<!\p{L})(?:can|could|did|do|does|should|will|would)(?:n['’]?t)?\s+(?:he|i|she|they|we|you|u|(?:any|some)(?:body|one))\s+(?!(?:agree|check|come|confirm|go|reply|respond|share)$)\p{L}+$/iu;
/** "Let me know @Riley", "Any update @Riley?" and "Give me a call @Riley" speak to Riley all the same. */
const OWN_OBJECT_RE = new RegExp(`(?<!\\p{L})(?:(?:let\\s+(?:me|us)|good\\s+to|\\p{L}+n['’]?t)\\s+know|(?:a|an|any|my|no|our|the|your)\\s+(?:${VERBS.join('|')})s?)$|^\\P{L}*updates?$`, 'iu');
/** Without one of these a sentence is in a language that this does not know: "Peux-tu appeler @Riley ?" */
const ENGLISH_RE = new RegExp(`(?<!\\p{L})(?:${words(`
  agreed all and any are at be can come coming could did does done everything for from good got great has have he here how i if is it its let lets my noted of ok okay or
  our please ready see she thank thanks that the their there these they this those to up we what whats when where which who why with would yes you your`).join('|')}|no\\s+(?:need|problem|worries)|updates?|will\\s+do)(?!\\p{L})`, 'iu');

const YOU = '(?:you|u)(?!\\p{L})';
/** A question to the one who is spoken to. */
const ASKS_YOU = `(?:(?:how|what|when|where|which|who|why)\\s+)?(?:are|can|could|did|do|have|should|were|will|would)\\s+${YOU}`;
const NOT = "(?:n['’]?t)?";
/** "@Riley is it ready?" asks Riley. "@Riley is the one with the keys, can you" says something of them. */
const NO_QUESTION = `(?!${NOT}\\s+(?:${YOU}|(?:${words(`
  all any anybody anyone everyone everything he i it my one our she somebody someone that the there these they this those we your`).join('|')})(?!\\p{L})` +
  `(?:(?!\\s-|${ASKS_YOU})[^.,!?;–—\\n\\p{Extended_Pictographic}])*(?:\\?|$)))`;
/** "@Riley and Sam just" */
const AND_MORE = '(?:\\s+(?:&|and|or)(?:\\s+\\p{L}+){1,3})?(?:\\s+(?:already|also|always|finally|just|never|now|only|still))?\\s+';
/** "@Riley is late", "@Riley's van" and "@Riley and I" speak of Riley, as do the words that Urdu and Hindi put behind a name. */
const SPOKEN_OF_RE = new RegExp(`^(?:['’](?:d|ll|s)|\\s+(?:&|and|or)\\s+(?:i|me|my|you)` +
  `|${AND_MORE}(?:asked|asks|brings|cannot|comes|gets|gives|goes|handles|keeps|knows|leads|leaves|makes|needs|said|says|sends|sent\\s+(?:me|us)|takes|thinks|told|wants|works` +
  `|(?:had|has)${NOT}(?!\\s+${YOU})|(?:are|can|could|did|does|is|should|was|were|will|would)${NO_QUESTION}${NOT}|won['’]?t|can['’]?t|may|might|must|ka|ke|ki|ko|ne|se))(?!\\p{L})`, 'iu');
/** "@Riley broke the van, can you drive?" and "@Riley off today, can you" ask everybody. "@Riley fixed it, thanks" can be said to Riley. */
const DID_RE = new RegExp(`^${AND_MORE}(?!(?:as|guys|his|hows|indeed|its|lets|need|pls|plus|sometimes|thanks|this|us|whats|wheres|yes)(?!\\p{L}))(?:\\p{L}+(?:ed|s)` +
  `|have(?!\\s+${YOU})|on\\s+(?:holiday|leave|vacation)|${words(`
  away bought broke brought built busy came coming did drove fell forgot found gave going gone got ill kept late leaving left lost made met off out paid put ran saw sent
  set sick sold spoke took went wrote`).join('|')})(?!\\p{L}).*[\\s,.!;]${ASKS_YOU}`, 'isu');
/** "The deck is ready, @Riley can you print it?" The end of "Give it to @Riley, will you?" asks nothing new. */
const REQUEST_RE = new RegExp(`^[\\s,-]*(?:${ASKS_YOU}\\s+\\p{L}|(?:please|kindly|pls|plz)(?!\\p{L}))`, 'iu');

const SENTENCE_END = '[.!?\\n;:\\]。！？؟\\p{Extended_Pictographic}]';
const SENTENCE_END_RE = new RegExp(SENTENCE_END, 'u');
const ENDS_SENTENCE_RE = new RegExp(`^[ \\t,]*(?:${SENTENCE_END}|$)`, 'u');
/** So many characters on each side of a mention say whom it speaks to. */
const NEAR = 500;

/**
 * Whether a mention at this place speaks to the one it names. It does when it opens a sentence or closes one, when only
 * words that call somebody stand before it, and when a request follows it. In doubt it does not: a question that nobody
 * is asked by name stays one to everybody, and the user sees it.
 */
function isAddressed(text: string, start: number, end: number, isChoice: boolean): boolean {
  const before = text.slice(Math.max(0, start - NEAR), start).replace(MENTION_RE, ' ').split(SENTENCE_END_RE).at(-1)!.trimEnd();
  const after = text.slice(end, end + NEAR);
  if (SPOKEN_OF_RE.test(after) || DID_RE.test(after)) return false;
  if ((SPEAKS_OF_RE.test(before) || HAS_NO_OBJECT_RE.test(before)) && !OWN_OBJECT_RE.test(before)) return false;
  if (REQUEST_RE.test(after)) return true;
  // "Who brings it, @Riley or @Sam?"
  if (isChoice) return false;
  return (before.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).every((word) => CALLING.has(word)) || (ENDS_SENTENCE_RE.test(after) && ENGLISH_RE.test(before));
}

/** Several in a row are spoken to as one: "@Riley, @Sam and @Lee, can you". */
const BETWEEN_RE = /^[^\S\n]*(?:(?:[,&+/]|and|e|et|or|oder|ou|und|y)[^\S\n]*)*$/iu;
const CHOICE_RE = /^\W*(?:or|oder|ou)\W*$/iu;

export function mentionsIn(text: string): Mention[] {
  const found = [...text.matchAll(MENTION_RE)].map((match) => ({ digits: match[1], start: match.index, end: match.index + match[0].length }));
  const mentions: Mention[] = [];
  while (mentions.length < found.length) {
    const first = mentions.length;
    let last = first;
    while (last + 1 < found.length && BETWEEN_RE.test(text.slice(found[last].end, found[last + 1].start))) last++;
    const isChoice = last > first && CHOICE_RE.test(text.slice(found[last - 1].end, found[last].start));
    const isTo = isAddressed(text, found[first].start, found[last].end, isChoice);
    mentions.push(...found.slice(first, last + 1).map(({ digits }) => ({ digits, isAddressed: isTo })));
  }
  return mentions;
}

/** The text with a name for each mention that `nameOf` knows. The others stay as they are written. */
export const withNames = (text: string, nameOf: (digits: string) => string | null): string =>
  text.replace(MENTION_RE, (whole, digits: string) => {
    const name = nameOf(digits);
    return name ? `@${name}` : whole;
  });

/** "Thanks @Riley! Who can send me the file?" */
const ASKS_ALL_RE = /^\P{L}*(?:(?:and|but|so)\s+)?who(?!\p{L})|(?<!\p{L})(?:all|any|both|each|one|some)\s+of\s+(?:us|you)(?!\p{L})/iu;
/** "Thanks @Riley! Can somebody send me the file?" */
const ASKS_ANYBODY_RE = /(?:^|[.,!?;\n]\s*|(?<!\p{L})(?:can|could|did|does|has|is|was|will|would)\s+)(?:any|every|some)(?:body|one)(?!\p{L})/iu;

/**
 * Whom the mentions in a message speak to. `isOwn` says of an ID whether it is the person's own, null when nobody can
 * tell, and undefined for a number that is no ID. Undefined when the message speaks to everybody, or nobody can tell.
 */
export function speaksTo(text: string, isOwn: (digits: string) => boolean | null | undefined): 'you' | 'others' | undefined {
  const mentions = mentionsIn(text).map((mention) => ({ ...mention, own: isOwn(mention.digits) }));
  if (mentions.some(({ own }) => own)) return 'you';
  if (mentions.some(({ own }) => own === null) || !mentions.some(({ own, isAddressed }) => own === false && isAddressed)) return undefined;
  const isForAll = ASKS_ANYBODY_RE.test(text) || text.split(SENTENCE_END_RE).some((sentence) => ASKS_ALL_RE.test(sentence) && mentionsIn(sentence).length === 0);
  return isForAll ? undefined : 'others';
}
