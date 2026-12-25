/**
 * Who is who in Comms: groups stored conversations into people, over all channels.
 *
 * Inside one workspace, two conversations are one person on hard evidence only: the same email
 * address, the same phone number, or the same full name of two words or more, with its numbers. A first
 * name is no evidence, and a group chat is never a person. When the evidence does not decide, there are
 * two rows.
 */

import type {
  CommsChannelGroup, CommsLastLine, CommsNextMove, CommsPerson, CommsPersonConversation, CommsSendWay,
} from './contracts/comms.js';
import { inGroup } from './groups.js';
import { beforeCut } from './long-text.js';
import { plainWords } from './markdown.js';
import { isOnItsWay, isPendingDraft, isWaitingOnOperator } from './sorting.js';
import type { CommsItem, CommsMessage } from './types.js';
import { isWhatsAppMacConversation, WHATSAPP_MAC_KEY_PREFIX, whatsappPhoneFromChatId } from './whatsapp.js';

const LINK_RE = /\b(?:https?:\/\/|www\.)\S*/gi;

/** Whether a message holds a question mark. Inside a link, a "?" with a letter or a digit behind it is none: "/doc?id=7". */
export function hasQuestionMark(text: string): boolean {
  return /[?？؟]/.test(text.replace(LINK_RE, (link) => link.replace(/\?(?=[\p{L}\p{N}])/gu, '')));
}

export function normalizeChannelGroup(channel: string): CommsChannelGroup {
  const low = channel.toLowerCase();
  if (low === 'slack') return 'Slack';
  if (low.includes('whatsapp')) return 'WhatsApp';
  if (low.includes('missive')) return 'Missive';
  if (low.includes('outlook') || low.includes('mail') || low.includes('zoho') || low.includes('gmail')) return 'Email';
  if (low.includes('call') || low.includes('fathom')) return 'Calls';
  return 'Other';
}

/** What grouping needs from one conversation. The server keeps these rows, so a change re-reads one. */
export interface CommsRow {
  itemId: string;
  workspace: string;
  kind: CommsPersonConversation['kind'];
  channelGroup: CommsChannelGroup;
  /** The name as the channel or the agent gives it, without the labels Dusk adds. */
  name: string;
  /** The same name in one spelling, with its numbers, when it is a person's full name. */
  fullName: string | null;
  /** The words of the name, without labels such as "via Support". Empty for an address or a number. */
  nameWords: string[];
  /** Email addresses and phone numbers of the other side. */
  addresses: string[];
  /** For a group chat or a channel: what identifies it. */
  group: string | null;
  /** A direct message channel that files one conversation per message. */
  directChat: string | null;
  /** The same for every row of one chat or one mail thread. */
  chatKey: string;
  /** Null for a draft that was replaced or dropped: it belongs to a person but is not listed. */
  conversation: CommsPersonConversation | null;
  /** When something last happened in it, for sorting. */
  time: number;
  /** When a draft was written. It answers nothing that came later. */
  writtenAt: number | null;
  /** When an answer from here closed it. */
  answeredAt: number | null;
  /** When the operator put it away. */
  putAwayAt: number | null;
  lastLine: CommsLastLine | null;
  waitingSince: string | null;
}

const PERSON_ID_PREFIX = 'person_';
const ADDRESS_BREAK_RE = /[\s<>"'(),:;]+/;
const LAST_LINE_CHARS = 160;
/** What is longer is cut before it is read as a name. */
const NAME_CHARS = 300;

// Addresses that carry many people's names, such as a tracker's notifications.
const RELAY_ADDRESS_RE =
  /(?:^|[._+-])(?:no[._-]?reply|do[._-]?not[._-]?reply|notifications?|notify|alerts?|automated|mailer[._-]?daemon|postmaster|bounces?|updates?|newsletter|digest|invitations?|messages?)(?:[._+-]|@)/;

/** Whether an address belongs to a machine that writes for many people. */
export const isRelayAddress = (address: string) => RELAY_ADDRESS_RE.test(address);

// A day or a time is no part of a name: "2026-12-17", "17.12.", "12/24/26" and "17-12-2026".
const DAY_RE =
  /(?<![\p{L}\p{N}]|\p{N}[.\/\p{Pd}])(?:\d{4}([\s.\/\p{Pd}])\d\d?\1\d\d?|\d\d?([.\/\p{Pd}])\d\d?\2(?:\d{4}|\d\d)|\d\d?\.\d\d?\.?)(?![\p{L}\p{N}]|[.\/\p{Pd}]\p{N})/gu;
// "14:30", "2:30pm", "9-10:30", "14:30-15:00" and "1:1".
const TIME_RE = /(?<![\p{L}\p{N}])(?:\d\d?\p{Pd})?\d\d?:\d\d?(?::\d\d)?(?:\p{Pd}\d\d?(?::\d\d)?)?(?!\p{N})(?:\s?(?:[ap]m|h|uhr)(?!\p{L}))?/giu;
// Nor is what can be a phone number: seven digits or more that stand together, unless they begin with a year as in
// "2024-0012". Behind ten of them a bracket or a dash between blanks begins something new.
const digitsAfter = (first: string, least: number) => new RegExp(
  String.raw`(?<![\p{L}\p{N}]|\p{N}[.\/\p{Pd}])${first}(?:[\s.\/()\p{Pd}]{0,3}\p{Nd}){${least},10}(?:[\s.\/\p{Pd}]{0,2}\p{Nd})*`, 'gu');
// Those with a sure beginning go first, so "12 0170 0000001" keeps the 12.
const YEAR = String.raw`(?:19|20)\d\d`;
const PHONE_NUMBERS = [digitsAfter('[+0]', 8), digitsAfter(String.raw`(?<!(?<!\p{N})${YEAR}\s)(?!${YEAR}(?!\d))\p{Nd}`, 6)];
// "Dana Reyes (Northwind)", "Dana via Support" and "Dana of Northwind" name Dana. The rest is a label.
const LABEL_SIGNS = String.raw`[([{|@•·:]|\s[-–—]\s`;
const LABEL_WORDS = String.raw`\s(?:via|from|at|of)\s`;
const NAME_LABEL_RE = new RegExp(String.raw`^([^\p{L}]*\p{L}.*?)\s*((?:${LABEL_SIGNS}|${LABEL_WORDS}).*)$`, 'iu');
const LABEL_PARTS_RE = new RegExp(String.raw`${LABEL_SIGNS}|[)\]}]`, 'u');
// "(Unit 12)", "at 12" and "@ 12" in a label. No such number is a part of the name.
const WORDS_IN_BRACKETS_RE = /[([{][^)\]}]*\p{L}[^)\]}]*/gu;
const BEHIND_A_WORD_RE = new RegExp(`(?:${LABEL_WORDS}|@).*$`, 'iu');
/** "12/24" alone in a label is a day more often than two numbers. */
const DAY_IN_LABEL_RE = /^\s*\d\d?\s?\/\s?\d\d?\s*$/;
/** A name between the numbers and signs beside it: "12 - Building Site" and "Building Site #12". */
const BESIDE_NAME_RE = /^((?:[^\p{L}\s]+\s+)*)(.*?)((?:\s+[^\p{L}\s]+)*)$/su;
// "[External] Dana".
const LEADING_LABEL_RE = /^[([{][^)\]}]*[)\]}]\s*/;
// Mail directories write "Reyes, Dana" and "de Vries, Anna". Elsewhere a comma starts a label or the next name.
const LAST_FIRST_RE = /^((?:\p{Ll}+\s+)*[^\s,]+),\s*([^\s,]+(?:\s+[^\s,]+)?)$/u;
// "Dana & Lee", "Dana UND Lee" and "Dana/Northwind". In "Maria E Lopez" the letter is an initial, in capitals nobody knows.
const SEVERAL_NAMES_RE = /[,;/&+]|\s(?:and|und|et|en|och|og)\s/iu;
const SEVERAL_BY_ONE_LETTER_RE = /\s[ye]\s|^[^\p{Ll}]*\s[YE]\s[^\p{Ll}]*$/u;
const words = (list: string) => new Set(list.split(' '));
// "the client", "Uncle Bob" and "Dana WhatsApp" say too little: two of them need not be the same person.
const NOT_A_NAME = words('client clients customer customers contact team group everyone all inbox support office ' +
  'kunde kundin kunden cliente clienta clientes equipo equipe gruppe grupo groupe ' +
  'whatsapp slack missive email mail gmail outlook zoho telegram signal sms ' +
  'phone mobile cell handy work home private privat new old ' +
  'mom mum dad mama papa uncle aunt auntie onkel tante tio tia bhai baji sahab sahib');
// "Dr. Khan" has one name.
const TITLES = words('dr doctor doktor prof professor mr mrs ms miss mx sir madam herr frau hr fr sr sra srta senor senora ' +
  'monsieur madame mme mlle signor signora ing dipl');
// "Abdel Karim", "van Dyke" and "the designer" have one name too. "an" and "my" are names, unless written small.
const NO_NAME_OF_ITS_OWN = words('the our your their der die das den dem el la los las le les il lo het ' +
  'van von de di da do dos du del della al abd abdul abdel abu umm bin ibn bint عبد أبو ابو أم ام بن بنت');
const ARTICLE_RE = /^(?:an|my)\s/;

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

/** One line of at most `max` characters. Cuts on whole ones, so an emoji at the edge stays whole. */
export function clipLine(text: string, max: number): string {
  const line = flat(text.slice(0, max * 4));
  const chars = Array.from(line);
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : line;
}

/** Only the start of a longer message is read for one line. */
const plainText = (text: string): string =>
  plainWords(text.length <= 2_000 ? text : `${text.slice(0, 1_999).replace(/[\ud800-\udbff]$/, '')}…`);
const plainClip = (text: string, max: number): string => clipLine(plainText(text), max);

/** The words of a draft: all that is known of them, without the marks of the code block an agent put it in. */
export const draftWords = (draft: string): string => (beforeCut(draft) ?? draft).replace(/^[ \t]*(?:```|~~~).*$/gm, '');

function looksLikeAddress(word: string): boolean {
  const at = word.indexOf('@', 1);
  return at > 0 && /.\..{2}/.test(word.slice(at + 1));
}

/** The first address in a text. One with two @ is nobody's: "dana@northwind.example@mail.example" may not be Dana's. */
export function emailAddressIn(text: string): string | null {
  const word = text.split(ADDRESS_BREAK_RE).find(looksLikeAddress);
  return word && word.split('@').length === 2 ? word.toLowerCase().replace(/(?<!\.)\.+$/, '') : null;
}

/** The address in a name, or null when it holds none or several people's. */
function onlyAddressIn(text: string): string | null {
  const address = emailAddressIn(text);
  const rest = address ? text.toLowerCase().split(address).join(' ') : '';
  return rest.split(ADDRESS_BREAK_RE).some(looksLikeAddress) ? null : address;
}

/** The digits of a name that is nothing but a phone number. */
function phoneNumberIn(name: string): string | null {
  if (!/^\+?[\d\s().\/-]+$/.test(name.trim())) return null;
  const digits = name.replace(/\D/g, '').replace(/^00/, '');
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/** `Dana Reyes <dana@northwind.example>` without the address, and without the labels Dusk adds. */
/** A call title can carry Markdown marks, email quotes or a long participant list, and keeps the safeguards of `commsDisplayName`. */
function callDisplayName(from: string): string {
  const cleaned = plainText(from.replace(/<[^<>]*>/g, ' ').replace(/\s+\((?:Missive|group)\)$/i, ''));
  const name = flat(cleaned.replace(/"/g, ''));
  return name ? clipLine(name, NAME_CHARS) : commsDisplayName(from);
}

export function commsDisplayName(from: string): string {
  const contact = from.length > NAME_CHARS ? clipLine(from, NAME_CHARS) : from;
  const name = flat(contact.replace(/<[^<>]*>/g, ' ').replace(/\s+\((?:Missive|group)\)$/i, '').replace(/["*`]/g, ''));
  return name || emailAddressIn(contact) || flat(contact);
}

const FOLDED: Record<string, string> = { ß: 'ss', ø: 'o', ł: 'l', đ: 'd', æ: 'ae', œ: 'oe', ı: 'i', '’': "'" };

/** "١٢" is 12. In every script the ten digits follow each other. */
function digitOf(char: string): string {
  const code = char.codePointAt(0)!;
  let zero = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
  return String(code - zero);
}

/** One spelling with and without accents, and of a number. The vowel signs of other scripts stay: they tell names apart. */
const fold = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFKC').toLowerCase()
  .replace(/[ßøłđæœı’]/g, (letter) => FOLDED[letter]).replace(/(?!\d)\p{Nd}/gu, digitOf);

const isNumber = (text: string) => /\p{N}/u.test(text) && !/\p{L}/u.test(text);

/** The words and numbers of a text already folded. An initial says little. One character of a script without capitals can be a name. */
const wordsIn = (folded: string) => folded.split(/[^\p{L}\p{M}\p{N}']+/u)
  .filter((word) => /[\p{Lo}\p{N}]/u.test(word) || (/\p{L}/u.test(word) && Array.from(word).length > 1));

/**
 * The names in a name, without a title, each in its words: "Jean-Pierre Dupont" has two, the first of two words.
 * A number beside them is one more. Alone it names nobody.
 */
function nameParts(name: string): string[][] {
  const named = fold(name).split(/\s+/).map(wordsIn).filter((part) => part.length > 0);
  const first = named.findIndex((part) => !part.every((word) => isNumber(word) || TITLES.has(word)));
  return first < 0 ? [] : named.filter((part, index) => index >= first || part.every(isNumber));
}

const nameWords = (name: string) => nameParts(name).flat();

/** A name without days, times and phone numbers. A time begins a label: "Dana Reyes 14:30 Uhr". Brackets stay in pairs. */
const withoutOtherNumbers = (name: string) => PHONE_NUMBERS.reduce(
  (text, digits) => text.replace(digits, (found) => found.replace(/[^()]+/g, ' ')), name.replace(TIME_RE, ' : ').replace(DAY_RE, ' '));

const numbersIn = (text: string) => (text.match(/\p{N}+/gu) ?? []).join(' ');

/** The numbers that stand alone in a label, as in "Building Site (12)". They tell two names apart. */
const labelNumbers = (label: string) => label.replace(WORDS_IN_BRACKETS_RE, ' (').replace(BEHIND_A_WORD_RE, '').split(LABEL_PARTS_RE)
  .filter((part) => isNumber(part) && !DAY_IN_LABEL_RE.test(part)).map(numbersIn).join(' ');

/** Whether a label tells a name apart from the same one without it, as "(2)" does, and "(Design)" and "(14:30)" do not. */
export const labelTellsApart = (label: string): boolean => labelNumbers(withoutOtherNumbers(label)) !== '';

/** The name without its label, and what stands beside it without a letter, such as a number. All empty for an address. */
function ownName(name: string): [before: string, own: string, behind: string] {
  if (emailAddressIn(name)) return ['', '', ''];
  const plain = withoutOtherNumbers(name.slice(0, NAME_CHARS)).trim();
  const [lead = ''] = LEADING_LABEL_RE.exec(plain) ?? [];
  const rest = plain.slice(lead.length);
  const [, named = rest, label = ''] = NAME_LABEL_RE.exec(rest) ?? [];
  const [, before, own, behind] = BESIDE_NAME_RE.exec(named)!;
  return [`${labelNumbers(lead)} ${before}`, own, `${behind} ${labelNumbers(label)}`];
}

/** A full name without its numbers. */
export const withoutNumbers = (fullName: string): string => fullName.split(' ').filter((word) => !isNumber(word)).join(' ');

const isNameOfItsOwn = (part: readonly string[]) => !part.every((word) => isNumber(word) || NO_NAME_OF_ITS_OWN.has(word));

/**
 * One person's name as others say it: without its label, and with the given name first. Null for words that are no such name,
 * as in "The Boss", "Support" or "Dana & Lee".
 */
export function spokenName(name: string, channelGroup: CommsChannelGroup = 'Other'): string | null {
  // WhatsApp's mark for a name people gave themselves. It can stand behind their number. Anyone can call themselves Dana Reyes.
  if (name.length > NAME_CHARS || /^[^\p{L}]*~/u.test(name) || name.endsWith('…')) return null;
  const [before, own, behind] = ownName(name);
  const turned = channelGroup === 'Email' || channelGroup === 'Missive' ? LAST_FIRST_RE.exec(own) : null;
  const said = turned ? `${turned[2]} ${turned[1]}` : own;
  const plain = flat(`${before} ${said} ${behind}`);
  if (SEVERAL_NAMES_RE.test(plain) || SEVERAL_BY_ONE_LETTER_RE.test(said) || ARTICLE_RE.test(said)) return null;
  const parts = nameParts(plain);
  const names = parts.filter(isNameOfItsOwn).length;
  const isOneWord = parts.filter((part) => !part.every(isNumber)).length === 1;
  return (names > 1 || (names === 1 && isOneWord)) && !parts.flat().some((word) => NOT_A_NAME.has(word))
    ? flat(`${numbersIn(before)} ${said} ${numbersIn(behind)}`) : null;
}

/** The name in one spelling, or null when it is not one person's full name: two words or more. */
export function commsFullName(name: string, channelGroup: CommsChannelGroup = 'Other'): string | null {
  const parts = nameParts(spokenName(name, channelGroup) ?? '');
  return parts.filter(isNameOfItsOwn).length > 1 ? parts.flat().join(' ') : null;
}

/** What a title sets apart. "Call Dana / Reyes Studio" names no Dana Reyes. */
const TITLE_PARTS_RE = /[,;:/|\\()[\]{}<>=@&+!?•·→–—]|\s-+\s/u;

/**
 * A title in the spelling of `commsFullName`, with a space around each word and a slash between its parts.
 * " reply to dana reyes / logo " names someone in full when it holds " dana reyes ".
 */
export function spelledForNames(title: string): string {
  // "Dana Reyes's offer", "Dana Reyes' offer" and "'Dana Reyes' offer".
  const parts = fold(title.replace(TIME_RE, ' / ').replace(DAY_RE, ' / ')).split(TITLE_PARTS_RE).map((part) => wordsIn(part).map((word) => word.replace(/^'+|(?<!')'+s?$/g, '')).join(' ')).filter(Boolean);
  // A number alone goes with what is beside it: "Building Site (12): roof" names "Building Site 12".
  const isApart = (part: string, index: number) => index > 0 && !isNumber(part) && !isNumber(parts[index - 1]);
  return ` ${parts.map((part, index) => (isApart(part, index) ? `/ ${part}` : part)).join(' ')} `;
}

/** Whether some of these names cannot be one person's. "Dana", "D. Reyes" and "Dana Reyes" can be. */
function tellsTwoPeople(names: readonly (readonly string[])[]): boolean {
  const related = (a: readonly string[], b: readonly string[]) =>
    a.length > b.length ? b.every((word) => a.includes(word)) : a.every((word) => b.includes(word));
  return names.some((name, index) => names.slice(index + 1).some((other) => !related(name, other)));
}

/** In a Slack channel only messages that mention the operator are read, so nobody knows whether someone answered. */
export const isSlackChannel = (item: Pick<CommsItem, 'channel' | 'contact' | 'conversationKey' | 'direction'>) => normalizeChannelGroup(item.channel) === 'Slack' &&
  (item.direction === 'outbound_draft' ? item.contact.trim().startsWith('#') : !item.conversationKey?.startsWith('D'));

/** How long a reply that is sent from here waits before it goes out, so that it can be taken back. */
export const REPLY_UNDO_MS = 5_000;

/** What the operator answered from here, also while it is on its way. */
export function answerFromHere({ linkedReply }: Pick<CommsItem, 'linkedReply'>): { text: string; at: string } | undefined {
  return isOnItsWay(linkedReply?.outgoing) ? linkedReply.outgoing : linkedReply?.answer;
}

export function commsNextMove(
  item: Pick<CommsItem, 'channel' | 'contact' | 'conversationKey' | 'direction' | 'state' | 'waitReason' | 'linkedReply'>
): CommsNextMove {
  if (isWaitingOnOperator(item)) return 'you';
  if (isPendingDraft(item)) return 'draft';
  // Sent from here, or a draft the operator confirmed as sent.
  const sent = answerFromHere(item) || (item.direction === 'outbound_draft' && item.state === 'approved');
  if (sent) return isSlackChannel(item) ? 'none' : 'them';
  if (item.direction === 'outbound_draft') return 'none';
  const wroteLast = item.direction === 'waiting_external' || item.waitReason === 'operator_replied';
  return wroteLast && item.state === 'waiting' ? 'them' : 'none';
}

/** Whether an answer from here closed a conversation. It writes its own moment on it, and Archive writes a later one. */
const isClosedByAnswer = (item: Pick<CommsItem, 'state' | 'updatedAt' | 'linkedReply'>) =>
  item.state === 'archived' && item.linkedReply?.answer?.at === item.updatedAt;

/** Whether the operator put a conversation away. Whoever got an answer from here has the next move, and stays on the list. */
export const isPutAway = (item: Pick<CommsItem, 'state' | 'updatedAt' | 'linkedReply'>): boolean =>
  item.state === 'archived' && !isClosedByAnswer(item);

export function commsSendWay(
  item: Pick<CommsItem, 'direction' | 'state' | 'linkedReply' | 'conversationKey'>
): CommsSendWay {
  if (isPendingDraft(item)) return 'draft_by_agent';
  if (item.linkedReply && !item.linkedReply.draftSaved && isWaitingOnOperator(item)) return 'here';
  return isWhatsAppMacConversation(item.conversationKey) ? 'open_app' : 'read_only';
}

// What a log says when it does not know who wrote.
const NO_NAME_RE = /^(?:contact|email|missive|system|teammate|unknown|whatsapp)$/i;
/** Somebody of whom only the end of their ID is known. The words say nothing about who it is. */
const UNNAMED_MEMBER_RE = /^Group member(?: (\d{4}))?$/;
/** Whether a sender is one of these words. Many people can stand behind them, so they are nobody's name. */
export const namesNobody = (sender: string): boolean => NO_NAME_RE.test(sender) || UNNAMED_MEMBER_RE.test(sender);

function groupOf(item: CommsItem, channelGroup: CommsChannelGroup, isSomeoneElse: (sender: string) => boolean): string | null {
  const key = item.conversationKey ?? '';
  if (item.direction === 'outbound_draft') return item.contact.trim().startsWith('#') ? `named:${flat(item.contact)}` : null;
  if (channelGroup === 'Slack') return key.startsWith('D') ? null : `Slack:${key || item.subject}`;
  if (key.startsWith(WHATSAPP_MAC_KEY_PREFIX)) return key.endsWith('@g.us') ? key : null;
  if (channelGroup !== 'WhatsApp' && channelGroup !== 'Missive') return null;
  // A chat log does not say that it is a group. Two people writing in it do. Neither a teammate who
  // answers or comments in a shared inbox nor a machine that posts there is one of them. Whoever writes from one
  // address is one person, whatever number stands in the name.
  const wrote = new Map((item.messages ?? [])
    .filter((message) => !message.isOperator && message.external !== false && !message.automatedEvidence)
    .map(({ sender, address = emailAddressIn(sender) }) => [address ? `${address} ${sender.replace(/\p{N}+/gu, '')}` : sender, sender]));
  const senders = [...wrote.values()].filter((sender) => !NO_NAME_RE.test(sender) && !isSomeoneElse(sender)).map(commsDisplayName);
  const unnamed = new Set(senders.map((sender) => UNNAMED_MEMBER_RE.exec(sender)?.[1] ?? phoneNumberIn(sender) ?? emailAddressIn(sender)).filter(Boolean));
  const named = senders.filter((sender) => !UNNAMED_MEMBER_RE.test(sender));
  return unnamed.size > 1 || tellsTwoPeople(named.map((sender) => nameWords(ownName(sender).join(' ')))) ? key || item.id : null;
}

/** The other side in a mail thread's key, `email:<account>:<subject>:<address or name>`. A subject can hold colons. */
export function mailSender(key: string): string | null {
  const rest = /^email:[^:]*:([^]*)$/.exec(key)?.[1];
  return rest?.includes(':') ? rest.slice(rest.lastIndexOf(':') + 1) : null;
}

function addressesOf(item: CommsItem, channelGroup: CommsChannelGroup): string[] {
  const key = item.conversationKey ?? '';
  const found = new Set<string>();
  const phone = isWhatsAppMacConversation(key)
    ? whatsappPhoneFromChatId(key.slice(WHATSAPP_MAC_KEY_PREFIX.length))
    : phoneNumberIn(item.contact);
  if (phone) found.add(phone);
  // Never the address a reply goes to: that can be a list many people write through.
  const written = onlyAddressIn(item.contact);
  if (written) found.add(written);
  const sender = channelGroup === 'Email' ? mailSender(key) : null;
  if (sender && sender === emailAddressIn(sender) && sender !== key.split(':')[1]) found.add(sender);
  return [...found];
}

function lastLineOf(
  item: CommsItem, name: string, isGroup: boolean, channelGroup: CommsChannelGroup, isSomeoneElse: (sender: string) => boolean
): CommsLastLine | null {
  if (item.direction === 'outbound_draft') {
    const words = item.state === 'approved' && item.sentText?.trim() ? item.sentText : item.fullText || item.preview;
    return { fromYou: true, text: plainClip(draftWords(words), LAST_LINE_CHARS), sender: null, unsent: isPendingDraft(item) };
  }
  const answer = answerFromHere(item)?.text;
  if (answer?.trim()) return { fromYou: true, text: plainClip(answer, LAST_LINE_CHARS), sender: null, unsent: false };
  // A teammate's comment in Missive was never said to them.
  const last = item.messages?.findLast((message) => message.external !== false) ?? item.messages?.at(-1);
  if (!last || channelGroup === 'Calls') {
    const text = plainClip(item.preview, LAST_LINE_CHARS);
    return text ? { fromYou: false, text, sender: null, unsent: false } : null;
  }
  const sender = commsDisplayName(last.sender);
  const named = isGroup || last.external === false || isSomeoneElse(last.sender);
  return {
    fromYou: last.isOperator,
    text: plainClip(last.text, LAST_LINE_CHARS),
    sender: named && !last.isOperator && sender !== name ? sender : null,
    unsent: false,
  };
}

/** What a conversation does not say by itself, and the server knows. */
export interface CommsRowContext {
  /** When their oldest open message came. Without it, their newest one counts. */
  waitingSince?: string | null;
  /** Whether a sender is a teammate or a machine: in the conversation, but not the person. */
  isSomeoneElse?: (sender: string) => boolean;
}

/** The day of a call, as `2026-12-16`. Its record holds no time, and names the day in the file's name. */
export function commsCallDay(item: Pick<CommsItem, 'sourceFile'>): string | null {
  const day = /(?:^|[\\/])(\d{4}-\d{2}-\d{2})-[^\\/]*$/.exec(item.sourceFile ?? '')?.[1];
  return day && Date.parse(day) ? day : null;
}

/** When something last happened in a conversation, sent from here or read from the channel. */
function lastActivityOf(item: CommsItem, isCall: boolean): string {
  if (item.direction === 'outbound_draft') return item.updatedAt;
  const at = answerFromHere(item)?.at ?? item.lastActivityAt ?? item.updatedAt;
  // For a call this is when its file was last written: today, after a copy of the folder. The day in its
  // name can be ahead of that, because it is the day where the call was.
  const day = isCall ? commsCallDay(item) : null;
  if (!day || at.startsWith(day)) return at;
  const noon = `${day}T12:00:00.000Z`;
  return at < noon ? at : noon;
}

export function readCommsRow(
  item: CommsItem, { waitingSince, isSomeoneElse = () => false }: CommsRowContext = {}
): CommsRow {
  const channelGroup = normalizeChannelGroup(item.channel);
  const isDraft = item.direction === 'outbound_draft';
  const next = commsNextMove(item);
  const group = groupOf(item, channelGroup, isSomeoneElse);
  const at = lastActivityOf(item, channelGroup === 'Calls');
  const waits = next === 'you' ? waitingSince ?? item.lastInboundAt ?? at : null;
  const account = item.linkedReply?.from ?? /^email:([^:]+@[^:]+)/.exec(item.conversationKey ?? '')?.[1] ?? null;
  const plainSubject = plainText(item.subject);
  const name = group?.startsWith('Slack:') ? clipLine(plainSubject, NAME_CHARS) || commsDisplayName(item.contact)
    : channelGroup === 'Calls' ? callDisplayName(item.contact)
    : commsDisplayName(item.contact);
  const directChat = !group && !isDraft && channelGroup === 'Slack' && item.conversationKey ? item.conversationKey : null;
  const subject = plainSubject.replace(/ · \d{4}-\d{2}-\d{2}$/, '').replace(/ \(group\)$/, '');
  // A mail whose sender could not be read is filed under the title of its log, which names nobody.
  const isMail = item.conversationKey?.startsWith('email:');
  const sender = isMail ? mailSender(item.conversationKey!) : null;
  const known = !isMail || (sender !== null &&
    (sender === emailAddressIn(sender) || sender === item.contact.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()));
  const kind = isDraft ? 'draft' : channelGroup === 'Calls' ? 'call' : 'chat';
  const putAway = isPutAway(item);
  return {
    itemId: item.id,
    workspace: item.workspace,
    kind,
    channelGroup,
    name,
    fullName: known ? commsFullName(name, channelGroup) : null,
    nameWords: nameWords(ownName(name)[1]).filter((word) => !isNumber(word)),
    addresses: group ? [] : addressesOf(item, channelGroup),
    group,
    directChat,
    // A linked mail account files every mail by itself, and names its thread
    chatKey: directChat ?? (channelGroup !== 'Slack' && item.linkedReply && item.conversationKey ? item.conversationKey : item.id),
    conversation: isDraft && item.state === 'archived' ? null : {
      itemId: item.id,
      kind,
      channel: item.channel,
      channelGroup,
      subject: isDraft || directChat || !subject || subject.toLowerCase() === name.toLowerCase() ? null : clipLine(subject, LAST_LINE_CHARS),
      account,
      lastActivityAt: at,
      next,
      canSend: commsSendWay(item),
      ...(item.groupId === undefined ? {} : { groupId: item.groupId }),
      ...(putAway ? { archived: true as const } : {}),
    },
    lastLine: lastLineOf(item, name, group !== null, channelGroup, isSomeoneElse),
    time: Date.parse(at) || 0,
    writtenAt: isDraft ? Date.parse(item.createdAt) || 0 : null,
    answeredAt: isClosedByAnswer(item) ? Date.parse(item.updatedAt) || 0 : null,
    putAwayAt: putAway ? Date.parse(item.updatedAt) || 0 : null,
    waitingSince: next === 'them' ? at : waits,
  };
}

/** The index of the person each row belongs to. Rows that belong together share the index of the first one. */
function joinRows(rows: readonly CommsRow[]): number[] {
  const parent = rows.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]];
    return index;
  };
  const keyOf = (...parts: string[]) => parts.join('\n');
  const firstWith = new Map<string, number>();
  const join = (index: number, key: string) => {
    const first = firstWith.get(key);
    if (first === undefined) return void firstWith.set(key, index);
    const [a, b] = [find(first), find(index)];
    parent[Math.max(a, b)] = Math.min(a, b);
  };

  // An address that people with unrelated names write from is a shared mailbox and says nothing
  // about who writes. Its rows are told apart by the name.
  const namesAt = new Map<string, Map<string, readonly string[]>>();
  const shared = new Set<string>();
  // A draft names a group as its chat is named. A name that a person on that channel has too decides
  // nothing, and a full name that a person has on any channel means the person.
  const chatsNamed = new Map<string, Set<string | null>>();
  const people = new Set<string>();
  // The number in the title of a call can be the meeting's own: "Sprint 12 Review" and "Dana Reyes #3". It is a part of
  // the name when a chat or a draft has that name, as in "Building Site 12 #3" and "3 - Building Site 12".
  const contacts = new Set<string>();
  const chatName = (row: CommsRow) =>
    keyOf(row.workspace, row.channelGroup, row.name.normalize('NFKC').toLowerCase().replace(/^#/, ''));
  for (const row of rows) {
    for (const address of row.addresses) {
      const mailbox = keyOf(row.workspace, address);
      const names = namesAt.get(mailbox) ?? new Map<string, readonly string[]>();
      const name = row.nameWords.join(' ');
      if (shared.has(mailbox) || names.has(name)) continue;
      namesAt.set(mailbox, names.set(name, row.nameWords));
      if (tellsTwoPeople([...names.values()])) shared.add(mailbox);
    }
    if (row.kind === 'chat') {
      const named = chatsNamed.get(chatName(row));
      if (named) named.add(row.group);
      else chatsNamed.set(chatName(row), new Set([row.group]));
      if (row.fullName && !row.group) people.add(keyOf(row.workspace, row.fullName));
    }
  }

  const groupFor = (row: CommsRow) => {
    const isPerson = row.fullName !== null && people.has(keyOf(row.workspace, row.fullName));
    const named = row.kind === 'draft' && !isPerson ? chatsNamed.get(chatName(row)) : undefined;
    return (named?.size === 1 ? [...named][0] : null) ?? row.group;
  };
  for (const row of rows) {
    if (row.kind !== 'call' && row.conversation && row.fullName && !groupFor(row)) contacts.add(keyOf(row.workspace, row.fullName));
  }

  const nameOf = ({ workspace, kind, fullName }: CommsRow) => {
    if (kind !== 'call' || !fullName) return fullName;
    const said = fullName.split(' ');
    const first = said.findIndex((word) => !isNumber(word));
    const last = said.findLastIndex((word) => !isNumber(word));
    for (let from = 0; from <= first; from++) {
      for (let to = said.length; to > last; to--) {
        const name = said.slice(from, to).join(' ');
        if (contacts.has(keyOf(workspace, name))) return name;
      }
    }
    return withoutNumbers(fullName);
  };

  rows.forEach((row, index) => {
    const group = groupFor(row);
    if (group) return join(index, keyOf(row.workspace, 'group', group));
    const name = nameOf(row);
    if (name) join(index, keyOf(row.workspace, 'name', name));
    // Each call is a record of its own. Those of one regular meeting have the same title.
    if (row.kind === 'call') join(index, keyOf(row.workspace, 'call', row.name.toLowerCase()));
    if (row.directChat) join(index, keyOf(row.workspace, 'chat', row.directChat));
    for (const address of row.addresses) {
      const mixed = isRelayAddress(address) || shared.has(keyOf(row.workspace, address));
      join(index, mixed
        ? keyOf(row.workspace, 'mailbox', address, row.nameWords.join(' '))
        : keyOf(row.workspace, 'address', address));
    }
  });
  return rows.map((_, index) => find(index));
}

/** How well a row's name says who this is: a full name, then any name, then an address or a number. */
const nameRank = (row: CommsRow) => (row.fullName ? 2 : row.nameWords.length > 0 ? 1 : 0);

type Listed = CommsRow & { conversation: CommsPersonConversation };

/**
 * A chat is answered once a draft that was written after its last message was sent: the log shows the
 * answer only later. With two chats on that channel nothing says which one it answers, so both go on
 * waiting.
 */
function withSentDrafts(rows: readonly Listed[]): Listed[] {
  const placeOf = ({ channelGroup, conversation }: Listed) => (channelGroup === 'Other' ? conversation.channel : channelGroup);
  return rows.map((row) => {
    if (row.kind !== 'chat' || row.conversation.next !== 'you') return row;
    const near = rows.filter((other) => placeOf(other) === placeOf(row));
    const sent = near.find((other) => other.kind === 'draft' && other.conversation.next === 'them' && (other.writtenAt ?? 0) > row.time);
    const chats = new Set(near.filter((other) => other.kind === 'chat').map((other) => other.chatKey));
    if (!sent || chats.size > 1) return row;
    return { ...row, waitingSince: sent.waitingSince, conversation: { ...row.conversation, next: 'them' } };
  });
}

/**
 * A linked account files every message of a chat by itself, and Archive names the last one. What was
 * answered from here in that chat until then goes with it.
 */
function withArchivedAnswers(rows: readonly Listed[]): readonly Listed[] {
  if (rows.every((row) => row.answeredAt === null)) return rows;
  const chatOf = (row: Listed) => row.group ?? row.chatKey;
  const putAwayAt = new Map<string, number>();
  for (const row of rows) {
    if (row.putAwayAt !== null) putAwayAt.set(chatOf(row), Math.max(row.putAwayAt, putAwayAt.get(chatOf(row)) ?? 0));
  }
  return rows.map((row) => (row.answeredAt !== null && (putAwayAt.get(chatOf(row)) ?? 0) > row.answeredAt
    ? { ...row, conversation: { ...row.conversation, archived: true } }
    : row));
}

/** The person a set of rows makes, or null when none of them is listed. */
function toPerson(rows: readonly CommsRow[]): CommsPerson | null {
  const listed = [...withArchivedAnswers(rows.filter((row): row is Listed => row.conversation !== null))].sort((a, b) => b.time - a.time);
  // Of the drafts already sent, the newest on each channel is news. The rest is history of the thread.
  const sentOn = new Set<string>();
  const shown = withSentDrafts(listed).filter(({ conversation }) => {
    if (conversation.kind !== 'draft' || conversation.next === 'draft') return true;
    if (sentOn.has(conversation.channelGroup)) return false;
    sentOn.add(conversation.channelGroup);
    return true;
  });
  if (shown.length === 0) return null;

  const isGroup = rows.some((row) => row.group);
  const chats = shown.filter((row) => row.kind === 'chat');
  const named = [...chats, ...shown].filter((row) => !isGroup || row.group);
  const { name } = named.reduce((best, row) => (nameRank(row) > nameRank(best) ? row : best), named[0] ?? shown[0]);
  const waiting = shown.filter((row) => row.conversation.next === 'you' && row.waitingSince)
    .sort((a, b) => Date.parse(a.waitingSince!) - Date.parse(b.waitingSince!));
  // What was said, newest first: chats, and drafts that were sent.
  const talk = shown.filter((row) => row.kind !== 'call' && row.conversation.next !== 'draft');
  const newest = talk[0] ?? shown[0];
  const next = waiting.length > 0 ? 'you'
    : shown.some((row) => row.conversation.next === 'draft') ? 'draft'
    : newest.conversation.next;
  return {
    id: `${PERSON_ID_PREFIX}${rows[0].itemId}`,
    kind: isGroup ? 'group' : 'person',
    name,
    workspace: rows[0].workspace,
    conversations: shown.map((row) => row.conversation),
    lastActivityAt: shown[0].conversation.lastActivityAt,
    lastLine: (talk.find((row) => row.lastLine) ?? shown.find((row) => row.kind === 'call') ?? shown[0]).lastLine,
    next,
    waitingSince: next === 'you' ? waiting[0].waitingSince : next === 'them' ? newest.waitingSince : null,
  };
}

/**
 * The people behind these rows, newest first, and the person each row belongs to. A person's ID names
 * their first row, so pass the rows in the order they were stored: the ID then stays as long as that
 * conversation is stored.
 */
export function groupCommsRows(rows: readonly CommsRow[]): { people: CommsPerson[]; personOf: Map<string, string> } {
  const members = new Map<number, CommsRow[]>();
  joinRows(rows).forEach((root, index) => {
    const person = members.get(root);
    if (person) person.push(rows[index]);
    else members.set(root, [rows[index]]);
  });
  const people: { person: CommsPerson; time: number }[] = [];
  const personOf = new Map<string, string>();
  for (const own of members.values()) {
    for (const row of own) personOf.set(row.itemId, `${PERSON_ID_PREFIX}${own[0].itemId}`);
    const person = toPerson(own);
    if (person) people.push({ person, time: Date.parse(person.lastActivityAt ?? '') || 0 });
  }
  people.sort((a, b) => b.time - a.time);
  return { people: people.map(({ person }) => person), personOf };
}

/** The people in these conversations, for a server that does not send them. */
export function groupCommsPeople(items: readonly CommsItem[]): CommsPerson[] {
  const oldestFirst = [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return groupCommsRows(oldestFirst.map((item) => readCommsRow(item))).people;
}

/** The stored conversation an ID names: a `CommsItem.id`, or the first conversation of a `CommsPerson.id`. */
export function commsItemIdOf(id: string): string {
  return id.startsWith(PERSON_ID_PREFIX) ? id.slice(PERSON_ID_PREFIX.length) : id;
}

/**
 * The person and the conversation an ID leads to. Takes a `CommsPerson.id` or a `CommsItem.id`, also an
 * ID from before two rows became one. A draft that was replaced, or sent before the last one, is in no
 * list: `GET /api/comms/items/:id` has its person.
 */
export function findCommsPerson(
  people: readonly CommsPerson[], id: string
): { person: CommsPerson; conversation: CommsPersonConversation | null } | null {
  const itemId = commsItemIdOf(id);
  for (const person of people) {
    if (person.id === id) return { person, conversation: null };
    const conversation = person.conversations.find((entry) => entry.itemId === itemId);
    if (conversation) return { person, conversation: itemId === id ? conversation : null };
  }
  return null;
}

/** The conversations of a person that stand in this group, or with `all` every one. */
export const conversationsIn = ({ workspace, conversations }: CommsPerson, filter: string): readonly CommsPersonConversation[] =>
  conversations.filter(({ groupId }) => inGroup({ workspace, groupId }, filter));

/** How many people wait on the operator in this group, and how many have a draft to check. One person can be both. */
export function countCommsPeople(people: readonly CommsPerson[], filter = 'all'): { waiting: number; drafts: number; all: number } {
  const here = people.map((person) => conversationsIn(person, filter)).filter((conversations) => conversations.length > 0);
  const having = (next: CommsNextMove) => here.filter((conversations) => conversations.some((one) => one.next === next)).length;
  return { waiting: having('you'), drafts: having('draft'), all: here.length };
}
