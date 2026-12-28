import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { labelTellsApart, mailSender } from '@dusk/shared/comms-people';
import { hasWhatsAppMedia, isWhatsAppMacConversation, isWhatsAppMediaLabel } from '@dusk/shared/whatsapp';
import { answeredByOwnReaction, lastOwnReactionIndex, type FirstLookResult } from '../comms/first-look.js';
import type { NotedMail } from '../comms/noted-mails.js';
import { markOwnMessages, namesOf, type Who } from '../comms/own-messages.js';
import { fallbackWorkspaceId, workspaceNamedBy } from '../config.js';
import { namesOfOthers, type Person } from '../look/chats/whose.js';
import { cutText, keeping, readableText, withoutLongBlanks, withoutLongRuns } from '../long-texts.js';
import { isoTime, momentOf, personClock } from '../person-time.js';
import type { CommsItem, CommsMessage, CommsWaitReason, RuntimeConfig } from '../types.js';
import { LINKED_ID_DIGITS, mentionsIn, PHONE_DIGITS, speaksTo, unnamedMember, whatsappName, withNames } from '../whatsapp/names.js';

export type VaultCommsChannel = 'WhatsApp' | 'Missive' | 'Email' | 'Calls';

interface ParsedFrontmatter {
  internal: boolean;
  channel: VaultCommsChannel | null;
  contact: string;
  title: string;
  date: string;
  /** The day in the name of the file, else the one in its head. Null when neither says one. */
  day: string | null;
  source: string;
  account: string;
}

/** What is longer is not read as a name. */
const MAX_NAME = 300;

export function isOperatorSender(
  sender: string,
  operatorNames: string[],
  operatorEmail?: string
): boolean {
  const trimmed = sender.trim();
  if (!trimmed || trimmed.length > MAX_NAME) return false;

  // If the sender contains an email address and operatorEmail is configured, verify the email
  // address directly so an external contact who shares a first name (e.g. alex@client.example)
  // is never misclassified as the operator. If operatorEmail is unset, check only an explicit
  // display name outside the email address (never the email local part).
  const emailMatch = trimmed.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (emailMatch && operatorEmail && operatorEmail.trim()) {
    return emailMatch[0].toLowerCase() === operatorEmail.trim().toLowerCase();
  }

  const displayName = trimmed
    .replace(/<[^>]*>/g, '')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '')
    .trim()
    .toLowerCase();
  if (!displayName) return false;
  const normalize = (name: string) => name.normalize('NFKC').replace(/^["']|["']$/g, '')
    .trim().toLowerCase().replace(/\s+/g, ' ');
  const normDisplay = normalize(displayName);
  // Strip optional trailing parenthetical/bracket role labels (e.g. "Operator (Ops)") without ever
  // matching a different person who shares only a first name or surname (e.g. "Jordan Kent"), or one
  // told apart by a number (e.g. "Operator (2)").
  const strippedRoleDisplay = normalize(normDisplay.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])\s*$/g,
    (label) => (labelTellsApart(label) ? label : '')));
  return operatorNames.some((name) => {
    const normName = normalize(name);
    if (!normName) return false;
    return normName === normDisplay || normName === strippedRoleDisplay;
  });
}

/** A teammate by a name in the settings. WhatsApp marks a name with `~` that they gave themselves. */
export const isTeammate = (sender: string, team: string[]): boolean => isOperatorSender(sender.replace(/^~/, ''), team);

// ---------------------------------------------------------------------------
// Attention: is a person waiting for the operator's response?
// ---------------------------------------------------------------------------

const EMAIL_ADDRESS_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const EMAIL_ADDRESS_GLOBAL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Mailboxes only machines send from. Matched as the whole local part (a `+tag` is ignored). */
const AUTOMATED_LOCAL_PARTS = new Set([
  'postmaster',
  'notifications',
  'notification',
  'notify',
  'alerts',
  'alert',
  'billing',
  'receipts',
  'receipt',
  'invoices',
  'updates',
  'update',
  'newsletter',
  'newsletters',
  'news',
  'digest',
  'marketing',
  'bounce',
  'bounces',
  'system',
  'mailer',
  'calendar-notification',
  'automated',
  'automation',
]);

/** "Nobody reads replies" markers, wherever they sit in the address or the display name. */
const AUTOMATED_SENDER_TOKEN_RE = /no[\s-_.]?reply|do[\s-_.]?not[\s-_.]?reply|mailer[\s-_.]?daemon/i;

const AUTOMATED_DISPLAY_NAME_RE =
  /^(?:automated\b.*|.*\bautomated (?:message|email|alert|notification|reminder|report)s?)$/i;

/**
 * A bare notification-service name as the whole display name ("GitHub", "Stripe Billing").
 * A person who works at one of these companies has their own name here and is not matched.
 */
const NOTIFICATION_SERVICE_RE =
  /^(?:github|gitlab|linear|stripe|vercel|aws|amazon web services|google|google calendar|google workspace|google cloud|google accounts|zoho|zoho mail|zoho accounts|zoho crm|calendar|cloudflare|sentry|slack|notion|paypal)(?:\s+(?:notifications?|alerts?|billing|security|team|updates?|digest|accounts?))?$/i;

/**
 * Subjects only a machine writes: one-time codes, security and sign-in alerts, digests, and
 * calendar notices. Kept to machine phrasing so a person writing about "OTP" or a "password
 * reset" problem is never hidden.
 */
const AUTOMATED_SUBJECT_RE = new RegExp(
  [
    String.raw`^\s*(?:alert|cleared|closed|resolved|warning|critical|notice|notification)\s*:`,
    String.raw`\b(?:your|the) (?:otp|one[- ]time (?:pass(?:word|code)|code|pin)|verification code|security code|login code|sign[- ]in code)\b`,
    String.raw`\b(?:otp|verification code|security code|one[- ]time (?:pass(?:word|code)|code|pin))\s*(?:is|:)\s*\d{4,8}\b`,
    String.raw`\b\d{4,8} is your\b`,
    String.raw`\bverify your (?:email|account|identity)\b`,
    String.raw`\bconfirm your email\b`,
    String.raw`\bsecurity alert\b`,
    String.raw`\bnew (?:sign[- ]in|login) (?:to|on|from)\b`,
    String.raw`\bsign[- ]in attempt\b`,
    String.raw`\b(?:unusual|suspicious) (?:sign[- ]in|login|activity)\b`,
    String.raw`\breset your password\b`,
    String.raw`^\s*(?:your\s+)?password\s+reset\s+(?:request|link|code|instructions)\s*$|\bhere\s+is\s+your\s+password\s+reset\s+(?:link|code|instructions)\b|\byour\s+password\s+reset\s+(?:code|instructions)\b`,
    String.raw`\b(?:daily|weekly|monthly|activity|notification|alert) digest\b`,
    String.raw`^\s*(?:updated invitation|invitation|accepted|declined|tentatively accepted)\s*:.*\s@\s`,
    String.raw`^\s*cancell?ed event\b`,
  ].join('|'),
  'i'
);

/** Bulk-mail and do-not-reply footers. Checked on email bodies only, never on chat messages. */
const HARD_AUTOMATED_BODY_RE =
  /\bdo[- ]not[- ]reply\b(?! to (?:all|everyone|the group))|please don[’']?t reply to this|view (?:this )?(?:email |message )?in (?:your |a )?browser|this is an automated (?:message|email|notification|response)|automatically generated (?:message|email)|you(?:['’]re| are) receiving this (?:email|message|notification) because/im;

const UNSUBSCRIBE_BODY_RE =
  /(?:click\s+here\s+to\s+|to\s+)?unsubscribe(?:\s+(?:from\s+(?:this|these|all|our|future)|here|below|at\s+any\s+time)|\s*[|·•—–-])|^\s*(?:click\s+here\s+to\s+)?unsubscribe\.?\s*$|\bclick\s+here\s+to\s+unsubscribe\b|\bunsubscribe\s*:\s*https?:\/\/|manage (?:your )?(?:email |notification |subscription )?preferences/im;

const AUTOMATED_BODY_RE = new RegExp(`${HARD_AUTOMATED_BODY_RE.source}|${UNSUBSCRIBE_BODY_RE.source}`, 'im');

/** True when the sender is a machine mailbox or a notification service, never a person. */
export function isAutomatedSender(sender: string): boolean {
  const raw = sender.trim();
  if (!raw || raw.length > MAX_NAME) return false;
  if (AUTOMATED_SENDER_TOKEN_RE.test(raw)) return true;

  const email = raw.match(EMAIL_ADDRESS_RE)?.[0].toLowerCase() ?? '';
  if (email) {
    const local = email.slice(0, email.indexOf('@')).replace(/\+.*$/, '');
    if (AUTOMATED_LOCAL_PARTS.has(local)) return true;
  }

  const display = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(EMAIL_ADDRESS_GLOBAL_RE, ' ')
    .replace(/["'`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!display) return false;
  return AUTOMATED_DISPLAY_NAME_RE.test(display) || NOTIFICATION_SERVICE_RE.test(display);
}

/** The team without the teammate that a conversation is with: there, they are the other side. */
export const teamBesides = (team: string[], contacts: string[]): string[] =>
  team.filter((member) => !contacts.some((contact) => isTeammate(contact, [member])));

/**
 * Tells a teammate or a machine from the person a conversation is with. It keeps its answers, because a
 * conversation asks the same about every message.
 */
export function teamOrMachine(team: string[]): (sender: string) => boolean {
  const known = new Map<string, boolean>();
  return (sender) => {
    const is = known.get(sender) ?? (isTeammate(sender, team) || isAutomatedSender(sender));
    known.set(sender, is);
    return is;
  };
}

// A person can reuse an absence subject to ask for coverage. Require an
// absence notice in the current message and keep requests and decisions visible.
const AUTO_REPLY_SUBJECT_RE = /^(?:(?:automatic reply|auto[- ]?reply|ooo)\s*:|out of (?:the )?office\b)/i;
const AUTO_REPLY_BODY_RE =
  /\b(?:this is an automatic (?:reply|response)|(?:i(?:['’]m| am| will be)|we(?:['’]re| are| will be)) (?:currently )?(?:out of (?:the )?office|ooo|away|on (?:annual leave|vacation|holiday))|(?:out of (?:the )?office|ooo|away) (?:until|through)|(?:reply|respond) (?:when i return|(?:up)?on my return))\b/i;

function stripForwardedAndQuoted(text: string): string {
  const withoutQuoted = stripQuotedPlainText(text);
  const fwdCut = withoutQuoted.search(
    /(?:^|\n)\s*(?:[-_]{3,}\s*Forwarded message\s*[-_]{3,}|Begin forwarded message\s*:)/i
  );
  if (fwdCut > 0) {
    return withoutQuoted.slice(0, fwdCut).trim();
  }
  return withoutQuoted;
}

const DIRECT_HUMAN_REQUEST_RE =
  /[?？؟]|\b(?:(?:can|could|would|will)\s+you\b|please\s+(?:review|approve|check|confirm|fix|send|share|cover|update|unsubscribe|remove|take\s+me\s+off|let\s+me\s+know|advise|help)\b)/i;

function isAutomatedEmailBody(rawText: string, sender?: string): boolean {
  if (!rawText) return false;
  if (sender && isAutomatedSender(sender)) return true;
  const current = stripForwardedAndQuoted(rawText);
  if (!current) return AUTOMATED_BODY_RE.test(rawText);
  if (HARD_AUTOMATED_BODY_RE.test(current)) return true;
  if (!UNSUBSCRIBE_BODY_RE.test(current)) return false;
  if (DIRECT_HUMAN_REQUEST_RE.test(current) || ACTIVE_ASK_RE.test(current)) return false;
  return true;
}

/** True when the subject or the body marks machine-generated mail. */
export function isAutomatedContent(input: { subject?: string | null; text?: string | null; sender?: string | null }): boolean {
  const subject = (input.subject ?? '').trim();
  const text = input.text ?? '';
  const senderAutomated = Boolean(input.sender && isAutomatedSender(input.sender));
  if (subject && AUTOMATED_SUBJECT_RE.test(subject)) {
    const isHumanReplyOrForward =
      !senderAutomated &&
      /^(?:re|fwd?|fw)\s*:/i.test(subject) &&
      DIRECT_HUMAN_REQUEST_RE.test(stripForwardedAndQuoted(text));
    if (!isHumanReplyOrForward) return true;
  }
  if (isAutomatedEmailBody(text, input.sender ?? undefined)) return true;
  if (!AUTO_REPLY_SUBJECT_RE.test(subject) || !AUTO_REPLY_BODY_RE.test(text)) return false;
  return !APPROVAL_REPLY_RE.test(text) && !DECISION_VERDICT_RE.test(text) &&
    !DIRECT_HUMAN_REQUEST_RE.test(text);
}

const ACK_EMOJI_RE = /[👍🙏👌✅✔☑🙌👏🤝💯😊🙂😀😃😄😁😇🥰❤♥💙💚🫡🤗✨🎉]/gu;
const EMOJI_JOINERS_RE = /[\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]/gu;

/** Words that close a conversation. Normalized: lower case, no punctuation. */
const ACK_PHRASES = new Set([
  'thank you so much',
  'thank you very much',
  'thanks so much',
  'thanks very much',
  'thanks a lot',
  'thanks a ton',
  'thanks a bunch',
  'many thanks',
  'much appreciated',
  'appreciate it',
  'appreciated',
  'thank you',
  'thank u',
  'thankyou',
  'thanks',
  'thanx',
  'thnx',
  'thx',
  'tysm',
  'tyvm',
  'ty',
  'cheers',
  'okay',
  'okey',
  'okie',
  'okk',
  'ok',
  'kk',
  'k',
  'got it',
  'got that',
  'gotcha',
  'sounds like a plan',
  'sounds perfect',
  'sounds great',
  'sounds good',
  'sounds fine',
  'noted with thanks',
  'duly noted',
  'noted',
  'great',
  'cool',
  'perfect',
  'awesome',
  'excellent',
  'wonderful',
  'brilliant',
  'fantastic',
  'nice',
  'lovely',
  'will do',
  'sure thing',
  'sure',
  'np',
  'no problem',
  'no problems',
  'no worries',
  'not a problem',
  'alright',
  'all right',
  'all good',
  'understood',
  'roger that',
  'roger',
  'copy that',
  'that works',
  'works for me',
  'agreed',
  'done',
  'fine',
  'good',
  'good to know',
  'see you',
  'see you then',
  'see you tomorrow',
  'talk soon',
  'speak soon',
  'take care',
  'bye',
  'good night',
  'goodnight',
  'have a good one',
  'have a good day',
  'have a great day',
  'have a nice day',
  'have a good weekend',
  'have a great weekend',
  'you too',
  'likewise',
  'welcome',
  'youre welcome',
  'you are welcome',
  'my pleasure',
  'anytime',
  // Roman Urdu closers
  'shukriya',
  'shukria',
  'theek hai',
  'thik hai',
  'theek',
  'acha',
  'achha',
  'accha',
  'jazakallah',
  'jazakallah khair',
  'jazak allah',
  'inshallah',
  'insha allah',
]);

const THANKS_HEADS = new Set([
  'thank you so much',
  'thank you very much',
  'thanks so much',
  'thanks very much',
  'thanks a lot',
  'thanks a ton',
  'thanks a bunch',
  'many thanks',
  'thank you',
  'thank u',
  'thankyou',
  'thanks',
  'thanx',
  'thnx',
  'thx',
  'ty',
  'cheers',
]);

/** "thanks for the update" and close relatives: gratitude for something already received. */
const THANKS_TAIL_RE =
  /^for (?:the |your |this |that )?(?:quick |fast |prompt |kind )?(?:updates?|help|info|information|heads up|reply|response|turnaround|confirmation|confirming|sharing|clarification|clarifying|letting (?:me|us) know|support|time)(?= |$)/;

/** Words that carry no request and may sit beside an acknowledgment. */
const ACK_FILLERS = new Set([
  'and',
  'then',
  'so',
  'very',
  'much',
  'really',
  'that',
  'thats',
  'it',
  'is',
  'all',
  'for',
  'now',
  'again',
  'too',
  'good',
  'well',
  'yes',
  'yeah',
  'yep',
  'yup',
  'ya',
  'oh',
  'ah',
  'hi',
  'hey',
  'bro',
  'sir',
  'maam',
  'boss',
  'mate',
  'man',
  'dear',
  'team',
  'guys',
  'everyone',
  'lol',
  'haha',
  'ji',
  'jee',
  'bhai',
  'yaar',
]);

/** Closing words that say nothing about a question before them. The others can be a yes. */
const THANKS_OR_GOODBYE = new Set([
  ...THANKS_HEADS, 'much appreciated', 'appreciate it', 'appreciated', 'tysm', 'tyvm', 'talk soon', 'speak soon', 'take care', 'bye',
  'good night', 'goodnight', 'have a good one', 'have a good day', 'have a great day', 'have a nice day', 'have a good weekend',
  'have a great weekend', 'you too', 'likewise', 'welcome', 'youre welcome', 'you are welcome', 'my pleasure', 'shukriya', 'shukria',
  'jazakallah', 'jazakallah khair', 'jazak allah',
]);
const YES_EMOJI_RE = /[👍👌✅✔☑🤝💯🫡]/u;
const YES_WORDS = new Set(['yes', 'yeah', 'yep', 'yup', 'ya', 'ji', 'jee']);

/** Thanks, wishes and goodbyes in other languages, spelled as the text is compared: without apostrophes. */
const CLOSERS_ELSEWHERE = new Set(`danke|danke schön|dankeschön|vielen dank|besten dank|herzlichen dank|lieben dank|gern geschehen
  |bis dann|bis bald|schönen tag noch|schönen abend noch|schönes wochenende
  |gracias|muchas gracias|mil gracias|muchísimas gracias|de nada|hasta luego|hasta pronto|buen fin de semana
  |merci|merci beaucoup|merci bien|un grand merci|de rien|à bientôt|bonne journée|bonne soirée|bon week end|bon weekend
  |grazie|grazie mille|molte grazie|a presto|buona giornata|buona serata
  |obrigado|obrigada|muito obrigado|muito obrigada|valeu|até logo|bom fim de semana
  |dank je|dankjewel|dank je wel|dank u|dank u wel|bedankt|hartelijk dank|graag gedaan|fijne dag|fijn weekend
  |teşekkürler|teşekkür ederim|çok teşekkürler|sağ ol|sağol|rica ederim|iyi günler|iyi akşamlar
  |dzięki|dziękuję|dziękuję bardzo|wielkie dzięki|miłego dnia|спасибо|большое спасибо|спасибо большое|до свидания|дякую
  |شكرا|شكرا لك|شكرا جزيلا|مع السلامة|धन्यवाद|शुक्रिया|ありがとう|ありがとうございます|ありがとうございました
  |谢谢|多谢|감사합니다|고맙습니다|고마워요`.split('|').map((phrase) => phrase.trim()));

/**
 * What stands beside such thanks. "Perfecto" and "alles klar" close nothing alone: they can be the
 * answer to a question.
 */
const YES_ELSEWHERE = new Set(`klar perfekt super prima passt vale perfecto genial parfait daccord bene perfetto ottimo perfeito tamam`.split(' '));
const FILLERS_ELSEWHERE = new Set([...YES_ELSEWHERE,
  ...`und sehr dir ihnen euch dann alles y muy et très e molto va muito en heel çok bardzo i и очень جدا बहुत`.split(' ')]);
/** "See you tomorrow" or "by tomorrow". Only after thanks is it surely a goodbye. */
const TOMORROW_ELSEWHERE = new Set(['bis morgen', 'hasta mañana', 'à demain', 'a domani', 'até amanhã', 'tot morgen']);

const ACK_MAX_RAW_CHARS = 80;
const ACK_MAX_WORD_CHARS = 60;

/**
 * True when `text` is a short closing acknowledgment such as "ok thanks 👍" or
 * "Sounds good, will do": no question, no request, only acknowledgment words.
 * `extraFillers` are names that may trail the acknowledgment ("Thanks, <name>"). `inAnyLanguage`
 * is for what the other side wrote. The operator's own "Vale, gracias" can be the answer they gave.
 */
export const isClosingAcknowledgment = (text: string, extraFillers: string[] = [], inAnyLanguage = false): boolean =>
  closingOf(text, extraFillers, inAnyLanguage) !== null;

/** A mention of the operator, or of somebody whose name is not known, as the texts of a WhatsApp group show it. */
const NAMELESS_MENTION_RE = /@(?:You|Group member(?: \d{4})?)(?![\p{L}\p{N}])/gu;

/** What such a message says: only thanks or goodbye, or a yes to what came before. Null for any other message. */
function closingOf(text: string, extraFillers: string[], inAnyLanguage: boolean): 'thanks' | 'yes' | null {
  const raw = text.replace(NAMELESS_MENTION_RE, ' ').trim();
  if (!raw || raw.length > ACK_MAX_RAW_CHARS) return null;
  if (/[?？؟]/.test(raw)) return null;

  let saysYes = YES_EMOJI_RE.test(raw);
  let hadAckEmoji = false;
  const withoutAckEmoji = raw.replace(EMOJI_JOINERS_RE, '').replace(ACK_EMOJI_RE, () => {
    hadAckEmoji = true;
    return ' ';
  });
  // Any other pictograph (a frown, a question face) is a signal, not an acknowledgment.
  if (/\p{Extended_Pictographic}/u.test(withoutAckEmoji)) return null;

  const normalized = withoutAckEmoji
    .normalize('NFC')
    .toLowerCase()
    // The dot that lower case leaves behind of the Turkish "İ", and the vowel signs that Arabic is often
    // written without. In Hindi such signs are part of the word.
    .replace(/['’\u0307\u064b-\u0652]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const result = () => (saysYes ? 'yes' : 'thanks');
  if (!normalized) return hadAckEmoji ? result() : null;
  if (normalized.length > ACK_MAX_WORD_CHARS) return null;

  const fillers = new Set(
    extraFillers
      .flatMap((name) => name.toLowerCase().split(/[^\p{L}\p{N}]+/u))
      .filter((token) => token.length > 1)
  );
  const words = normalized.split(' ');
  let i = 0;
  let matchedAck = hadAckEmoji;
  while (i < words.length) {
    let advanced = false;
    for (let len = Math.min(5, words.length - i); len >= 1; len--) {
      const phrase = words.slice(i, i + len).join(' ');
      const closes = ACK_PHRASES.has(phrase) ||
        (inAnyLanguage && (CLOSERS_ELSEWHERE.has(phrase) || (matchedAck && TOMORROW_ELSEWHERE.has(phrase))));
      if (!closes) continue;
      i += len;
      matchedAck = true;
      saysYes ||= ACK_PHRASES.has(phrase) && !THANKS_OR_GOODBYE.has(phrase);
      advanced = true;
      if (THANKS_HEADS.has(phrase)) {
        const tail = words.slice(i).join(' ').match(THANKS_TAIL_RE);
        if (tail) i += tail[0].split(' ').length;
      }
      break;
    }
    if (advanced) continue;
    if (ACK_FILLERS.has(words[i]) || fillers.has(words[i]) || (inAnyLanguage && FILLERS_ELSEWHERE.has(words[i]))) {
      saysYes ||= YES_WORDS.has(words[i]) || (inAnyLanguage && YES_ELSEWHERE.has(words[i]));
      i++;
      continue;
    }
    return null;
  }
  return matchedAck ? result() : null;
}

/** Drops an email sign-off ("Best,", a name line, "Sent from my phone") so only the message is judged. */
function stripEmailSignOff(text: string): string {
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(?:--+|__+)$/.test(trimmed)) break;
    if (
      /^(?:(?:best|best regards|best wishes|kind regards|warm regards|regards|sincerely|yours|thanks (?:and|&) regards)[,.!]*|sent from my .+|get outlook for .+)$/i.test(
        trimmed
      )
    ) {
      break;
    }
    kept.push(trimmed);
  }
  return kept.join(' ').trim();
}

export interface CommsAttention {
  direction: CommsItem['direction'];
  state: CommsItem['state'];
  waitReason: CommsWaitReason | null;
}

function stripLeadingEmailHeaders(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (
      !trimmed ||
      trimmed === '---' ||
      /^(?:-\s*)?(?:\*\*)?(?:From|To|Cc|Bcc|Subject|Date|Sent|Received|Sender|Message[- ]?ID|Thread|Folder|Account|Source)(?:\*\*)?:\s*/i.test(
        trimmed
      )
    ) {
      i++;
      continue;
    }
    break;
  }
  return lines.slice(i).join('\n').trim() || text;
}

const GENERIC_UNPARSED_SENDER_RE = /^(?:email|missive|whatsapp|unknown|system)$/i;

function archiveBackfill(file: string, text: string): boolean {
  if (/(?:^|-)(?:backlog|quoted-reply|archive)(?:-|\.|$)/i.test(path.basename(file))) return true;
  if (!/\bbackfill(?:ed)?\b/i.test(file + ' ' + text)) return false;
  const received = [...text.matchAll(/^(?:-\s*)?(?:\*\*)?Received(?:\*\*)?:\s*(.+)$/gim)]
    .map((m) => Date.parse(m[1].replace(/[\x60*]/g, '').trim())).filter(Number.isFinite);
  return received.length > 0 && Math.max(...received) < Date.now() - 7 * 86400_000;
}

const BRIDGE_STUB_RE =
  /^\[(?:WhatsApp message type \d+, not shown by the bridge|one-time code omitted|(?:image|photo|picture|video|audio|voice(?: note)?|sticker|document|file|media|attachment|contact|location)(?:\s+omitted)?)\]$|^<Media omitted>$/i;

export function isBridgeStubText(text: string): boolean {
  return BRIDGE_STUB_RE.test(text.trim());
}

/**
 * The messages the attention rules read for one conversation. A bracketed note such as `[Photo]` in
 * a vault log is a bridge stub that waits on nobody. A conversation read from the WhatsApp app on the
 * Mac writes the same note for a real photo or voice note the person sent, so the rules read it
 * without brackets and it keeps waiting on a reply. The first read and the scheduled tidy-up both
 * come through here, so they agree.
 */
export function messagesForAttention<T extends { text: string; isOperator?: boolean }>(
  conversationKey: string | null | undefined,
  messages: readonly T[]
): T[] {
  if (!isWhatsAppMacConversation(conversationKey)) return [...messages];
  return messages
    .filter((message) => !message.isOperator || countsAsUserAnswer({ isOperator: true, text: message.text }))
    .map((message) => (isWhatsAppMediaLabel(message.text) ? { ...message, text: message.text.slice(1, -1) } : message));
}

/**
 * Whether a message from the user can answer anything. A sticker or a vault log's stub says
 * nothing, so the rules here and the tidy-up's model gate both look past it.
 */
export function countsAsUserAnswer(message: { isOperator: boolean; text: string }): boolean {
  // A voice note or photo the user sends is an answer; a sticker or a vault log's stub is not.
  return message.isOperator && (hasWhatsAppMedia(message.text) || !isBridgeStubText(message.text));
}

function mentionsOperatorDirectly(text: string, operatorNames: string[] = []): boolean {
  // The last ones are in names too, as in "Anna von Berg", and in nearly every sentence of some language.
  const generic = new Set(['me', 'you', 'i', 'myself', 'the', 'der', 'die', 'das', 'den', 'dem', 'van', 'von', 'bin', 'del', 'dos', 'los', 'las', 'les']);
  const tokens = new Set<string>();
  for (const name of operatorNames) {
    const clean = name.trim().toLowerCase();
    if (clean.length >= 3 && !generic.has(clean)) {
      tokens.add(clean);
      for (const part of clean.split(/\s+/)) {
        // The number in "Building Site 120" speaks to nobody by itself.
        if (part.length >= 3 && !generic.has(part) && /\p{L}/u.test(part)) tokens.add(part);
      }
    }
  }
  for (const token of tokens) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^\\p{L}\\p{N}])@?${escaped}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text)) {
      return true;
    }
  }
  return false;
}

/** Whether a message speaks to somebody else and not to the operator as well: "Thanks @Riley! Alex, can you send it?" */
const isForOthers = ({ speaksTo: to, keyText, text }: CommsMessage, operatorNames?: string[]): boolean =>
  // Somebody else in the mention can have the operator's first name, so the text without names is read.
  to === 'others' && !mentionsOperatorDirectly(keyText ?? text, operatorNames);

const TEAM_DIRECT_ANSWER_RE =
  /\b(?:done|sent|shared|fixed|handled|resolved|updated|pushed|deployed|confirmed|scheduled|booked|approved|replied|answered|completed|taken\s+care|on\s+it|sorted|merged|uploaded|attached|emailed|messaged|called|yes|yep|yeah|here(?:'s| is)|noon|midnight|morning|afternoon|evening|tonight|today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+week|this\s+week|\d{1,2}(?::\d{2})?\s*(?:am|pm|pkt|utc|gmt|est|pst|cet))\b/i;

const LEXICAL_STOP_WORDS = new Set([
  'that', 'this', 'with', 'from', 'have', 'been', 'will', 'were', 'what', 'when', 'where',
  'which', 'about', 'there', 'their', 'they', 'them', 'then', 'than', 'just', 'also', 'some',
  'into', 'your', 'ours', 'here', 'very', 'more', 'most', 'only', 'over', 'such', 'ready',
]);

function sharesTopicWithAsk(askText: string, replyText: string, saysNothing: ReadonlySet<string> = new Set()): boolean {
  const words = (s: string) =>
    new Set(
      (s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !LEXICAL_STOP_WORDS.has(w) && !saysNothing.has(w))
    );
  const askWords = words(askText);
  if (askWords.size === 0) return false;
  for (const w of words(replyText)) {
    if (askWords.has(w)) return true;
  }
  return false;
}

// "Attached" reports an action. In "Attached the invoice" only the invoice
// identifies the subject. Keep the same verbs for negative and future updates.
const ACTION_RESULTS = {
  send: 'sent', resend: 'resent', pay: 'paid', fix: 'fixed', update: 'updated', check: 'checked',
  push: 'pushed', merge: 'merged', share: 'shared', answer: 'answered', reply: 'replied',
  attach: 'attached', upload: 'uploaded', email: 'emailed', message: 'messaged', call: 'called',
  forward: 'forwarded', schedule: 'scheduled', book: 'booked', deploy: 'deployed', add: 'added',
  create: 'created', remove: 'removed', delete: 'deleted', save: 'saved', post: 'posted',
  provide: 'provided', include: 'included', complete: 'completed', finish: 'finished',
};
const ACTION_VERB = Object.keys(ACTION_RESULTS).join('|');
const ACTION_RESULT_RE = new RegExp(String.raw`\b(?:${Object.values(ACTION_RESULTS).join('|')})\b`, 'i');
const DELIVERY_VERBS = ['send', 'resend', 'email', 'share', 'attach', 'upload', 'forward', 'provide'] as const;
const DELIVERY_REQUEST_RE = new RegExp(String.raw`\b(?:${DELIVERY_VERBS.join('|')})\b`, 'i');
const DELIVERY_RESULT_RE = new RegExp(String.raw`\b(?:${DELIVERY_VERBS.map((verb) => ACTION_RESULTS[verb]).join('|')})\b`, 'i');
const NEGATED_ACTION_RE = new RegExp(
  String.raw`(?:\b(?:not|never|cannot)|n['’]t)\s+(?:yet\s+)?(?:(?:been|be)\s+)?(?:${ACTION_VERB}|${ACTION_RESULT_RE.source})\b`, 'i'
);
const FUTURE_ACTION_RE = new RegExp(
  String.raw`\b(?:will|['’]ll|should|shall|can|could|would|must|(?:has|have|needs?)\s+to)\s+(?:be|get)\s+${ACTION_RESULT_RE.source}` +
  String.raw`|\b(?:will|['’]ll|going\s+to|gonna)\s+(?:get\s+it\s+)?(?:${ACTION_VERB})\b`, 'i'
);
const TOPIC_STOP = new Set([
  ...Object.values(ACTION_RESULTS),
  'the', 'and', 'for', 'are', 'was', 'were', 'can', 'not', 'you', 'but', 'yet', 'has', 'had',
  'our', 'its', 'who', 'how', 'why', 'when', 'what', 'which', 'where', 'all', 'any', 'one',
  'two', 'get', 'got', 'set', 'let', 'put', 'out', 'off', 'now', 'too', 'very', 'until',
  'before', 'after', 'since', 'still', 'this', 'that', 'these', 'those', 'with', 'from', 'into',
  'about', 'just', 'already', 'also', 'here', 'there', 'them', 'they', 'your', 'ours', 'mine',
  'have', 'been', 'will', 'would', 'could', 'should', 'please', 'thanks', 'thank', 'hello',
  'good', 'great', 'looks', 'sure', 'okay', 'done', 'approved', 'approve', 'confirmed',
  'confirm', 'handled', 'handle', 'fix', 'resolved', 'resolve', 'sorted', 'decided',
  'complete', 'send', 'ready', 'taken', 'care', 'signed', 'update', 'check', 'team',
  'client', 'start', 'starts', 'need', 'needs', 'new', 'changes', 'change', 'cannot',
  'yes', 'yep', 'yeah', 'nope', 'nah', 'works', 'again', 'see', 'via',
  'thing', 'fine', 'yours', 'cap', 'under', 'within',
]);
const DELIVERY_WORDS = new Set([
  'noon', 'morning', 'afternoon', 'evening', 'today', 'tonight', 'monday', 'tuesday',
  'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'portal', 'over', 'slack',
  'email', 'missive', 'whatsapp', 'chat', 'channel', 'thread', 'drive', 'link', 'links',
]);
const SCHEDULE_CONTEXT_WORDS = new Set([
  'pkt', 'utc', 'est', 'edt', 'pst', 'pdt', 'cst', 'cdt', 'gmt', 'bst', 'ist', 'cet',
  'cest', 'room', 'office', 'main', 'zoom', 'meet', 'teams', 'calendar', 'call',
  'early', 'late', 'tomorrow', 'next', 'week', 'later', 'better',
]);
// Keep the adjacent modifier so "travel budget" cannot answer "hardware budget".
// A plain "budget" still matches either when no modifier is supplied.
function singularTopicWord(word: string): string {
  if (word.length < 5 || !word.endsWith('s')) return word;
  if (/(?:ss|us|is|as|os|ous|ics)$/i.test(word)) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(?:ches|shes|xes|zes)$/i.test(word)) return word.slice(0, -2);
  return word.slice(0, -1);
}

// Each open question of a chat is compared with each sentence that came after it.
type Topics = ReadonlyMap<string, string | undefined>;
const plainTopics = keeping((text) => topicsOf(text, false));
const scheduleTopics = keeping((text) => topicsOf(text, true));
const contentTopics = (text: string, schedule: boolean): Topics => (schedule ? scheduleTopics : plainTopics)(text);

function topicsOf(text: string, schedule: boolean): Topics {
  const topics = new Map<string, string | undefined>();
  let modifier: string | undefined;
  // Delivery details can be omitted without losing the subject. Keep "copy"
  // and "text" as subjects in their own right in approval requests.
  const content = DELIVERY_RESULT_RE.test(text)
    ? text.replace(/\b(?:(?:by|via|over)\s+text|(?:a|another)\s+copy)\b/gi, ' ')
    : text;
  for (const rawWord of content.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const word = singularTopicWord(rawWord);
    if (word.length < 3 || /^\d/.test(word) || TOPIC_STOP.has(word) || TOPIC_STOP.has(rawWord) ||
        DELIVERY_WORDS.has(word) || DELIVERY_WORDS.has(rawWord) ||
        (schedule && (SCHEDULE_CONTEXT_WORDS.has(word) || SCHEDULE_CONTEXT_WORDS.has(rawWord)))) {
      modifier = undefined;
      continue;
    }
    topics.set(word, modifier);
    modifier = word;
  }
  return topics;
}

// A bare answer such as "3pm" has no topic of its own.
function topicMatch(ask: string, reply: string, schedule = false): boolean | null {
  const askTopics = contentTopics(ask, schedule);
  const replyTopics = contentTopics(reply, schedule);
  if (!askTopics.size || !replyTopics.size) return null;
  for (const [word, modifier] of replyTopics) {
    if (!askTopics.has(word)) continue;
    const requested = askTopics.get(word);
    if (!modifier || !requested || modifier === requested) return true;
  }
  return false;
}

const APPROVAL_ASK_RE = /\b(?:approve|approval|sign[ -]?off|decide|decision|authorize)\b/i;
const DETAIL_QUESTION_RE = /\b(?:when|where|what|which|who|why|how)\b/i;
const APPROVAL_REPLY_RE = /\b(?:approved|signed\s+off)\b/i;
const DECISION_VERDICT_RE = /(?:^|[,.!;]\s*|\b(?:and|but)\s+)(?:i|we)\s+(?:approve|decline|reject)\b|\b(?:denied|declined|rejected)\b/i;
const SCHEDULE_RE =
  /\b(?:(?:[01]?\d|2[0-3]):[0-5]\d|\d{1,2}(?::\d{2})?\s*(?:am|pm|utc|pkt|est|pst|gmt)\b|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today\s+at|(?:at|plan for|booked for)\s+\d{1,2}\b|(?:half|quarter) (?:past|to)|noon|morning|afternoon|evening|scheduled\s+for|starts?\s+at)\b/i;
const MEETING_RE = /\b(?:meeting|call|sync|appointment)\b/i;
const FUTURE_TIME_RE = /\b(?:tomorrow|later today|next week)\b/i;
const EXCLUDED_TOPIC_RE = /\b(?:except(?:\s+for)?|but\s+not(?!\s+more\s+than)|apart\s+from|other\s+than|not\s+the)\s+(.+)/i;

const asksForDecision = keeping((ask) => {
  const approval = ask.search(APPROVAL_ASK_RE);
  const detail = ask.search(DETAIL_QUESTION_RE);
  // "Approve when you can" requests approval. "When will you approve" asks for a time.
  if (detail >= 0) return approval >= 0 && approval < detail;
  return approval >= 0 || /\b(?:can|could|may|should|shall)\s+(?:we|i)\b(?!\s+(?:get|receive|see)\b)/i.test(ask);
});

const asksToConfirmSchedule = keeping((ask) =>
  !APPROVAL_ASK_RE.test(ask) && !DETAIL_QUESTION_RE.test(ask) &&
    (SCHEDULE_RE.test(ask) || FUTURE_TIME_RE.test(ask) ||
      /\b(?:launch|meet|meeting|call|schedule|reschedule|date|time|still on)\b/i.test(ask)));

const asksForTime = keeping((ask) =>
  /\bwhen(?:['’]?s|\s+(?:is|are|will|would|does|do|did|can|could|should|was|were))\b|\b(?:what\s+time|which\s+day|what\s+date)\b/i.test(ask));

// In "budget call confirmed, invoice approved" only the invoice was approved.
// Keep the whole reply for negations and conditions.
function decisionSubject(reply: string): string {
  const mentionsSchedule = (text: string) => SCHEDULE_RE.test(text) || FUTURE_TIME_RE.test(text) || MEETING_RE.test(text);
  if (!mentionsSchedule(reply)) return reply;
  return reply.split(/[,;.!]\s+|\s+(?:and|but)\s+/i)
    .filter((part) => !mentionsSchedule(part) || APPROVAL_REPLY_RE.test(part) || DECISION_VERDICT_RE.test(part))
    .join(' ')
    // In "I approve the budget review call", the object is the call.
    .replace(/\b(?<!\w-*)[\w-]+\s+(?:review\s+)?(meeting|call|sync|appointment)\b/gi, '$1');
}

const ASSENT_RE =
  /^(?:yes|yep|yeah|yup|sure(?: thing)?|ok(?:ay)?|absolutely|of course|no problem|agreed|fine (?:by|with) me|all (?:yours|good)|(?:that )?(?:sounds|looks) (?:good|great|fine|perfect)(?: to me)?|(?:that )?works for me|that works|(?:(?:i['’]m|i am) )?(?:happy|good|fine) with (?:it|that|this)|(?:that['’]s|this is) fine)\b/i;
const PERMISSION_RE =
  /^(?:approved|signed off|you have (?:my approval|the green light|my go-ahead)|go (?:right )?ahead(?: and [a-z]+ it| with it)?|go for it|let['’]s do it|do(?: it|$)|proceed(?: with it)?)\b/i;
// A spending limit qualifies an answer without introducing another subject.
const LIMIT_RE =
  /^(?:(?:but|and|please|just|only) )*(?:(?:cap|limit|keep|make|stay)(?: it)? |as long as it(?: is|['’]s) )?(?:(?:at|under|below|within|to|up to|not? more than|max) )?[$£€]?\d+(?: \d+)*(?: max| total| instead)?$/;

// A short reply can stand in for a topic only when the entire reply is
// accounted for. "Please proceed" is an answer, "please approve it" a handoff.
function affirmativeScope(text: string): 'one' | 'both' | 'all' | null {
  const words = text.toLowerCase().replace(EMOJI_JOINERS_RE, '').replace(ACK_EMOJI_RE, ' ')
    .replace(/[,.!;\s]+/g, ' ').trim().replace(/ (?:please|thanks|thank you|from my side|on my end)$/, '');
  const assent = ASSENT_RE.exec(words);
  const action = words.slice(assent?.[0].length ?? 0).trimStart().replace(/^(?:please|you can|we can) /, '');
  const plural = words.match(/^(?:yes|yep|yeah|sure|ok(?:ay)?)(?: to)? (both|all)(?: of them)?$/)
    ?? action.match(/^(?:go ahead with|proceed with|approved) (both|all)(?: of them)?$/)
    ?? action.match(/^(both|all) (?:are )?approved$/);
  if (plural) return plural[1] === 'both' ? 'both' : 'all';
  const refusal = /^(?:(?:no |let['’]s )(?:please )?(?:hold off|don['’]t)(?: for now)?|no (?:that['’]s )?too (?:much|high|expensive))$/;
  if (action === 'done' || refusal.test(action)) return 'one';
  const followUp = PERMISSION_RE.exec(action) ?? ASSENT_RE.exec(action);
  if (!assent && !followUp) return null;
  const rest = action.slice(followUp?.[0].length ?? 0).trimStart();
  return !rest || LIMIT_RE.test(rest) ? 'one' : null;
}

function approvalIsConditional(reply: string): boolean {
  // "Had the PO been approved" is hypothetical. "The PO had already been
  // approved" and "I had it approved" report a completed action.
  const inverted =
    /\bhad\s+(?:it|this|that|these|those|they|we|you|he|she|the|a|an|my|our|your|their|his|her|its|both|all|any|either|each|every|some)\b[^,.;:!?\n]{0,40}?\bbeen\b[^,.;:!?\n]{0,160}?\b(?:approved|signed\s+off)\b/i;
  // Check the lead-in to the first approval in each sentence. In "was
  // approved after finance signed off", the sign-off is already complete.
  const condition =
    /\b(?:if|once|when(?:ever)?|after|until|before|unless|provided|assuming|as\s+(?:soon|long)\s+as|subject\s+to|in\s+case)\b.{0,160}$/i;
  const before =
    /\b(?:the\s+moment|upon|should|would|could|might|will|['’]ll|going\s+to|isn['’]?t|wasn['’]?t|aren['’]?t|weren['’]?t|not|never|nobody|no\s+one|yet\s+to|waiting\s+to)\b[^,.;:!?\n]{0,160}?\b(?:approved|signed\s+off)\b/i;
  const after =
    /^[^,]{0,80}?(?:,\s*(?:but\s+)?(?:only\s+)?)?\b(?:if|once|when|only\s+after|not\s+until|unless|provided|assuming|as\s+(?:soon|long)\s+as|subject\s+to|contingent\s+on|on\s+condition)\b/i;
  // A bare "after review" reports timing. "After finance signs off" sets a condition.
  const completed = /\b(?:was|were|had|have|has)(?:\s+(?:already|been|since|just))*\s+$/i;
  const pendingAction =
    /^.{0,80}?\bafter\s+(?:[\w'-]+\s+){1,3}(?:[a-z]+s|are|have|sign|confirm|agree|approve|accept|receive|get|give|clear|complete|respond|send)\b/i;
  return inverted.test(reply) || before.test(reply) ||
    /\b(?:provisionally|tentatively|conditionally)\s+approved\b/i.test(reply) ||
    reply.split(/[.;:!?\n]/).some((sentence) => {
      const approval = APPROVAL_REPLY_RE.exec(sentence);
      if (!approval) return false;
      const prefix = sentence.slice(0, approval.index);
      const suffix = sentence.slice(approval.index + approval[0].length);
      return condition.test(prefix) || after.test(suffix) || (!completed.test(prefix) && pendingAction.test(suffix));
    });
}

function teamDefers(newest: string, operatorNames: string[]): boolean {
  const teamEscalatesToOperator =
    mentionsOperatorDirectly(newest, operatorNames) ||
    /\b(?:needs? (?:a |your )?(?:decision|approval|sign-?off|review|input)|your (?:approval|sign-?off|review|input|decision|call|ok|okay)|waiting (?:on|for) (?:you|your|approval|decision|sign-?off)|over to you|need you|for you to (?:decide|approve|review|confirm|handle)|up to you|defer(?:ring)? to you|you(?:'ll| will) (?:need to|have to)|for your (?:review|approval)|please (?:approve|review|confirm)|approve\s+it|sign\s+off\s+on)\b/i.test(newest);
  const teamUnavailable =
    /\b(?:on leave|out of office|\booo\b|away today|off today|day off|sick leave|unavailable|not available|can['’]?t (?:handle|take|cover|join|make it|say|confirm)|cannot (?:handle|take|cover|join|make it|say|confirm)|won['’]?t be able|on vacation|on holiday|do(?:n't| not) know|not sure|unsure|no idea|haven['’]?t heard|let me check|will check|checking on)\b/i.test(newest);
  return teamEscalatesToOperator || teamUnavailable ||
    /[?？؟]|\b(?:can you|could you|please|need you to)\b/i.test(newest);
}

// A direct reply inherits the question's subject unless it names a different
// one. Check the subject of "the invoice is attached" and the object of
// "I attached the invoice", without treating "on your desk" as another task.
const REPORTED_OBJECT_RE = new RegExp(
  String.raw`^(?:(?:(?:i|we)(?:['’]ve)?|have|just|already)\s+)*(?:${ACTION_RESULT_RE.source}|here(?:['’]s| is| are))\s+(?:(?:you|them|us)\s+)?(?:the\s+)?([\w'-]+)`, 'i'
);
function namesSubject(answer: string): boolean {
  const subject = /^(?!(?:after|before)\b)([^.!?,]{1,80}?)\s+(?:is|are|was|were|has|have|will|starts?)\b/i.exec(answer)?.[1];
  if (subject && contentTopics(subject, false).size) return true;
  const object = REPORTED_OBJECT_RE.exec(answer)?.[1];
  // A result can be followed directly by how or when it was delivered.
  return !!object && !/^(?:across|through|earlier|last|yesterday|\w+ly)$/i.test(object) && contentTopics(object, false).size > 0;
}

function answersAsk(ask: string, newest: string, role: 'direct' | 'operator' | 'teammate'): boolean {
  // "Sent. Did you get it?" contains a result before the follow-up.
  if (role === 'direct' && /[?？؟]/.test(newest)) {
    const [first] = newest.split(SENTENCE_BREAK_RE);
    if (!ACTION_RESULT_RE.test(first) && !APPROVAL_REPLY_RE.test(first)) return false;
    newest = first;
  }
  const negatedOrPending =
    /\b(?:not\s+(?:yet\s+)?(?:been\s+)?(?:approved|confirmed|done|ready|fixed|resolved|sent|signed\s+off|completed|handled|sorted|decided)|(?:has|have|was|were|is|are)\s+not\s+(?:yet\s+)?(?:been\s+)?(?:approved|confirmed|done|ready|fixed|resolved|sent|signed\s+off|completed|handled|sorted|decided)|(?:cannot|can['’]?t|could(?:n['’]?t|\s+not)|won['’]?t|will\s+not|should(?:n['’]?t|\s+not))\s+be\s+(?:approved|confirmed|done|ready|fixed|resolved|sent|signed\s+off|completed|handled|sorted|decided)|(?:will|['’]ll|should|shall|can|could|would|must|(?:has|have|needs?)\s+to)\s+(?:be|get)\s+(?:approved|confirmed|done|ready|fixed|resolved|signed\s+off|completed|handled|sorted|decided)|(?:haven['’]?t|have\s+not|hasn['’]?t|has\s+not|didn['’]?t|did\s+not|won['’]?t|will\s+not)\s+(?:yet\s+)?(?:been\s+)?(?:approved?|confirmed?|done|fixed|resolved|sent|signed\s+off|completed|handled|sorted|decided)|still\s+(?:waiting|pending|open|blocked|needs?|not\s+done|not\s+approved)|(?:(?:i|we)(?:['’]ll|\s+will)|going\s+to|gonna)\s+(?:get\s+it\s+)?(?:approve|confirm|handle|fix|do|sort|check|follow\s+up|reply|update|see(?!\s+you\b)|find\s+out)|in\s+progress\b|working\s+on\s+it\b|\bpending\b|not\s+yet\b|until\s+(?:the\s+)?(?:changes|review|approval|sign-?off|it\s+is|they\s+are|we\b|you\b))\b/i.test(newest);
  // Future delivery can follow a completed approval in active or passive voice.
  const futureDelivery = FUTURE_ACTION_RE.test(newest);
  const decision = asksForDecision(ask);
  const scheduleChoice = asksToConfirmSchedule(ask);
  const asksWhen = !decision && asksForTime(ask);
  const explicitApproval = APPROVAL_REPLY_RE.test(newest);
  if (explicitApproval && approvalIsConditional(newest)) return false;
  if (!explicitApproval && (decision || (role === 'direct' && !ACTION_RESULT_RE.test(newest)))) {
    if (/\b(?:if|unless|once|when(?:ever)?|until|provided|assuming|pending|waiting|as (?:soon|long) as|subject to)\b/i.test(newest)) return false;
    if (decision && /\b(?:after|before)\b/i.test(newest) &&
        !(scheduleChoice && /\b(?:after|before)\s+(?:\d|lunch|breakfast|dinner|noon)/i.test(newest))) return false;
  }
  if (/[?？؟]|\b(?:maybe|checking|not sure|no idea|don['’]t know|please approve)\b/i.test(newest)) return false;
  if (/\b(?:let me|need to|have to|will|['’]ll) (?:check|look|ask|verify|confirm|review|see(?! you)|get back|get (?:it|that) to you|let you know)\b/i.test(newest)) return false;
  const verdict = DECISION_VERDICT_RE.test(newest);
  const answer = decision && (explicitApproval || verdict) ? decisionSubject(newest) : newest;
  const futureTime = FUTURE_TIME_RE.test(answer);
  const proposesTime = /\b(?:works(?: for me)?|let['’]s do)\b/i.test(newest);
  if (!asksWhen && futureTime && !scheduleChoice) return false;
  const sendingNow = role === 'direct' && !decision && /\b(?:now|right away)\b/i.test(newest);
  if (negatedOrPending || NEGATED_ACTION_RE.test(newest)) return false;
  if (futureDelivery && !sendingNow && !(decision && explicitApproval)) return false;

  const match = topicMatch(ask, answer, asksWhen || (futureTime && proposesTime));
  if (match === false) {
    if (role !== 'direct' || explicitApproval || verdict || namesSubject(newest)) return false;
  }
  const closure = /\b(?:confirmed|handled|done|sorted|decided|completed|taken\s+care)\b/i.test(newest);
  const mentionsSchedule = futureTime || SCHEDULE_RE.test(newest);
  if (role !== 'teammate' && !explicitApproval && (!decision || (role === 'direct' && scheduleChoice))) {
    if (asksWhen && !mentionsSchedule && ACTION_RESULT_RE.test(newest)) return false;
    return true;
  }
  // For a decision, even the operator must give an answer. Merely promising
  // a review or repeating the subject does not settle the request.
  if (decision) {
    if (explicitApproval || PERMISSION_RE.test(newest) || verdict) return true;
    // A confirmed budget meeting shares the topic without deciding the budget.
    if (!scheduleChoice && (mentionsSchedule || MEETING_RE.test(newest))) return false;
    return closure || ASSENT_RE.test(newest) || /^no(?=[,.!]|$)/i.test(newest) || (mentionsSchedule && proposesTime);
  }
  if (asksWhen) return mentionsSchedule;
  return TEAM_DIRECT_ANSWER_RE.test(newest) || sharesTopicWithAsk(ask, newest);
}

const WITHDRAWAL_RE = /\b(?:no (?:reply|response|action) (?:needed|required)|no need to (?:reply|respond|act)|never\s?mind|found them|all sorted|sorted (?:them|both|all)|(?:figured|worked) them out|(?:please\s+)?disregard)\b/gi;
const SELF_RESOLUTION_RE = /\b(?:(?:found|got) it|sorted (?:it|out)|(?:figured|worked) (?:it|this|that) out|(?:this|it|that) is (?:already )?(?:resolved|sorted|handled|fixed|done|settled))\b/gi;
const ACTIVE_ASK_RE =
  /[?？؟]|\b(?:please\s+(?!disregard\b|ignore\b)|need|can you|could you|would you|will you|let me know|waiting|update me)\b|(?:^|[,.!:]\s*)(?:confirm|send|share|approve|review|check)\b/i;

const SENTENCE_BREAK_RE = /(?<=[.!?？؟;])\s+/;
const JOINED_QUESTION_RE = /,?\s+and\s+(?=(?:who|what|which|where|when|why|how|can|could|will|would|do|does|did|is|are|should|may)\b)/i;
const TEAM_DECISION_REQUEST_RE =
  /\b(?:needs? (?:your |a )?(?:decision|approval|sign[ -]?off|review|input)|(?:decision|approval|sign[ -]?off) (?:is )?(?:needed|required)|waiting (?:on|for) your (?:approval|decision|sign[ -]?off)|(?:please|(?:can|could|will|would) you) (?:approve|authorize|decide|sign[ -]?off))\b/i;
const CLIENT_REPLY_HANDOFF_RE =
  /\b(?:(?:send|reply(?:\s+to)?|respond(?:\s+to)?|answer|email|message|write(?:\s+to)?|let|tell|get\s+back\s+to|follow\s+up\s+with|handle)\s+(?:(?:the|this|that)\s+(?:reply|response|answer|email|message|draft|update)\s+to\s+)?(?:the\s+)?(?:client|customer|contact|prospect|sender|them|him|her)|send\s+(?:the|this|that)\s+(?:reply|response|answer|draft)\b|reply\s+approved\b)/i;

const GENERIC_HANDOFF_WORDS_RE =
  /\b(?:please|kindly|can|could|would|will|you|reply|replies|respond|answer|send|sending|email|message|write|tell|let|know|get|back|follow|up|with|handle|approve|approved|approval|confirm|confirmed|draft|response|update|client|customer|contact|prospect|sender|them|him|her|the|this|that|to|for|and|it|now|asap|ready|go|ahead|directly|publicly|externally|on|in|here|when|able|free|possible)\b/gi;

function isGenericClientReplyHandoff(text: string, operatorNames: string[] = []): boolean {
  if (!CLIENT_REPLY_HANDOFF_RE.test(text)) return false;
  let remainder = text;
  for (const name of operatorNames) {
    const clean = name.trim();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    remainder = remainder.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ');
    const first = clean.split(/\s+/)[0];
    if (first && first.length >= 2 && first !== clean) {
      remainder = remainder.replace(new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ' ');
    }
  }
  remainder = remainder.replace(GENERIC_HANDOFF_WORDS_RE, ' ');
  return contentTopics(remainder, false).size === 0;
}

interface PendingAsk {
  sender: string;
  text: string;
  messageIndex: number;
  requiresOperator: boolean;
  /** True when the ask arrived in a Missive external message (not an internal comment). */
  fromExternalMessage?: boolean;
  /** True when an internal teammate comment asks the operator to reply to a pending external contact. */
  clientReplyHandoff?: boolean;
}

/**
 * Every later message is compared with each open question, sentence by sentence. A message with more
 * questions than this counts as one question, so nobody fills the list by pasting a thousand of them.
 */
const MAX_ASKS = 30;
/** A message with more sentences than this is read as one answer. */
const MAX_SENTENCES = 300;
/** A conversation with more open questions than this keeps the last ones. */
const MAX_OPEN_ASKS = 200;

function analyzeMessageAsks(
  message: CommsMessage,
  messageIndex: number,
  teamAsk: boolean,
  operatorNames: string[]
): { asks: PendingAsk[]; selfWithdrawn: boolean } {
  const { sender, text } = message;
  const isAsk = (part: string) => ACTIVE_ASK_RE.test(part) || (teamAsk && TEAM_DECISION_REQUEST_RE.test(part));
  if (!isAsk(text) || isForOthers(message, operatorNames) || isAutomatedSender(sender) || message.automatedEvidence) {
    return { asks: [], selfWithdrawn: false };
  }

  const rawParts = text.split(SENTENCE_BREAK_RE).map((part) => part.trim()).filter(Boolean);
  const localAsks: string[] = [];
  let hadAsk = false;
  let withdrewAtEnd = false;
  let sawWithdrawal = false;
  let tooMany = false;

  for (const part of rawParts) {
    const w = withdrawalScope(part);
    if (w && !isAsk(part)) {
      sawWithdrawal = true;
      if (localAsks.length > 0) {
        if (w.topic) {
          for (let i = localAsks.length - 1; i >= 0; i--) {
            if (topicMatch(localAsks[i], w.topic) === true) {
              localAsks.splice(i, 1);
              if (w.singular) break;
            }
          }
        } else if (w.singular) {
          localAsks.pop();
        } else {
          localAsks.length = 0;
        }
      }
      withdrewAtEnd = true;
      continue;
    }
    if (isAsk(part) && !(teamAsk && affirmativeScope(part))) {
      hadAsk = true;
      withdrewAtEnd = false;
      localAsks.push(...part.split(JOINED_QUESTION_RE));
      tooMany = localAsks.length > MAX_ASKS;
      if (tooMany) break;
      continue;
    }
    if (withdrewAtEnd && !isClosingAcknowledgment(part, operatorNames)) {
      withdrewAtEnd = false;
    }
  }

  if (!localAsks.length) {
    return { asks: [], selfWithdrawn: hadAsk && withdrewAtEnd };
  }

  // Keep the surrounding context for a single question when there is no same-message withdrawal.
  const kept = tooMany || (localAsks.length === 1 && !sawWithdrawal) ? [text] : localAsks;
  const fromExternalMessage = message.external === true;
  const isInternalTeammate = teamAsk && message.external === false;
  return {
    asks: kept.map((part) => ({
      sender,
      text: part,
      messageIndex,
      requiresOperator: teamAsk &&
        (message.speaksTo === 'you' || mentionsOperatorDirectly(part, operatorNames) || TEAM_DECISION_REQUEST_RE.test(part)),
      ...(fromExternalMessage ? { fromExternalMessage: true } : {}),
      ...(isInternalTeammate && CLIENT_REPLY_HANDOFF_RE.test(part) ? { clientReplyHandoff: true } : {}),
    })),
    selfWithdrawn: false,
  };
}

const APPROVE = String.raw`\b(?:approve|authorize|sign[ -]?off on)\s`;
/** A sentence with its first request, the two things to approve and the mark at its end. */
const JOINT_APPROVAL_RE = new RegExp(`^((?:(?!${APPROVE}).)*${APPROVE}+)(?=\\S)([^.!?;]+?)(?<!\\s)\\s+and\\s+(?=\\S)([^.!?;]+)([.!?;]?)$`, 'i');

// Keep a joint request intact for a single "yes". Once a reply distinguishes
// its objects, each one needs its own answer, just like two separate questions.
function splitApprovalObjects(ask: PendingAsk, topic: string, both: boolean): PendingAsk[] {
  // The two things stand in the last sentence, so only that one is read.
  const start = Math.max(...Array.from('.!?;', (mark) => ask.text.lastIndexOf(mark, ask.text.length - 2))) + 1;
  const before = ask.text.slice(0, start);
  const match = /[\n\r\u2028\u2029]/.test(before) ? null : JOINT_APPROVAL_RE.exec(ask.text.slice(start));
  if (!match || !asksForDecision(ask.text)) return [ask];
  const [, words, first, second, ending] = match;
  const request = before + words;
  if (ACTIVE_ASK_RE.test(second) || !contentTopics(first, false).size || !contentTopics(second, false).size) return [ask];
  const objects = [first, second];
  if (!both && objects.filter((object) => topicMatch(object, topic) === true).length !== 1) return [ask];
  return objects.map((object) => ({ ...ask, text: request + object + ending }));
}

// Identical questions can be repeated by different people. Keep the sources
// separate for withdrawals, but count the question once for a shared answer.
function singleDecision(asks: PendingAsk[]): PendingAsk | undefined {
  const choices = asks.filter(({ text }) => !DETAIL_QUESTION_RE.test(text) || asksForDecision(text));
  const first = choices[0];
  return first && choices.every((ask) => ask.text === first.text) ? first : undefined;
}

export function withdrawalScope(text: string) {
  const withoutWithdrawal = text.replace(WITHDRAWAL_RE, '');
  const remainder = withoutWithdrawal.replace(SELF_RESOLUTION_RE, '');
  if (remainder === text || ACTIVE_ASK_RE.test(remainder)) return null;
  if (withoutWithdrawal === text && /\b(?:not|never)\b|n['’]t\b/i.test(text)) return null;
  const topic = remainder.replace(/\b(?:please|thanks|thank you|both|all|of|them|it|this|that|i|we|my|our|on|for|about|the|a|an|is|was|are|were|has|have|had|already|just|now|ok|okay|sure|actually)\b/gi, '');
  return { singular: withoutWithdrawal === text, topic: contentTopics(topic, false).size ? topic : null };
}

const nameRe = keeping((name) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])@?${escaped}(?=$|[^\\p{L}\\p{N}])`, 'iu');
});

/**
 * Finds the pending ask `senderIdentity` keys that a part of a reply addresses explicitly.
 * Full display names always match; single-word name parts only match when unique among the
 * distinct pending senders (so "Client" never conflates "Client East" with "Client West").
 */
function askSendersNamedIn(candidates: readonly PendingAsk[]): (replyText: string) => Set<string> {
  const byId = new Map<string, string>();
  for (const ask of candidates) {
    const id = senderIdentity(ask.sender);
    if (!id || byId.has(id)) continue;
    const clean = cutText(ask.sender, MAX_NAME).replace(/<[^>]*>/g, '').trim().toLowerCase();
    if (clean.length >= 3) byId.set(id, clean);
  }
  if (byId.size <= 1) return () => new Set();

  const partFreq = new Map<string, number>();
  const partsById = new Map<string, string[]>();
  for (const [id, clean] of byId.entries()) {
    const parts = Array.from(new Set(clean.split(/\s+/).filter((p) => p.length >= 3)));
    partsById.set(id, parts);
    for (const part of parts) {
      partFreq.set(part, (partFreq.get(part) ?? 0) + 1);
    }
  }

  const namesById = [...byId].map(([id, clean]) =>
    ({ id, names: [clean, ...(partsById.get(id) ?? []).filter((p) => partFreq.get(p) === 1)].map(nameRe) }));
  return (replyText) =>
    new Set(namesById.filter(({ names }) => names.some((re) => re.test(replyText))).map(({ id }) => id));
}

/** Resolve each named answer against its own pending ask.
 * A client can withdraw only their own ask. Plain thanks changes neither side.
 * `turned` says that the sides are swapped, to find what the operator asked.
 */
function conversationReplies(messages: CommsMessage[], team: string[], operatorNames: string[], turned = false) {
  const participants = new Set<string>();
  let pending: PendingAsk[] = [];
  let lastExternal: CommsMessage | undefined;
  let resolution: 'handled_by_team' | 'acknowledged' | null = null;
  // What they said without asking, since the last answer they got.
  let statements: number[] = [];
  const takeBackStatements = (sender: string) => {
    statements = statements.filter((index) => senderIdentity(messages[index].sender) !== senderIdentity(sender));
  };
  for (const [messageIndex, message] of messages.entries()) {
    const { text, sender, isOperator } = message;
    if (isBridgeStubText(text)) continue;
    if (!isOperator && (isAutomatedSender(sender) || message.automatedEvidence)) continue;
    const isInternalComment = message.external === false;
    // Repeating the same reply on the same visibility cannot answer a different outstanding question.
    // An external reply following an internal comment with identical wording is a real external send.
    const previous = messages[messageIndex - 1];
    if (
      isOperator &&
      previous?.isOperator &&
      previous.text === text &&
      (previous.external === false) === isInternalComment
    ) {
      continue;
    }
    const teammate = !isOperator && team.length > 0 && isTeammate(sender, team);
    const externalSender = !isOperator && !teammate;
    if (!isOperator) participants.add(senderIdentity(sender));

    // An internal Missive comment (external === false) cannot answer an external client's ask,
    // though it can answer an internal teammate comment or question.
    const canAnswerAsk = (ask: PendingAsk) =>
      (isOperator || !ask.requiresOperator) && !(isInternalComment && ask.fromExternalMessage);
    const answerablePending = pending.filter(canAnswerAsk);

    // Only the positive clause can name an answer. In "both approved except the
    // invoice", the invoice restricts the scope even though it is the only noun.
    const exception = !externalSender && answerablePending.length ? EXCLUDED_TOPIC_RE.exec(text) : null;
    const answerText = exception ? text.slice(0, exception.index).trim() : text;
    const meetingAck = isOperator && /\bsee you\b/i.test(text) && isClosingAcknowledgment(text, operatorNames);
    const scope = meetingAck ? 'one' : !externalSender && answerablePending.length ? affirmativeScope(answerText) : null;
    const withdrawal = !isOperator && !scope ? withdrawalScope(text) : null;
    const owned = withdrawal ? pending.filter((ask) => senderIdentity(ask.sender) === senderIdentity(sender)) : [];
    if (!scope && !owned.length && isClosingAcknowledgment(text, operatorNames, turned || !isOperator)) {
      if (!isOperator || !/^(?:will do|got it)\b/i.test(text)) continue;
    }
    // What somebody says to another one asks nothing here. They can still take back what they asked before.
    if (externalSender && isForOthers(message, operatorNames) && !owned.length) continue;
    // A teammate follow-up statement after the conversation is already resolved (with no new ask
    // and no handoff/deferral to the operator) must not clear `resolution` and reopen the thread.
    if (teammate && message.speaksTo !== 'you' && !pending.length && !lastExternal && resolution !== null) {
      const { asks: followUpAsks } = analyzeMessageAsks(message, messageIndex, true, operatorNames);
      if (!followUpAsks.length && !teamDefers(text, operatorNames)) {
        continue;
      }
    }
    if (!isInternalComment || !lastExternal) {
      resolution = null;
    }
    if (!isOperator && !scope) {
      if (withdrawal && (externalSender || owned.length)) {
        const { singular, topic } = withdrawal;
        const matches = topic ? owned.filter((ask) => topicMatch(ask.text, topic) === true) : owned;
        // "I found it" refers to one item. An unqualified "never mind" covers the sender's whole request.
        if (singular) {
          const target = topic || owned.length === 1 ? matches.at(-1) : matches.findLast((ask) => !asksForDecision(ask.text));
          pending = pending.filter((ask) => ask !== target);
        } else {
          const withdrawn = new Set(matches);
          pending = pending.filter((ask) => !withdrawn.has(ask));
        }
        takeBackStatements(sender);
        // A withdrawal only takes back what its sender said. Someone else's message still waits.
        const othersWaiting = Boolean(lastExternal && senderIdentity(lastExternal.sender) !== senderIdentity(sender));
        if (!othersWaiting) {
          lastExternal = undefined;
          resolution = 'acknowledged';
        }
        continue;
      }
      // Teammates can ask questions as well as answer them. A request for
      // the operator's own decision must survive another teammate's response.
      const { asks, selfWithdrawn } = analyzeMessageAsks(message, messageIndex, teammate, operatorNames);
      if (selfWithdrawn) {
        takeBackStatements(sender);
        if (lastExternal && senderIdentity(lastExternal.sender) === senderIdentity(sender) && !pending.length) {
          lastExternal = undefined;
        }
        if (!pending.length && !lastExternal) resolution = 'acknowledged';
        continue;
      }
      if (externalSender || asks.length) {
        pending.push(...asks);
        if (pending.length > MAX_OPEN_ASKS) pending = pending.slice(-MAX_OPEN_ASKS);
        if (
          externalSender &&
          !isInternalComment &&
          !isAutomatedSender(sender) &&
          !message.automatedEvidence &&
          (asks.length || !pending.length)
        ) {
          lastExternal = message;
        }
        if (externalSender && !isInternalComment && !asks.length) statements.push(messageIndex);
        continue;
      }
      // What a teammate tells the operator by a mention waits as well.
      if (message.speaksTo === 'you') statements.push(messageIndex);
    }

    if (isOperator && !isInternalComment) {
      lastExternal = undefined;
      statements = [];
    }
    if (scope === 'both' || exception || APPROVAL_REPLY_RE.test(answerText) || DECISION_VERDICT_RE.test(answerText)) {
      pending = pending.flatMap((ask) => canAnswerAsk(ask)
        ? splitApprovalObjects(ask, exception?.[1] ?? answerText, scope === 'both')
        : [ask]);
    }
    const excluded = exception && new Set(pending.filter((ask) => topicMatch(ask.text, exception[1]) === true));
    if (excluded && !excluded.size) continue;
    const canAnswer = (ask: PendingAsk) => canAnswerAsk(ask) && !excluded?.has(ask);
    let candidates = pending.filter(canAnswer);
    // Match a confirmation or delivery with no named subject to the kind of
    // question it can answer, even if another request came in more recently.
    if (meetingAck) candidates = candidates.filter((ask) => asksToConfirmSchedule(ask.text));
    if (isOperator && candidates.length > 1 && DELIVERY_RESULT_RE.test(answerText) &&
        !contentTopics(answerText, false).size) {
      candidates = candidates.filter((ask) => DELIVERY_REQUEST_RE.test(ask.text));
      if (!singleDecision(candidates)) continue;
    }
    if (scope === 'both' || scope === 'all') {
      if (scope === 'both' && new Set(pending.map((ask) => ask.text)).size !== 2) continue;
      // A plural yes can settle decisions, but cannot supply a time, place or name.
      pending = pending.filter((ask) => !canAnswer(ask) || !asksForDecision(ask.text));
      if (!isInternalComment) {
        resolution = teammate ? 'handled_by_team' : null;
        lastExternal = undefined;
        statements = [];
      } else if (!lastExternal) {
        resolution = teammate ? 'handled_by_team' : null;
      }
      continue;
    }
    // Fix the target of a short answer before matching individual sentences.
    // A repeated "Approved." must not drift to a second decision.
    const decision = singleDecision(candidates);
    const sentences = candidates.length > 1 ? answerText.split(SENTENCE_BREAK_RE) : [];
    const answers = sentences.length > 0 && sentences.length <= MAX_SENTENCES ? sentences : [answerText];
    // A handoff or follow-up question applies to the whole team message.
    if (teammate && answers.some((part) => !affirmativeScope(part) && teamDefers(part, operatorNames))) continue;
    const fallback = answers.length === 1
      ? candidates.at(-1) ?? (teammate && !isInternalComment ? lastExternal : undefined)
      : undefined;
    const direct = isOperator && participants.size === 1 && pending.length === 1;
    const role = teammate ? 'teammate' : direct ? 'direct' : 'operator';
    const isSubstantiveExternalOperatorReply =
      isOperator &&
      !isInternalComment &&
      answerText.trim().length > 0 &&
      !isClosingAcknowledgment(answerText, operatorNames);
    const sendersNamedIn = askSendersNamedIn(candidates);
    for (const answer of answers) {
      const affirmative = (answers.length === 1 ? scope : affirmativeScope(answer)) === 'one';
      const namedSenders = sendersNamedIn(answer);
      const baseCandidates =
        isOperator && !isInternalComment && candidates.some((candidate) => candidate.fromExternalMessage)
          ? candidates.filter((candidate) => !candidate.clientReplyHandoff)
          : candidates;
      const scopedCandidates = namedSenders.size
        ? baseCandidates.filter((candidate) => namedSenders.has(senderIdentity(candidate.sender)))
        : baseCandidates;
      const scopedFallback = namedSenders.size
        ? scopedCandidates.at(-1)
        : (baseCandidates.length !== candidates.length ? baseCandidates.at(-1) : fallback);
      const ask = affirmative
        ? decision
        : scopedCandidates.findLast((candidate) => topicMatch(candidate.text, answer) === true) ?? scopedFallback;
      const answersGenericHandoffDirectly = Boolean(
        isSubstantiveExternalOperatorReply &&
          ask &&
          'clientReplyHandoff' in ask &&
          ask.clientReplyHandoff &&
          isGenericClientReplyHandoff(ask.text, operatorNames)
      );
      if (!ask || (!affirmative && !answersGenericHandoffDirectly && !answersAsk(ask.text, answer, role))) continue;
      if (!isInternalComment) {
        resolution = teammate ? 'handled_by_team' : null;
        lastExternal = undefined;
        statements = [];
      } else if (!lastExternal) {
        resolution = teammate ? 'handled_by_team' : null;
      }
      const clearedExternalAsk =
        isOperator && !isInternalComment && Boolean((ask as PendingAsk).fromExternalMessage);
      const clearedAskIndex = 'messageIndex' in ask ? ask.messageIndex : -1;
      pending = pending.filter((item) => {
        if (
          isSubstantiveExternalOperatorReply &&
          item.clientReplyHandoff &&
          item.messageIndex < messageIndex &&
          (isGenericClientReplyHandoff(item.text, operatorNames) ||
            (clearedExternalAsk &&
              item.messageIndex > clearedAskIndex &&
              (topicMatch(item.text, answer) !== false || topicMatch(item.text, ask.text) === true)))
        ) {
          return false;
        }
        return (
          !canAnswer(item) ||
          item.text !== ask.text ||
          (namedSenders.size > 0 && !namedSenders.has(senderIdentity(item.sender)))
        );
      });
    }
    if (isSubstantiveExternalOperatorReply && pending.some((item) => item.clientReplyHandoff && isGenericClientReplyHandoff(item.text, operatorNames))) {
      pending = pending.filter(
        (item) => !(item.clientReplyHandoff && item.messageIndex < messageIndex && isGenericClientReplyHandoff(item.text, operatorNames))
      );
    }
  }
  return {
    pending, resolution, statements, hasUnansweredExternal: Boolean(lastExternal),
    lastExternalIndex: lastExternal ? messages.indexOf(lastExternal) : -1,
    lastExternalSender: lastExternal?.sender ?? null,
  };
}

interface CommsAttentionInput {
  sourceFile?: string | null;
  teamMemberNames?: string[];
  channel: string;
  parsed: ParsedMessageBlock;
  operatorNames?: string[];
}

export function classifyCommsAttention(input: CommsAttentionInput): CommsAttention {
  const { direction, state, waitReason } = classifyConversation(input);
  return { direction, state, waitReason };
}

type Verdict = CommsAttention & { pending?: PendingAsk[]; open?: number[] };

/** What the words say, and then what the operator's own emoji answer of it. */
function classifyConversation(input: CommsAttentionInput): Verdict {
  const { open = [], ...verdict } = classifyByWords(input);
  const { messages } = input.parsed;
  const lastReacted = lastOwnReactionIndex(messages);
  // An emoji closes only what is open without it. It never opens a conversation again.
  if (verdict.state !== 'needs_reply' || lastReacted < 0) return { ...verdict, open };
  const isAnswered = answeredByOwnReaction(messages);
  const remainingOpen = open.filter((index) => !isAnswered(index));
  const waits: Verdict = {
    ...verdict,
    pending: verdict.pending?.filter(({ messageIndex }) => !isAnswered(messageIndex)),
    open: remainingOpen,
  };
  if (remainingOpen.length > 0) return waits;
  // What came after the emoji has the last word, such as a question of the operator.
  const later = messages.slice(lastReacted + 1);
  if (later.length === 0) return { direction: 'inbound', state: 'waiting', waitReason: 'operator_reacted' };
  const laterVerdict = classifyByWords({ ...input, parsed: { ...input.parsed, messages: later } });
  const { direction, state, waitReason } = laterVerdict;
  if (state !== 'needs_reply') return { direction, state, waitReason };
  return {
    ...waits,
    pending: laterVerdict.pending?.map((ask) => ({ ...ask, messageIndex: ask.messageIndex + lastReacted + 1 })),
    open: (laterVerdict.open ?? []).map((idx) => idx + lastReacted + 1),
  };
}

/** The verdict without a look at reactions. `open` holds the indexes of the messages for which it waits. */
function classifyByWords(input: CommsAttentionInput): Verdict & { open?: number[] } {
  const { channel, parsed } = input;
  if (channel === 'Calls') {
    return { direction: 'inbound', state: 'waiting', waitReason: 'call' };
  }
  if (parsed.archiveBackfill || archiveBackfill(input.sourceFile ?? '', parsed.tailBlock)) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'archive_backfill' };
  }
  const last = parsed.messages.at(-1);
  const newestRaw = (parsed.attentionText || last?.text || parsed.lastLine).trim();

  // Compute the inbound run since the operator last spoke externally (or at all on internal-only
  // threads) so an internal Missive comment or trailing media/bridge stub never clears a preceding
  // unanswered external message.
  const hasExternalMessages = parsed.messages.some((m) => m.external === true);
  const isEffectiveOperatorReply = (m: CommsMessage) =>
    m.isOperator && (!hasExternalMessages || m.external !== false);
  let runStart = parsed.messages.length;
  while (runStart > 0 && !isEffectiveOperatorReply(parsed.messages[runStart - 1])) runStart--;
  const inboundRun = parsed.messages
    .slice(runStart)
    .filter((m) => !(hasExternalMessages && m.isOperator && m.external === false));
  const substantiveRun = inboundRun.filter((m) => !isBridgeStubText(m.text));

  const { pending, resolution, statements, hasUnansweredExternal, lastExternalIndex, lastExternalSender } = conversationReplies(
    parsed.messages, input.teamMemberNames ?? [], input.operatorNames ?? []
  );
  // Whoever spoke last speaks to somebody else. Only what was put to the operator by name before still waits.
  const lastSaid = parsed.messages.findLast((m) => !isBridgeStubText(m.text));
  const isPutToOperator = (index: number, text: string) =>
    parsed.messages[index].speaksTo === 'you' || mentionsOperatorDirectly(text, input.operatorNames);
  if (lastSaid && !lastSaid.isOperator && isForOthers(lastSaid, input.operatorNames) &&
      !pending.some(({ messageIndex, text }) => isPutToOperator(messageIndex, text)) &&
      !statements.some((index) => isPutToOperator(index, parsed.messages[index].text))) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'for_someone_else' };
  }
  const unanswered = pending.length > 0;
  const unansweredMissiveExternal = hasExternalMessages && hasUnansweredExternal;
  const lastMsgIdx = parsed.messages.length - 1;
  const hasEarlierUnanswered =
    pending.some((p) => p.messageIndex < lastMsgIdx) ||
    (unansweredMissiveExternal && lastExternalIndex >= 0 && lastExternalIndex < lastMsgIdx);
  if (!unanswered && !unansweredMissiveExternal && channel === 'WhatsApp' && isBridgeStubText(newestRaw)) {
    if (parsed.messages.length === 0 || substantiveRun.length === 0) {
      return { direction: 'inbound', state: 'waiting', waitReason: 'bridge_stub' };
    }
  }

  const effectiveLast =
    isBridgeStubText(newestRaw) && substantiveRun.length > 0
      ? substantiveRun[substantiveRun.length - 1]
      : last;
  const newest = (
    isBridgeStubText(newestRaw) && substantiveRun.length > 0
      ? effectiveLast?.text ?? newestRaw
      : newestRaw
  ).trim();
  const effectiveLastSender = (
    isBridgeStubText(newestRaw) && substantiveRun.length > 0
      ? effectiveLast?.sender ?? parsed.lastSender
      : parsed.lastSender
  );

  const effectiveOperatorLast =
    parsed.messages.length > 0
      ? Boolean(parsed.messages[parsed.messages.length - 1].isOperator) && !unansweredMissiveExternal
      : parsed.isOperatorLast;
  if (!unanswered && !unansweredMissiveExternal) {
    if (effectiveOperatorLast ||
        (/\b(?:already replied|replied\s+['"“‘]done[.!]?['"”’])/i.test(newest) && !/[?？]/.test(newest))) {
      return { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' };
    }
    if (resolution) {
      return { direction: 'inbound', state: 'waiting', waitReason: resolution };
    }
    const othersWaiting =
      lastExternalSender !== null && senderIdentity(lastExternalSender) !== senderIdentity(effectiveLastSender);
    if (withdrawalScope(newest) && !othersWaiting) {
      return { direction: 'inbound', state: 'waiting', waitReason: 'acknowledged' };
    }
  }

  if (
    !hasEarlierUnanswered &&
    (isAutomatedSender(effectiveLastSender) ||
      isAutomatedSender(parsed.lastSenderAddress ?? '') ||
      isAutomatedContent({
        subject: parsed.subjectOverride,
        text: channel === 'Email' ? stripLeadingEmailHeaders(newest) : undefined,
      }) ||
      parsed.bodyLooksAutomated === true)
  ) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'automated' };
  }

  // An unparsed summary/container note with no real person sender must never raise the Comms badge,
  // unless an earlier real person's question in the thread is still unanswered.
  const cleanSender = effectiveLastSender.trim();
  if (!hasEarlierUnanswered && (!cleanSender || GENERIC_UNPARSED_SENDER_RE.test(cleanSender))) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'unparsed' };
  }

  // Every substantive inbound message since the operator last spoke must be an acknowledgment, so an
  // unanswered question followed by "thanks" or a media stub still counts as waiting.
  const run = (substantiveRun.length > 0 ? substantiveRun : inboundRun).filter((m) => !isForOthers(m, input.operatorNames));
  const nameFillers = [...(input.operatorNames ?? []), cutText(effectiveLastSender, MAX_NAME).replace(/<[^>]*>/g, ' ')];
  const runTexts =
    channel === 'Email'
      ? run.map((m, idx) =>
          stripEmailSignOff(
            stripForwardedAndQuoted(
              stripLeadingEmailHeaders(
                idx === run.length - 1 && parsed.attentionText ? parsed.attentionText : m.text
              )
            )
          )
        )
      : run.map((m) => stripForwardedAndQuoted(m.text));
  if (!unanswered && runTexts.length > 0 && runTexts.every((t) => isClosingAcknowledgment(t, nameFillers, true))) {
    return { direction: 'inbound', state: 'waiting', waitReason: 'acknowledged' };
  }

  const open = [
    ...pending.map(({ messageIndex }) => messageIndex),
    ...statements,
    ...(unansweredMissiveExternal && lastExternalIndex >= 0 ? [lastExternalIndex] : []),
  ];
  return {
    direction: 'inbound', state: 'needs_reply', waitReason: null, pending,
    // A teammate's statement is on neither list, and the conversation waits all the same.
    open: open.length > 0 ? open : run.filter((_, i) => !isClosingAcknowledgment(runTexts[i], nameFillers, true)).map((m) => parsed.messages.indexOf(m)),
  };
}

// ---------------------------------------------------------------------------
// Conversation identity: one row per conversation, not one per dated file
// ---------------------------------------------------------------------------

function vaultFileSlug(filename: string): string {
  let slug = filename.toLowerCase().replace(/\.md$/, '');
  slug = slug.replace(/^\d{4}-\d{2}-\d{2}-/, '');
  if (/(?:missive|zoho|gmail|backlog|inbox)/.test(slug)) {
    slug = slug.replace(/-(?:[01]\d|2[0-3])(?:00|[0-5]\d[0-5]\d)$/, '');
  }
  return slug;
}

export function normalizeEmailSubject(subject: string): string {
  let out = subject.toLowerCase().trim();
  for (let pass = 0; pass < 8; pass++) {
    const next = out.replace(/^(?:re|fwd?|fw|aw|sv|tr)\s*(?:\[\d+\])?\s*:\s*/, '');
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, 140);
}

const senderIdentity = keeping((sender) => {
  const name = cutText(sender, MAX_NAME);
  const email = name.match(EMAIL_ADDRESS_RE)?.[0];
  if (email) return email.toLowerCase();
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
});

/** Sort key parts read from the filename: the leading date as a number, 0 when absent. */
export function extractVaultFileDate(filename: string): number {
  const m = filename.match(/^(\d{4})-(\d{2})-(\d{2})-/);
  return m ? Number(`${m[1]}${m[2]}${m[3]}`) : 0;
}

/**
 * Stable identity of a vault conversation across dated snapshot files.
 * - WhatsApp: one chat, whatever the day of the log file.
 * - Missive: one conversation, whatever the day or the snapshot clock.
 * - Email: one thread per subject and counterparty (the sender, or the recipient of an operator reply).
 * - Calls and everything else: the filename key, so each call stays its own row.
 */
function emailAccountSlug(filename: string, accountHint?: string | null): string {
  const cleanAccount = (accountHint ?? '').trim().toLowerCase();
  if (cleanAccount) return cleanAccount;
  return vaultFileSlug(filename).replace(/-(?:inbox|sent|outbox|backlog|drafts|archive)$/i, '');
}

export function conversationKeyForVaultFile(
  filename: string,
  channel: string,
  parsed?: Pick<ParsedMessageBlock, 'subjectOverride' | 'lastSender' | 'isOperatorLast' | 'recipient'> | null,
  accountHint?: string | null
): string {
  if (channel === 'WhatsApp') return `whatsapp:${vaultFileSlug(filename)}`;
  if (channel === 'Missive') return `missive:${vaultFileSlug(filename)}`;
  if (channel === 'Email') {
    const account = emailAccountSlug(filename, accountHint);
    const subject = normalizeEmailSubject(parsed?.subjectOverride ?? '');
    const counterpartyRaw = parsed?.isOperatorLast ? (parsed.recipient ?? '') : (parsed?.lastSender ?? '');
    const counterparty = counterpartyRaw && counterpartyRaw !== 'Email' ? senderIdentity(counterpartyRaw) : '';
    if (subject && counterparty) return `email:${account}:${subject}:${counterparty}`;
    if (subject) return `email:${account}:${subject}`;
    if (counterparty) return `email:${account}:from:${counterparty}`;
    return `email:${account}`;
  }
  return dedupeKeyForVaultFilename(filename);
}

/** Whether a mail stands in this conversation only because it was taken for the person's own. The key names the other side. */
export function isFromSomebodyElse({ channel, sourceFile, conversationKey }: Pick<CommsItem, 'channel' | 'sourceFile' | 'conversationKey'>, sender: string): boolean {
  const otherSide = channel === 'Email' && sourceFile ? mailSender(conversationKey ?? '') : null;
  return otherSide !== null && senderIdentity(sender) !== otherSide;
}

/**
 * Conversation key for a stored row written before keys were persisted. Only channels whose key
 * depends on the filename alone can be derived. Email returns null.
 */
export function deriveStoredConversationKey(channel: string, sourceFile: string): string | null {
  if (channel === 'WhatsApp' || channel === 'Missive') {
    return conversationKeyForVaultFile(sourceFile, channel);
  }
  if (channel === 'Email') return null;
  return dedupeKeyForVaultFilename(sourceFile);
}

export function extractSnapshotClock(filename: string): number {
  const isSnapshotFeed = /(?:missive|zoho|gmail|backlog|inbox)/i.test(filename);
  if (!isSnapshotFeed) return -1;
  const m = filename.match(/-([01]\d|2[0-3])(00|[0-5]\d[0-5]\d)\.md$/i);
  if (!m) return -1;
  const hh = m[1];
  const rest = m[2].length === 2 ? `${m[2]}00` : m[2];
  return Number(`${hh}${rest}`);
}

export function dedupeKeyForVaultFilename(filename: string): string {
  // Only collapse scheduled snapshot timestamps (-HH00 or -HHMMSS) on snapshot feeds
  // (Missive / Zoho / Gmail / inbox / backlog). Regular files keep their exact filename so
  // unrelated numbered notes (e.g. -2031.md vs -2045.md) never collide and existing IDs stay stable.
  const isSnapshotFeed = /(?:missive|zoho|gmail|backlog|inbox)/i.test(filename);
  if (isSnapshotFeed) {
    const stripped = filename.replace(
      /-(?:[01]\d|2[0-3])(?:00|[0-5]\d[0-5]\d)\.md$/i,
      ''
    );
    if (stripped !== filename) {
      return stripped.toLowerCase();
    }
  }
  return filename.toLowerCase();
}

function shouldSkipFilename(filename: string): boolean {
  const low = filename.toLowerCase();
  if (!low.endsWith('.md')) return true;
  if (low.includes('-drafts-')) return true;
  if (low.includes('-github-current-')) return true;
  if (low.includes('-audio-metadata-')) return true;
  return false;
}

function inferChannelFromFilenameOrFm(
  filename: string,
  fmRaw: string
): VaultCommsChannel | null {
  const low = filename.toLowerCase();
  const sourceMatch = fmRaw.match(/^source:\s*["']?([^"'\n]+)["']?/im);
  const channelMatch = fmRaw.match(/^channel:\s*["']?([^"'\n]+)["']?/im);
  const fmSource = (sourceMatch?.[1] ?? '').trim().toLowerCase();
  const fmChannel = (channelMatch?.[1] ?? '').trim().toLowerCase();

  if (low.endsWith('-whatsapp.md') || fmChannel === 'whatsapp' || fmSource.includes('whatsapp')) {
    return 'WhatsApp';
  }
  if (low.includes('missive') || fmChannel === 'missive' || fmSource.includes('missive')) {
    return 'Missive';
  }
  if (
    fmChannel === 'call-recording' ||
    fmChannel === 'call' ||
    /(?:fathom|transcript|-call-\d)/i.test(low)
  ) {
    return 'Calls';
  }
  if (
    fmSource === 'zoho-mail' ||
    fmSource === 'gmail' ||
    fmChannel === 'email' ||
    /(?:zoho|gmail|-email-)/i.test(low)
  ) {
    return 'Email';
  }
  return null;
}

function parseFrontmatter(content: string, filename: string): ParsedFrontmatter {
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const fm = fmMatch ? fmMatch[1] : '';
  const internal = /\binternal:\s*true\b/i.test(fm) || filename.toLowerCase().includes('-drafts-');
  const titleMatch = fm.match(/^title:\s*["']?([^"'\n]+)["']?/m);
  const sourceMatch = fm.match(/^source:\s*["']?([^"'\n]+)["']?/im);
  const accountMatch = fm.match(/^(?:account|mailbox):\s*["']?([^"'\n]+)["']?/im);
  const h1Match = content.match(/^#\s+(.+)$/m);
  const dateMatch = filename.match(/^(\d{4}-\d{2}-\d{2})-(.+?)(?:-whatsapp)?\.md$/i);
  const rawSlug = (dateMatch ? dateMatch[2] : filename.replace(/\.md$/i, '')).replace(
    /-(?:[01]\d|2[0-3])(?:00|[0-5]\d[0-5]\d)$/,
    ''
  );
  const rawTitle = cutText((titleMatch?.[1] ?? h1Match?.[1] ?? '').trim(), MAX_NAME);

  const cleanedTitle = rawTitle
    .replace(/\s+on WhatsApp,\s+\d{1,2}\s+\w+\s+\d{4}.*$/i, '')
    .replace(/\s*[-—]\s*WhatsApp.*$/i, '')
    .replace(/\s+Missive\s+comments?\s+through.*$/i, ' (Missive)')
    .replace(/,\s*\d{1,2}\s+\w+\s+\d{4}\s*$/i, '')
    .trim();

  const fallbackName = rawSlug
    .replace(/-(?:missive|zoho|gmail|backlog|inbox|transcript|fathom|email)$/i, '')
    .split('-')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');

  const contact = cleanedTitle || fallbackName || filename.replace(/\.md$/i, '');

  return {
    internal,
    channel: inferChannelFromFilenameOrFm(filename, fm),
    contact,
    title: cleanedTitle || contact,
    date: dateMatch ? dateMatch[1] : new Date().toISOString().slice(0, 10),
    day: filename.match(/^\d{4}-\d{2}-\d{2}(?!\d)/)?.[0] ?? fm.match(/^date:\s*["']?(\d{4}-\d{2}-\d{2})(?!\d)/im)?.[1] ?? null,
    source: (sourceMatch?.[1] ?? '').trim().toLowerCase(),
    account: (accountMatch?.[1] ?? '').trim().toLowerCase(),
  };
}

export interface ParsedMessageBlock {
  archiveBackfill?: boolean;
  lastSender: string;
  lastLine: string;
  tailBlock: string;
  isOperatorLast: boolean;
  subjectOverride?: string;
  messages: (NotedMessage & WrittenAt)[];
  /** Email only: first `To:` recipient, used to tie an operator reply to the contact's thread. */
  recipient?: string;
  /** Mails only, and only for a look: everybody that they are from or went to. */
  people?: (string | RecipientBox)[];
  /** Email only: the conversation's ID in the mailbox, when the note has one. */
  sourceThread?: string;
  /** The newest message's own words, without a generated summary, for acknowledgment checks. */
  attentionText?: string;
  /** Set when the untruncated newest message carries bulk-mail or do-not-reply markers. */
  bodyLooksAutomated?: boolean;
  /** Missive only: the newest external message's address, when the display name hides it. */
  lastSenderAddress?: string;
}

/**
 * A mail as the note has it, before the parser takes quotes and all but the newest one out of it. Only a look asks for this, by its
 * `most`. `text`: null where the note has the mail and not its words. `isOwn`: it is the message itself.
 */
export interface MailInNote { subject: string | null; text: string | null; isOwn?: boolean }
export type NotedMessage = CommsMessage & { subject?: string | null; whole?: readonly MailInNote[] };

/** When a message was written, and the time it has in keys if that is another one. */
interface WrittenAt {
  sentAt: string | null;
  keyAt?: string;
}

/** Any time that a calendar has. */
const isoOf = (ms: number): string | null => (Number.isNaN(new Date(ms).getTime()) ? null : new Date(ms).toISOString());

/** `earlier` is the moment earlier versions took it for. That stays the time in keys, also when it is years ahead. */
function writtenAt(ms: number, earlier = ms): WrittenAt {
  const sentAt = isoTime(ms);
  const keyAt = isoOf(earlier);
  return keyAt === null || keyAt === sentAt ? { sentAt } : { sentAt, keyAt };
}

/** A clock without a zone is the person's own. `wall` is that clock written as if it were UTC. */
const onPersonClock = (wall: number, earlier: number): WrittenAt => writtenAt(momentOf(wall), earlier);

function parseWaTimestamp(rawTs: string): WrittenAt {
  const m = rawTs.trim().match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?(?:\s+([+-]\d{2}:\d{2}))?$/);
  if (!m) return { sentAt: null };
  const clock = `${m[1]}T${m[2]}:${m[3] ?? '00'}`;
  return m[4]
    ? writtenAt(Date.parse(clock + m[4]))
    : onPersonClock(Date.parse(`${clock}Z`), Date.parse(`${clock}+05:00`));
}

/** A clock with an offset or a word behind it, such as `10:22 +0500` or `10:22 am UTC`. */
const NAMES_ZONE_RE = /\d:\d\d(?::\d\d(?:\.\d+)?)?(?:\s*[ap]m\b)?\s*(?![ap]m\b)(?:[a-z]|[+-]\d)/i;

function parseMailTime(text: string): WrittenAt {
  // This takes a clock without a zone for the server's own, and a day alone for midnight on UTC.
  const read = Date.parse(text);
  if (NAMES_ZONE_RE.test(text)) return writtenAt(read);
  // That midnight was five in the morning where Dusk was made. It stays that, on the day the mail names.
  if (/^\d{4}-\d\d-\d\d$/.test(text)) return onPersonClock(Date.parse(`${text}T05:00Z`), read);
  return onPersonClock(Date.parse(`${text} UTC`) || Date.parse(`${text}Z`), read);
}

const MAX_COMMS_MSG_CHARS = 4000;
/**
 * A message in a note as the caller reads it. Comms gives no `most`: it shows the start and says so where `marks` is true. A look gives
 * the most letters it reads of a message, and each longer one is marked.
 */
function boundedText(text: string, most: number | undefined, { start = MAX_COMMS_MSG_CHARS, marks = true } = {}): { text: string; truncated?: true } {
  const isLonger = text.length > (most ?? start);
  return { text: isLonger ? text.slice(0, most ?? start) : text, ...(isLonger && (marks || most !== undefined) && { truncated: true }) };
}
/** Comms keeps the start and the end of a very long text. With a limit of its own a caller gets the middle too. */
const readableIn = (most: number | undefined) => (most === undefined ? readableText : withoutLongRuns);
/** Of a chat with more messages than this, only the last ones are read. */
const MAX_READ_MESSAGES = 2_000;

function makeStableCommsMsgId(prefix: string, sender: string, sentAt: string | null, text: string): string {
  return `${prefix}_${crypto
    .createHash('sha1')
    .update(`${sender}|${sentAt ?? ''}|${text.slice(0, 96)}`)
    .digest('hex')
    .slice(0, 12)}`;
}

/** Digits that tell somebody whose name is one of WhatsApp's own notes from the next one. */
const digitsFor = (note: string): string => String(parseInt(crypto.createHash('sha1').update(note).digest('hex').slice(0, 8), 16)).padStart(4, '0');

export function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&mdash;': '-',
    '&ndash;': '-',
    '&rsquo;': "'",
    '&lsquo;': "'",
    '&rdquo;': '"',
    '&ldquo;': '"',
    '&hellip;': '...',
  };
  return input
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|apos|mdash|ndash|rsquo|lsquo|rdquo|ldquo|hellip);/gi, (m) =>
      named[m.toLowerCase()] ?? m
    )
    .replace(/&#(\d{1,7});/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

export function looksLikeHtml(text: string): boolean {
  return /<\/?(?:html|head|body|div|p|br|span|a|ul|ol|li|table|tr|td|th|h[1-6]|blockquote|style|script|strong|em|b|i|img|hr|section|article|font|meta|pre)\b[^<>]*>/i.test(
    text
  );
}

/** Drops each such block. An opening tag that nothing closes ends the search: no later one has an end either. */
function withoutBlocks(html: string, name: 'style' | 'script'): string {
  const opening = new RegExp(`<${name}\\b[^<>]*>`, 'gi');
  const closing = new RegExp(`</${name}>`, 'gi');
  let kept = '';
  let from = 0;
  for (let start = opening.exec(html); start; start = opening.exec(html)) {
    closing.lastIndex = opening.lastIndex;
    if (!closing.exec(html)) break;
    kept += html.slice(from, start.index);
    from = opening.lastIndex = closing.lastIndex;
  }
  return kept + html.slice(from);
}

/** Drops the mail that a mail answers, however deep the quotes are in each other. */
function withoutQuotes(html: string): string {
  const open: number[] = [];
  const quotes: { from: number; to: number }[] = [];
  for (const { 0: tag, index } of html.matchAll(/<blockquote\b[^<>]*>|<\/blockquote>/gi)) {
    if (!tag.startsWith('</')) {
      open.push(index);
      continue;
    }
    const from = open.pop();
    if (from === undefined) continue;
    while (quotes.length > 0 && quotes[quotes.length - 1].from > from) quotes.pop();
    quotes.push({ from, to: index + tag.length });
  }
  let kept = '';
  let done = 0;
  for (const { from, to } of quotes) {
    kept += html.slice(done, from);
    done = to;
  }
  return kept + html.slice(done);
}

export function stripHtmlToText(html: string, dropBlockquotes = true): string {
  let text = withoutBlocks(withoutBlocks(html, 'style'), 'script');
  if (dropBlockquotes) text = withoutQuotes(text);

  // Convert structural tags to clean newlines / list prefixes
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|tr|section|article|header|footer|ul|ol)>/gi, '\n')
    .replace(/<li\b[^<>]*>/gi, '\n- ')
    .replace(/<\/li>/gi, '');

  // Strip remaining HTML tags and decode entities. Behind the last ">" nothing is a tag, so no "<" there
  // is tried to the end of the text.
  const tagsEnd = text.lastIndexOf('>') + 1;
  text = decodeHtmlEntities(text.slice(0, tagsEnd).replace(/<[^>]+>/g, '') + text.slice(tagsEnd));

  // Clean whitespace and collapse excessive blank lines
  const cleaned = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // If the entire message lived inside a blockquote (e.g. forwarded message), fall back to keeping it
  if (!cleaned && dropBlockquotes && /<blockquote\b/i.test(html)) {
    return stripHtmlToText(html, false);
  }
  return cleaned;
}

function stripQuotedPlainText(raw: string): string {
  if (!raw) return '';
  const quoteBoundary = raw.search(
    /^(?:On\s+\S.{7,139}\bwrote:|-{3,}\s*Original Message\s*-{3,}|From:\s+\S.*\r?\nSent:\s|>)/im
  );
  if (quoteBoundary > 0) {
    const top = raw.slice(0, quoteBoundary).trim();
    if (top) return top;
  }
  return raw.trim();
}

/** The JSON blocks of a note. One that nothing closes ends the search: no later one has an end either. */
function jsonBlocksOf(body: string): { json: string; from: number; to: number }[] {
  const opening = /(?:~~~|```)json\s*\n/g;
  const closing = /\n(?:~~~|```)/g;
  const blocks: { json: string; from: number; to: number }[] = [];
  for (let start = opening.exec(body); start; start = opening.exec(body)) {
    closing.lastIndex = opening.lastIndex;
    const end = closing.exec(body);
    if (!end) break;
    blocks.push({ json: body.slice(opening.lastIndex, end.index), from: start.index, to: closing.lastIndex });
    opening.lastIndex = closing.lastIndex;
  }
  return blocks;
}

/** What somebody wrote, whether the source has it as HTML or as plain text. */
const plainText = (raw: string): string => withoutLongBlanks(looksLikeHtml(raw) ? stripHtmlToText(raw) : raw).trim();

/**
 * The words by which a mail is judged. In a shortened text nothing may show where the quoted or forwarded mail
 * begins, and its end would count as the person's own words. So of a long mail that one goes first.
 */
function judgedText(whole: string): string {
  const text = readableText(whole);
  return text === whole ? whole : readableText(stripForwardedAndQuoted(whole));
}

/**
 * When the entries of a list in a note came, in milliseconds. Missive writes seconds. One whose time is missing or broken
 * keeps its place: it came right after the one before it, or right before the next one when it is the oldest. All are
 * zero while none has a time.
 */
function missiveTimes(seconds: unknown[]): number[] {
  const times = seconds.map((value) => (isoTime(Number(value) * 1000) ? Number(value) * 1000 : 0));
  const beginsWithNewest = times.find(Boolean)! > times.findLast(Boolean)!;
  if (beginsWithNewest) times.reverse();
  const first = times.findIndex(Boolean);
  if (first < 0) return times;
  for (let i = first - 1; i >= 0; i--) times[i] = times[i + 1] - 1;
  for (let i = first + 1; i < times.length; i++) times[i] ||= times[i - 1] + 1;
  return beginsWithNewest ? times.reverse() : times;
}

const BODY_FIELDS = ['htmlContent', 'content', 'body'];
/** The records in a JSON block, those inside others too. */
function* recordsIn(value: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || depth > 12) return;
  if (!Array.isArray(value)) yield value as Record<string, unknown>;
  for (const one of Object.values(value)) yield* recordsIn(one, depth + 1);
}

/** Each mail in a JSON block, and null words where the block cannot be read or has none for one. `own`: the record of the message itself. */
function mailsIn(json: string, own?: string): MailInNote[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [{ subject: null, text: null }];
  }
  return [...recordsIn(parsed)].flatMap((one): MailInNote[] => {
    const texts = BODY_FIELDS.flatMap((field) => (field in one && (one[field] === null || typeof one[field] === 'string') ? [one[field] as string | null] : []));
    const subject = typeof one.subject === 'string' ? one.subject : null;
    if (!texts.length && subject === null) return [];
    const isOwn = own !== undefined && JSON.stringify(one) === own;
    const words = texts.filter((text) => text !== null);
    return (words.length ? words : [texts.length ? null : '']).map((text) => ({ subject, text, isOwn }));
  });
}

/** A field that says whom something went to: "to", "toAddress", "cc_fields", "Bcc". "total" and "topic" are none. */
const TO_SOMEBODY = /^(?:[Bb]?[Cc][Cc]|[Tt][Oo](?:$|[^a-z]|address|recipient|list|field|mail|email|name|user|s$))/;
/** Everybody that the fields in a JSON block name as a recipient or a sender. */
function boxesIn(json: string): (string | RecipientBox)[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const boxOf = (value: unknown): (string | RecipientBox)[] => {
    if (typeof value === 'string') return value.trim() ? splitRecipientHeader(value) : [];
    if (Array.isArray(value)) return value.flatMap(boxOf);
    if (!value || typeof value !== 'object') return [];
    const { name, address, email, emailAddress } = value as Record<string, unknown>;
    if (emailAddress && typeof emailAddress === 'object') return boxOf(emailAddress);
    return [{ name: nameIn(name) || null, address: nameIn(address) || nameIn(email) || nameIn(emailAddress) || null }];
  };
  return [...recordsIn(parsed)].flatMap((one) => Object.entries(one).flatMap(([field, value]) => (TO_SOMEBODY.test(field) || /^(?:from|sender)/i.test(field) ? boxOf(value) : [])));
}
/** The same for the lines above a mail, such as "Bcc: Kim Sato". */
const boxesAbove = (text: string): string[] =>
  [...text.matchAll(/^(?:-[ \t]*)?(?:\*\*)?([A-Za-z][\w-]{0,24}(?: recipients?)?)(?:\*\*)?:(?:\*\*)?[ \t]*(.*(?:\n[ \t]+-[ \t].*)*)$/gm)]
    .flatMap(([, field, value]) => (TO_SOMEBODY.test(field) ? value.split('\n').flatMap((line) => splitRecipientHeader(line.replace(/^[ \t]+-[ \t]/, '').replace(/[`*]/g, ''))) : []));

/** A mail without its first lines, which say only from whom and to whom it is. */
function withoutHead(text: string): string {
  const lines = text.split('\n');
  const first = lines.findIndex((line) => !/^\s*(?:#.*|(?:-[ \t]*)?(?:\*\*)?[A-Za-z][\w -]{0,24}(?:\*\*)?:.*)?$/.test(line));
  return first < 0 ? '' : lines.slice(first).join('\n');
}

/** A name or an address in a note. Empty when something else stands there. */
const nameIn = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export interface RecipientBox {
  name?: string | null;
  address?: string | null;
}

/** Splits an email header recipient list on commas/semicolons outside double quotes. */
function splitRecipientHeader(header: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i];
    if (ch === '"') inQuotes = !inQuotes;
    if (!inQuotes && (ch === ',' || ch === ';')) {
      const part = cur.trim();
      if (part) out.push(part);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const tail = cur.trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * Computes locally whether the person is a direct email recipient (`to`) or only in copy (`cc`),
 * without storing or returning any email addresses.
 */
export function computeRecipientRole(
  toEntries: readonly (string | RecipientBox)[],
  ccEntries: readonly (string | RecipientBox)[],
  ownAddresses: readonly string[],
  ownNames: readonly string[]
): 'to' | 'cc' | undefined {
  const addrSet = new Set(ownAddresses.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const names = ownNames.map((n) => n.trim()).filter(Boolean);
  if (addrSet.size === 0 && names.length === 0) return undefined;

  const matches = (entry: string | RecipientBox): boolean => {
    if (typeof entry === 'string') {
      const raw = entry.trim();
      if (!raw) return false;
      const email = raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)?.[0]?.toLowerCase();
      if (email && addrSet.size > 0) return addrSet.has(email);
      const display = raw.replace(/<[^>]*>/g, ' ').replace(/["'`]/g, ' ').replace(/\s+/g, ' ').trim();
      return Boolean(display && names.length > 0 && isOperatorSender(display, names));
    }
    const email = entry.address?.trim().toLowerCase() ?? '';
    if (email && addrSet.size > 0) return addrSet.has(email);
    const display = entry.name?.trim() ?? '';
    return Boolean(display && names.length > 0 && isOperatorSender(display, names));
  };

  if (toEntries.some(matches)) return 'to';
  if (ccEntries.some(matches)) return 'cc';
  return undefined;
}

/** A message of Missive before its quotes go. One without a body or a preview was not read, unless it names an attachment. */
function missiveAsCame(message: object, others: readonly MailInNote[]): Pick<NotedMessage, 'subject' | 'whole'> {
  const { body, preview, subject, attachments, attachment_count: count } = message as Record<string, unknown>;
  const text = nameIn(body) || nameIn(preview) || (body === '' || (Array.isArray(attachments) && attachments.length > 0) || Number(count) > 0 ? '' : null);
  return { subject: nameIn(subject) || null, whole: [{ subject: nameIn(subject) || null, text, isOwn: true }, ...others] };
}

function parseMissiveBody(
  body: string,
  operatorNames: string[],
  operatorEmail?: string,
  ownAddresses: readonly string[] = [],
  ownNamesForRole: readonly string[] = operatorNames,
  most?: number
): ParsedMessageBlock | null {
  const readable = readableIn(most);
  const [jsonBlock, ...otherBlocks] = jsonBlocksOf(body);
  const proseIntro = readable(body
    .replace(/(?:~~~|```)[\s\S]*?(?:~~~|```)/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
    .join('\n')
    .trim());

  if (jsonBlock) {
    try {
      const payload = JSON.parse(jsonBlock.json) as {
        internal_comments?: {
          id?: string;
          body?: string;
          created_at?: number;
          author?: { name?: string };
        }[];
        comments?: {
          id?: string;
          body?: string;
          created_at?: number;
          author?: { name?: string };
        }[];
        external_messages?: {
          id?: string;
          preview?: string;
          body?: string;
          delivered_at?: number;
          from_field?: { name?: string; address?: string };
          to_fields?: { name?: string; address?: string }[];
          cc_fields?: { name?: string; address?: string }[];
          bcc_fields?: { name?: string; address?: string }[];
        }[];
        messages?: {
          id?: string;
          preview?: string;
          body?: string;
          delivered_at?: number;
          from_field?: { name?: string; address?: string };
          to_fields?: { name?: string; address?: string }[];
          cc_fields?: { name?: string; address?: string }[];
          bcc_fields?: { name?: string; address?: string }[];
        }[];
      };

      const allOwnAddresses = [...new Set([...(operatorEmail ? [operatorEmail] : []), ...ownAddresses])];
      const entries: {
        sourceId?: string;
        ts: number;
        /** The time in the note, whatever it is. */
        noted: unknown;
        sender: string;
        text: string;
        bodyText: string;
        external: boolean;
        automatedEvidence: boolean;
        address?: string;
        recipientRole?: 'to' | 'cc';
        /** For a look: the mail as it came. */
        asCame?: Pick<NotedMessage, 'subject' | 'whole'>;
      }[] = [];
      const others = most === undefined ? [] : otherBlocks.flatMap(({ json }) => mailsIn(json));
      const commentList = [
        ...(Array.isArray(payload.internal_comments) ? payload.internal_comments : []),
        ...(Array.isArray(payload.comments) ? payload.comments : []),
      ].filter(Boolean);
      const commentTimes = missiveTimes(commentList.map((c) => c.created_at));
      for (const [i, c] of commentList.entries()) {
        const text = readable(plainText(String(c.body ?? ''))).replace(/\s+/g, ' ').trim();
        if (!text) continue;
        entries.push({
          sourceId: typeof c.id === 'string' ? c.id : undefined,
          ts: commentTimes[i],
          noted: c.created_at,
          sender: nameIn(c.author?.name) || 'Teammate',
          text,
          bodyText: text,
          external: false,
          automatedEvidence: false,
        });
      }
      const messageList = [
        ...(Array.isArray(payload.external_messages) ? payload.external_messages : []),
        ...(Array.isArray(payload.messages) ? payload.messages : []),
      ].filter(Boolean);
      const messageTimes = missiveTimes(messageList.map((m) => m.delivered_at));
      for (const [i, m] of messageList.entries()) {
        const previewLines = readable(plainText(String(m.preview ?? '')));
        // The mail that it answers goes first. In a shortened text nothing may show where that one begins.
        const wholeBody = plainText(String(m.body ?? ''));
        const bodyRawLines = readable(wholeBody);
        const bodyCurrentLines = readable(stripQuotedPlainText(wholeBody));
        const previewClean = previewLines.replace(/\s+/g, ' ').trim();
        const bodyClean = bodyCurrentLines.replace(/\s+/g, ' ').trim();
        // Prefer complete current message body over truncated Missive preview so questions or
        // withdrawals beyond the first snippet are classified and displayed accurately.
        const text = bodyClean || previewClean;
        const bodyText = bodyRawLines.replace(/\s+/g, ' ').trim() || previewClean;
        if (!text && most === undefined) continue;
        const entryAddress = nameIn(m.from_field?.address) || undefined;
        const entrySender = nameIn(m.from_field?.name) || entryAddress || 'Contact';
        const senderForAuto = entryAddress || entrySender;
        const toList = Array.isArray(m.to_fields) ? m.to_fields : [];
        const ccList = Array.isArray(m.cc_fields) ? m.cc_fields : [];
        const recipientRole = toList.length > 0 || ccList.length > 0
          ? computeRecipientRole(toList, ccList, allOwnAddresses, ownNamesForRole)
          : undefined;
        entries.push({
          sourceId: typeof m.id === 'string' ? m.id : undefined,
          ts: messageTimes[i],
          noted: m.delivered_at,
          sender: entrySender,
          text,
          bodyText,
          external: true,
          automatedEvidence:
            isAutomatedSender(entrySender) ||
            (entryAddress ? isAutomatedSender(entryAddress) : false) ||
            isAutomatedEmailBody(judgedText(wholeBody) || previewLines, senderForAuto),
          address: entryAddress,
          recipientRole,
          ...(most !== undefined && { asCame: missiveAsCame(m, others) }),
        });
      }

      entries.sort((a, b) => a.ts - b.ts);
      if (entries.length > 0) {
        const last = entries[entries.length - 1];
        const formatted = entries
          .slice(-10)
          .map((e) => `${e.ts ? `[${personClock(e.ts)}] ` : ''}${e.sender}: ${e.text}`)
          .join('\n');
        const fullBlock = proseIntro ? `${proseIntro}\n\n${formatted}` : formatted;
        const structuredMessages: ParsedMessageBlock['messages'] = entries.map((e) => {
          const written = writtenAt(e.ts, e.noted ? Number(e.noted) * 1000 : NaN);
          const { text, truncated } = boundedText(e.text, most);
          return {
            id: e.sourceId || makeStableCommsMsgId('missive', e.sender, written.keyAt ?? written.sentAt, text),
            sender: e.sender,
            isOperator: isOperatorSender(e.address && operatorEmail ? e.address : e.sender, operatorNames, operatorEmail),
            ...written,
            text,
            external: e.external,
            ...(e.address ? { address: e.address.toLowerCase() } : {}),
            ...(e.recipientRole ? { recipientRole: e.recipientRole } : {}),
            automatedEvidence: e.automatedEvidence || undefined,
            ...(truncated ? { truncated } : {}),
            ...(!e.sourceId ? { syntheticId: true } : {}),
            ...e.asCame,
          };
        });
        return {
          lastSender: last.sender,
          lastLine: last.text.slice(0, 260),
          tailBlock: fullBlock.slice(0, 2400),
          isOperatorLast: structuredMessages.at(-1)!.isOperator,
          messages: structuredMessages,
          attentionText: last.text,
          // Only an external email can be bulk mail. Inspect both preview and full stripped body.
          bodyLooksAutomated: last.external && last.automatedEvidence,
          lastSenderAddress: last.address,
          ...(most !== undefined && { people: [jsonBlock, ...otherBlocks].flatMap(({ json }) => boxesIn(json)) }),
        };
      }
    } catch {
      // fall through to prose summary
    }
  }

  const whole = most === undefined ? [] : jsonBlocksOf(body).flatMap(({ json }) => mailsIn(json));
  if (!proseIntro && !whole.length) return null;
  return {
    lastSender: 'Missive',
    lastLine: proseIntro.slice(0, 260),
    tailBlock: proseIntro.slice(0, 2400),
    isOperatorLast: false,
    messages: [
      {
        id: 'missive_0',
        sender: 'Missive',
        isOperator: false,
        sentAt: null,
        ...boundedText(proseIntro, most, { start: 2400, marks: false }),
        ...(whole.length && { whole }),
      },
    ],
  };
}

function parseEmailBody(
  body: string,
  operatorNames: string[],
  operatorEmail?: string,
  ownAddresses: readonly string[] = [],
  ownNamesForRole: readonly string[] = operatorNames,
  most?: number
): ParsedMessageBlock | null {
  const readable = readableIn(most);
  // Strip fenced blocks first so metadata extraction and plain-text prose only inspect
  // the unquoted top message, never quoted email chains or ordinary prose inside the body.
  const unfenced = body.replace(/(?:~~~|```)[\s\S]*?(?:~~~|```)/g, '');
  const quoteBoundary = unfenced.search(
    /^(?:On\s+\S.{7,139}\bwrote:|-{3,}\s*Original Message\s*-{3,}|>)/im
  );
  const unquotedUnfenced = quoteBoundary > 0 ? unfenced.slice(0, quoteBoundary) : unfenced;
  const topSection = unquotedUnfenced.split(/\r?\n/).slice(0, 25).join('\n');

  // Match even an empty first header. Only spaces and tabs can precede its value.
  const senderHeader = /^(?:-[ \t]*)?(?:\*\*)?(?:Sender|From)(?:\*\*)?:[ \t]*(.*)$/im;
  const subjectHeader = /^(?:-[ \t]*)?(?:\*\*)?Subject(?:\*\*)?:[ \t]*(.*)$/im;
  const toHeaderRe = /^(?:-[ \t]*)?(?:\*\*)?To(?:\*\*)?:[ \t]*(.*)$/im;
  const ccHeaderRe = /^(?:-[ \t]*)?(?:\*\*)?Cc(?:\*\*)?:[ \t]*(.*)$/im;
  const headerValue = (section: string, pattern: RegExp) =>
    section.match(pattern)?.[1].replace(/[`*]/g, '').trim();
  let sender = headerValue(topSection, senderHeader) ?? '';
  let subject = headerValue(topSection, subjectHeader) ?? '';
  let toRaw = headerValue(topSection, toHeaderRe) ?? '';
  let ccRaw = headerValue(topSection, ccHeaderRe) ?? '';
  const recipient = toRaw ? splitRecipientHeader(toRaw)[0] : undefined;
  let jsonToEntries: (string | RecipientBox)[] = [];
  let jsonCcEntries: (string | RecipientBox)[] = [];

  // Extract prose strictly from the unquoted section outside fenced blocks (skipping boilerplate metadata lines)
  const proseLines = unquotedUnfenced
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith('#') &&
        !/^-\s*(?:Received|Sender|From|To|Cc|Subject|Message ID|Folder|Account|Source)\s*:/i.test(l)
    );
  const prose = proseLines.join('\n').trim();
  const proseSummary = readable(prose);

  // Extract cleaned text and structured metadata from the newest JSON fenced block (e.g. Zoho htmlContent).
  // When a multi-message note has multiple JSON blocks, pair metadata from the block itself (or its immediately
  // preceding heading/metadata lines) rather than borrowing an unrelated top-of-file Sender.
  let decodedBody = '';
  let ownRecord: string | undefined;
  const jsonBlocks = jsonBlocksOf(body);
  for (let i = jsonBlocks.length - 1; i >= 0; i--) {
    try {
      const rawParsed = JSON.parse(jsonBlocks[i].json) as unknown;
      const pickObj = (val: unknown): Record<string, unknown> | null => {
        if (!val || typeof val !== 'object') return null;
        if (Array.isArray(val)) {
          for (let j = val.length - 1; j >= 0; j--) {
            if (val[j] && typeof val[j] === 'object') return val[j] as Record<string, unknown>;
          }
          return null;
        }
        const rec = val as Record<string, unknown>;
        if (Array.isArray(rec.messages) && rec.messages.length > 0) {
          return pickObj(rec.messages);
        }
        return rec;
      };
      const parsed = pickObj(rawParsed);
      if (!parsed) continue;
      const html =
        typeof parsed.htmlContent === 'string'
          ? parsed.htmlContent
          : typeof parsed.content === 'string'
            ? parsed.content
            : typeof parsed.body === 'string'
              ? parsed.body
              : '';
      if (html.trim()) {
        decodedBody = withoutLongBlanks(stripHtmlToText(html));
        ownRecord = JSON.stringify(parsed);
        const blockStart = jsonBlocks[i].from;
        const previousEnd = jsonBlocks[i - 1]?.to ?? 0;
        const localHeaderWindow = body.slice(Math.max(previousEnd, blockStart - 900), blockStart);
        const localSender = headerValue(localHeaderWindow, senderHeader);
        const localSubject = headerValue(localHeaderWindow, subjectHeader);
        const localTo = headerValue(localHeaderWindow, toHeaderRe);
        const localCc = headerValue(localHeaderWindow, ccHeaderRe);
        if (localTo !== undefined) toRaw = localTo;
        if (localCc !== undefined) ccRaw = localCc;
        const extractBoxes = (val: unknown): (string | RecipientBox)[] => {
          if (typeof val === 'string' && val.trim()) return splitRecipientHeader(val);
          if (!Array.isArray(val)) return [];
          const out: (string | RecipientBox)[] = [];
          for (const item of val) {
            if (typeof item === 'string' && item.trim()) out.push(item.trim());
            else if (item && typeof item === 'object') {
              const obj = item as Record<string, unknown>;
              const inner = obj.emailAddress && typeof obj.emailAddress === 'object' ? (obj.emailAddress as Record<string, unknown>) : obj;
              out.push({
                name: typeof inner.name === 'string' ? inner.name : undefined,
                address: typeof inner.address === 'string' ? inner.address : undefined,
              });
            }
          }
          return out;
        };
        jsonToEntries = extractBoxes(parsed.toAddress ?? parsed.toRecipients ?? parsed.to_fields ?? parsed.to);
        jsonCcEntries = extractBoxes(parsed.ccAddress ?? parsed.ccRecipients ?? parsed.cc_fields ?? parsed.cc);

        if (typeof parsed.sender === 'string' && parsed.sender.trim()) {
          sender = parsed.sender.trim();
        } else if (typeof parsed.fromAddress === 'string' && parsed.fromAddress.trim()) {
          sender = parsed.fromAddress.trim();
        } else if (localSender !== undefined) {
          sender = localSender;
        } else if (jsonBlocks.length > 1) {
          // Multi-message file without a sender on or right above the newest block: do not borrow
          // the first message's From: header from the top of the file.
          sender = '';
        }

        if (typeof parsed.subject === 'string' && parsed.subject.trim()) {
          subject = parsed.subject.trim();
        } else if (localSubject !== undefined) {
          subject = localSubject;
        }
        break;
      }
    } catch {
      // keep trying earlier block
    }
  }

  if (!decodedBody) {
    const rawBlockMatch = body.match(
      /##\s+Original(?:\s+text\/html)?\s+body\s*\n+(?:~~~|```)[^\n]*\n([\s\S]*?)\n(?:~~~|```)/i
    );
    if (rawBlockMatch) decodedBody = plainText(rawBlockMatch[1]);
  }

  // Strip common plain-text email quoted reply footers ("On Tue, ... wrote:")
  let attentionText = judgedText(prose);
  if (decodedBody) {
    const quoteCut = decodedBody.search(/\nOn\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[^\n]{10,120}\bwrote:\s*$/im);
    if (quoteCut > 40) {
      decodedBody = decodedBody.slice(0, quoteCut).trim();
    }
    // Shortened only now, because the line where the older mail begins could be in the part that goes.
    attentionText = judgedText(decodedBody);
    decodedBody = readable(decodedBody);
  }

  const combined =
    proseSummary && decodedBody && !decodedBody.startsWith(proseSummary.slice(0, 60))
      ? `${proseSummary}\n\n---\n\n${decodedBody}`
      : decodedBody || proseSummary;

  const whole: MailInNote[] = most === undefined ? [] : [
    { subject: subject || null, text: withoutHead(unfenced), isOwn: true },
    ...[...body.matchAll(/(?:~~~|```)(?!json\s*\n)[^\n]*\n([\s\S]*?)\n(?:~~~|```)/g)].map(([, text]) => ({ subject: null, text, isOwn: true })),
    ...jsonBlocks.flatMap(({ json }) => mailsIn(json, ownRecord)),
  ];
  // A look also needs a mail without a word: its subject counts, and what the note does not have is not read.
  if (!combined && (most === undefined || !(subject || jsonBlocks.length))) return null;

  const firstMeaningfulLine =
    combined
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0 && l !== '---') ?? combined;

  const resolvedSender = sender || 'Email';
  const isOp = isOperatorSender(resolvedSender, operatorNames, operatorEmail);
  const allOwnAddresses = [...new Set([...(operatorEmail ? [operatorEmail] : []), ...ownAddresses])];
  const toList = jsonToEntries.length > 0 ? jsonToEntries : (toRaw ? splitRecipientHeader(toRaw) : []);
  const ccList = jsonCcEntries.length > 0 ? jsonCcEntries : (ccRaw ? splitRecipientHeader(ccRaw) : []);
  const recipientRole = !isOp && (toList.length > 0 || ccList.length > 0)
    ? computeRecipientRole(toList, ccList, allOwnAddresses, ownNamesForRole)
    : undefined;
  const sourceId = topSection.match(/^(?:-[ \t]*)?(?:\*\*)?Message[- ]?ID(?:\*\*)?:[ \t]*(.*)$/im)?.[1].trim();
  const receivedMatch = topSection.match(/^(?:-[ \t]*)?(?:\*\*)?(?:Received|Date)(?:\*\*)?:[ \t]*(.*)$/im);
  const received = parseMailTime(receivedMatch?.[1].replace(/[`*]/g, '').trim() ?? '');
  return {
    lastSender: resolvedSender,
    lastLine: (subject ? `${subject} - ${firstMeaningfulLine}` : firstMeaningfulLine).slice(0, 260),
    tailBlock: combined.slice(0, 2600),
    isOperatorLast: isOp,
    subjectOverride: subject || undefined,
    recipient: recipient || undefined,
    ...(most !== undefined && { people: [resolvedSender, ...toList, ...ccList, ...boxesAbove(unquotedUnfenced), ...jsonBlocks.flatMap(({ json }) => boxesIn(json))] }),
    sourceThread: topSection.match(/^(?:-[ \t]*)?(?:\*\*)?Thread[- ]?ID(?:\*\*)?:[ \t]*[`*]*(\d+)/im)?.[1],
    attentionText,
    bodyLooksAutomated: isAutomatedEmailBody(attentionText, resolvedSender),
    messages: [
      {
        id: sourceId || makeStableCommsMsgId('email', resolvedSender, received.keyAt ?? received.sentAt, combined),
        sender: resolvedSender,
        isOperator: isOp,
        ...received,
        ...boundedText(combined, most),
        ...(recipientRole ? { recipientRole } : {}),
        ...(!sourceId ? { syntheticId: true } : {}),
        ...(whole.length && { whole }),
      },
    ],
  };
}

function parseCallBody(body: string, most?: number): ParsedMessageBlock | null {
  // Remove leading # heading
  let cleaned = body.replace(/^#\s+.+\r?\n+/, '').trim();
  // Cut before raw ASR transcript sections so Comms stays scannable. A caller with a limit of its own gets them.
  const rawIdx = cleaned.search(/^##\s+(?:(?:full|raw|complete|verbatim)\s+)?transcript\b/im);
  if (most === undefined && rawIdx > 40) {
    cleaned = cleaned.slice(0, rawIdx).trim();
  }
  if (!cleaned) return null;

  // Prefer first numbered summary point or opening paragraph for preview
  const bulletMatch = cleaned.match(/^\s*(?:1\.|[-*])\s+\*\*(.+?)\*\*\s*(.*)$/m);
  const firstPara =
    cleaned
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 12 && !l.startsWith('#')) ?? cleaned;
  const previewLine = bulletMatch
    ? `${bulletMatch[1]} ${bulletMatch[2]}`.replace(/\s+/g, ' ').trim()
    : firstPara.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

  return {
    lastSender: 'Call summary',
    lastLine: previewLine.slice(0, 260),
    tailBlock: cleaned.slice(0, 2600),
    isOperatorLast: false,
    messages: [
      {
        id: makeStableCommsMsgId('call', 'Call summary', null, cleaned),
        sender: 'Call summary',
        isOperator: false,
        sentAt: null,
        ...boundedText(cleaned, most, { marks: false }),
      },
    ],
  };
}

export function extractLastMessages(
  content: string,
  channel: string,
  operatorNames: string[],
  operatorEmail?: string,
  ownAddresses: readonly string[] = [],
  ownNamesForRole: readonly string[] = operatorNames,
  most?: number
): ParsedMessageBlock | null {
  const body = withoutLongBlanks(content).replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim();
  if (!body) return null;

  if (channel === 'Missive') {
    return parseMissiveBody(body, operatorNames, operatorEmail, ownAddresses, ownNamesForRole, most);
  }
  if (channel === 'Email') {
    return parseEmailBody(body, operatorNames, operatorEmail, ownAddresses, ownNamesForRole, most);
  }
  if (channel === 'Calls') {
    return parseCallBody(body, most);
  }

  // WhatsApp / generic bridge transcript: strip markdown fences and bridge boilerplate lines
  const rawLines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith('#') &&
        !/^(`{3,}|~{3,})/.test(l) &&
        !l.startsWith('Filed by the WhatsApp bridge')
    );
  if (rawLines.length === 0) return null;

  // Parse timestamped bridge lines: [2026-12-17 22:47:55 +03:00] [id HEX] Sender Name: text
  const messages: ({ id: string; hasExplicitId: boolean; time: string; sender: string; text: string } & WrittenAt)[] = [];
  for (const line of rawLines) {
    const waMatch = line.match(
      /^\[(\d{4}-\d{2}-\d{2}\s+(\d{2}:\d{2})(?::\d{2})?(?:\s+[+-]\d{2}:\d{2})?)\]\s*(?:\[id\s+([^\]]+)\]\s*)?([^:]{1,64}):\s*(.+)$/
    );
    if (waMatch) {
      const explicitId = waMatch[3]?.trim() ?? '';
      messages.push({
        id: explicitId || `wa_${messages.length}`,
        hasExplicitId: Boolean(explicitId),
        time: waMatch[2],
        ...parseWaTimestamp(waMatch[1]),
        sender: waMatch[4].trim(),
        text: waMatch[5].trim(),
      });
      continue;
    }
    const simpleMatch =
      line.match(/^\*\*([^*]+)\*\*(?:\s*\([^)]*\))?:\s*(.+)$/) ??
      line.match(/^\[([^\]]+)\]\s*([^:]{1,64}):\s*(.+)$/) ??
      line.match(/^-\s*`?([\d:]+)`?\s*\*\*([^*]+)\*\*:\s*(.+)$/);
    if (simpleMatch) {
      if (simpleMatch.length === 3) {
        messages.push({
          id: `wa_${messages.length}`,
          hasExplicitId: false,
          time: '',
          sentAt: null,
          sender: simpleMatch[1].trim(),
          text: simpleMatch[2].trim(),
        });
      } else {
        messages.push({
          id: `wa_${messages.length}`,
          hasExplicitId: false,
          time: simpleMatch[1].trim(),
          ...parseWaTimestamp(simpleMatch[1]),
          sender: simpleMatch[2].trim(),
          text: simpleMatch[3].trim(),
        });
      }
      continue;
    }
    // Continuation line of previous message
    if (messages.length > 0) {
      messages[messages.length - 1].text += `\n${line}`;
    } else {
      messages.push({ id: 'wa_0', hasExplicitId: false, time: '', sentAt: null, sender: 'Contact', text: line });
    }
  }

  if (messages.length === 0) return null;
  const isOperator = (sender: string) => isOperatorSender(sender, operatorNames, operatorEmail);
  const written = messages.map(({ sender, text }) => ({ sender, text }));
  // In a mention WhatsApp writes its own number for a person, and the log says nowhere whose it is. Only whom the
  // operator mentions is surely somebody else. "@250000 per ton" is no number for a person.
  const isId = (digits: string) => digits.length >= PHONE_DIGITS;
  const others = new Set(messages.filter(({ sender }) => isOperator(sender)).flatMap(({ text }) => mentionsIn(text).map(({ digits }) => digits)).filter(isId));
  if (channel === 'WhatsApp') {
    for (const message of messages) {
      message.sender = whatsappName(message.sender) || unnamedMember(/\d{5,}/.exec(message.sender)?.[0] ?? digitsFor(message.sender));
      message.text = withNames(message.text, (digits) => (digits.length >= LINKED_ID_DIGITS ? unnamedMember(digits) : null));
    }
  }
  const recent = messages.slice(-12);
  const last = recent[recent.length - 1];
  const tailBlock = recent
    .map((m) => `${m.time ? `[${m.time}] ` : ''}${m.sender}: ${m.text}`)
    .join('\n')
    .slice(0, 2400);

  const structured: ParsedMessageBlock['messages'] = messages.map((m, index) => {
    const { sender, text } = written[index];
    const { text: keyText, truncated } = boundedText(text, most);
    const to = channel === 'WhatsApp' && !isOperator(sender) ? speaksTo(text, (digits) => (others.has(digits) ? false : isId(digits) ? null : undefined)) : undefined;
    return {
      id: m.hasExplicitId ? m.id : makeStableCommsMsgId('wa', sender, m.keyAt ?? m.sentAt, keyText),
      sender: m.sender,
      isOperator: isOperator(sender),
      sentAt: m.sentAt,
      ...(m.keyAt ? { keyAt: m.keyAt } : {}),
      text: boundedText(m.text, most).text,
      ...(m.text === text ? {} : { keyText }),
      ...(to ? { speaksTo: to } : {}),
      ...(truncated ? { truncated } : {}),
      ...(m.hasExplicitId ? { syntheticId: false } : { syntheticId: true }),
    };
  });

  return {
    lastSender: last.sender,
    lastLine: last.text.replace(/\s+/g, ' ').trim().slice(0, 260),
    tailBlock,
    isOperatorLast: isOperator(written.at(-1)!.sender),
    messages: structured,
  };
}

export interface VaultCommsResult {
  items: CommsItem[];
  scannedOk: boolean;
  /** Files of an emitted conversation that lost to a newer file of the same conversation. */
  supersededFiles: string[];
  /** The conversations that came from a Zoho mailbox, which may be connected here too. */
  notedMails?: NotedMail[];
}

const MAX_RECENT_NON_WAITING = 500;
const MAX_STORED_MESSAGES = 40;
type StoredMessage = CommsMessage & {
  earlierMessagesOmitted?: true;
  earlierOpenBeforeClip?: boolean;
};
/** WhatsApp logs are one file per day; Email threads are one file per message. */
const MAX_WHATSAPP_MERGE_FILES = 24;
const MAX_EMAIL_MERGE_FILES = 60;

function conversationPreview(
  messages: CommsMessage[],
  latest: string,
  pending: PendingAsk[] = [],
  openIndices: readonly number[] = [],
  operatorNames: string[] = []
) {
  if (messages.length <= MAX_STORED_MESSAGES) return { messages, preview: latest };

  // Keep each unanswered source turn once. Moving the cutoff can displace
  // another pending turn, so check it again for each question in source order.
  const earlier: CommsMessage[] = [];
  let start = messages.length - MAX_STORED_MESSAGES;
  for (const { messageIndex } of pending) {
    if (messageIndex >= start || start === messages.length - 1) break;
    const original = messages[messageIndex];
    if (earlier.at(-1) === original) continue;
    earlier.push(original);
    start++;
  }
  const stored: StoredMessage[] = [...earlier, ...messages.slice(start)];
  const lastExternalOpIndex = messages.findLastIndex(
    (m) =>
      m.isOperator &&
      m.external !== false &&
      !isBridgeStubText(m.text) &&
      m.text.trim().length > 0 &&
      !isClosingAcknowledgment(m.text.trim(), operatorNames)
  );
  const clippedExternalWithoutKeptExternal =
    messages.slice(0, start).some((m) => m.external === true) &&
    !stored.some((m) => m.external === true);
  const earlierOpenBeforeClip =
    earlier.length > 0 ||
    openIndices.some(
      (idx) => idx >= 0 && (idx < start || (lastExternalOpIndex >= start && idx < lastExternalOpIndex))
    ) ||
    clippedExternalWithoutKeptExternal;
  stored[0] = {
    ...stored[0],
    earlierMessagesOmitted: true,
    earlierOpenBeforeClip: Boolean(earlierOpenBeforeClip),
  };
  const preview = earlier.length
    ? pending.slice(0, MAX_STORED_MESSAGES).map((ask) => `${ask.sender}: ${ask.text}`).join(' · ').replace(/\s+/g, ' ').slice(0, 260)
    : latest;
  return { messages: stored, preview };
}

function selectVaultConversations(items: CommsItem[], resolved: Set<string>): CommsItem[] {
  const recent = items.filter((item) => item.state !== 'needs_reply');
  if (recent.length <= MAX_RECENT_NON_WAITING) return items;
  // Refresh real answers before incidental chatter so an older open row can close.
  recent.sort((a, b) => Number(resolved.has(b.id)) - Number(resolved.has(a.id)) || b.updatedAt.localeCompare(a.updatedAt));
  const keep = new Set(recent.slice(0, MAX_RECENT_NON_WAITING));
  return items.filter((item) => item.state === 'needs_reply' || keep.has(item));
}

function senderDisplayName(address: string): string {
  const sender = cutText(address, MAX_NAME);
  const display = sender
    .replace(/<[^>]*>/g, ' ')
    .replace(EMAIL_ADDRESS_GLOBAL_RE, ' ')
    .replace(/["'`*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (display) return display;
  return sender.match(EMAIL_ADDRESS_RE)?.[0] ?? sender.trim();
}

function dateNumberFromMs(ms: number): number {
  const d = new Date(ms);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** The newest message time when the source carries one, else the file's modification time. */
function lastActivityIso(messages: CommsMessage[], fallbackMs: number): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const at = messages[i].sentAt;
    if (!at) continue;
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && ms <= Date.now() + 24 * 3600 * 1000) return new Date(ms).toISOString();
    break;
  }
  return new Date(fallbackMs).toISOString();
}

/**
 * Re-evaluates a stored inbound row with the same rules, from the fields the store keeps.
 * Used for rows the current scan did not refresh, so older bot mail and closing
 * acknowledgments stop counting without a second read of the vault.
 */
export function classifyStoredCommsItem(
  item: CommsItem, operatorNames: string[] = [], teamMemberNames: string[] = []
): CommsAttention {
  if (item.linkedReply?.connectorId === 'outlook-zoho') item = { ...item, channel: 'Email' };
  const messages: StoredMessage[] = messagesForAttention(item.conversationKey, item.messages ?? []);
  // A clipped preview may omit the question or its answer. Only a fresh
  // source scan can safely replace the full conversation's verdict.
  if (messages[0]?.earlierMessagesOmitted && (item.state === 'needs_reply' || item.state === 'waiting')) {
    return { direction: item.direction, state: item.state, waitReason: item.waitReason ?? null };
  }
  const last = messages[messages.length - 1];
  const previewSplit = item.preview.match(/^([^:\n]{1,64}):\s+([\s\S]*)$/);
  const lastSender = last?.sender ?? previewSplit?.[1]?.trim() ?? item.contact;
  const lastText = last?.text ?? messagesForAttention(item.conversationKey, [{ text: previewSplit?.[2] ?? item.preview }])[0].text;
  // On Missive, only external emails can be automated bulk mail; internal teammate comments are
  // never flagged by body keywords like "do not reply".
  const scansBody =
    item.channel === 'Email' || (item.channel === 'Missive' && last?.external === true);
  return classifyCommsAttention({
    channel: item.channel,
    sourceFile: item.sourceFile,
    teamMemberNames,
    operatorNames,
    parsed: {
      lastSender,
      lastLine: lastText.slice(0, 260),
      tailBlock: item.fullText,
      isOperatorLast: last ? last.isOperator : item.direction === 'waiting_external',
      subjectOverride:
        item.channel === 'Email' ? item.subject.replace(/\s+·\s+\d{4}-\d{2}-\d{2}$/, '') : undefined,
      messages:
        messages.length > 0
          ? messages
          : [{ id: 'stored', sender: lastSender, isOperator: false, sentAt: null, text: lastText }],
      attentionText: lastText,
      bodyLooksAutomated:
        scansBody &&
        (Boolean(last?.automatedEvidence) ||
          (item.channel === 'Email'
            ? isAutomatedEmailBody(lastText || item.fullText, lastSender)
            : isAutomatedEmailBody(lastText, lastSender))),
    },
  });
}

/**
 * A stored conversation with the messages marked that the person wrote, by what is known of them now, and judged
 * again when that changed a mark. The same object when it changed none.
 */
export function withOwnMessages(item: CommsItem, config: Who & Pick<RuntimeConfig, 'workspaces'>): CommsItem {
  const before: StoredMessage[] = item.messages ?? [];
  const toolKnows = Boolean(item.linkedReply) || isWhatsAppMacConversation(item.conversationKey);
  // Of a long mail the row has only the beginning, and says whether a machine wrote it. An older version did not say so.
  const judged = item.channel !== 'Email' ? before : before.map((message) => ({
    ...message, automatedEvidence: message.truncated ? message.automatedEvidence !== false : isAutomatedEmailBody(message.text, message.sender),
  }));
  const messages: StoredMessage[] = markOwnMessages(judged, config, item.channel, toolKnows)
    .map((message, index) => ({ ...message, automatedEvidence: before[index].automatedEvidence }));
  if (messages.every((message, index) => message.isOperator === before[index].isOperator && message.knownBy === before[index].knownBy)) return item;
  const inbound = messages.findLast((message) => !message.isOperator && message.external !== false) ?? messages.findLast((message) => !message.isOperator);
  const marked: CommsItem = {
    ...item, messages,
    // The time that another message has in keys is not stored.
    ...(inbound?.id === item.sourceMessageId ? {} : { sourceMessageId: inbound?.id ?? null, lastInboundAt: inbound?.sentAt ?? null, keyAt: undefined }),
  };
  const { direction, state, waitReason } = classifyStoredCommsItem(
    // The verdict on the whole conversation rests on the marks that were wrong, so what is left of it decides.
    { ...marked, messages: messages.map(({ earlierMessagesOmitted: _cut, ...message }) => message) },
    namesOf(config), config.workspaces.find(({ id }) => id === item.workspace)?.teamMemberNames
  );
  return { ...marked, direction, state, waitReason };
}

/**
 * The stored messages that still wait for the operator, oldest first, by the rules that make the
 * conversation wait. Each comes with its open questions. A message without one counts too: "the login
 * is broken", or a request in a language in which the rules read no questions.
 */
export function openMessages(
  item: CommsItem, operatorNames: string[] = [], teamMemberNames: string[] = []
): { message: CommsMessage; asks: string[] }[] {
  const messages = messagesForAttention(item.conversationKey, item.messages ?? []);
  const isAnswered = answeredByOwnReaction(messages);
  const { pending, statements } = conversationReplies(messages, teamMemberNames, operatorNames);
  const open = new Map<number, string[]>(statements.map((index) => [index, []]));
  for (const { messageIndex, text } of pending) open.set(messageIndex, [...(open.get(messageIndex) ?? []), text]);
  return [...open].filter(([index]) => !isAnswered(index)).sort(([a], [b]) => a - b).map(([index, asks]) => {
    const whole = messages[index].text;
    const text = ownWords(whole);
    const asksItself = ACTIVE_ASK_RE.test(text) || TEAM_DECISION_REQUEST_RE.test(text);
    // A message with one question comes back whole, with the mail quoted below it.
    const own = asks.map((ask) => (ask === whole && asksItself ? text : ask));
    return { message: { ...messages[index], text }, asks: own.filter((ask) => text.includes(ask)) };
  });
}

/** First-look classification and open messages for a stored row, using the exact collector rules. */
export function firstLookOfStoredItem(
  item: CommsItem, operatorNames: string[] = [], teamMemberNames: string[] = []
): FirstLookResult {
  const attention = classifyStoredCommsItem(item, operatorNames, teamMemberNames);
  const settledBy =
    attention.waitReason === 'operator_replied'
      ? 'operator'
      : attention.waitReason === 'operator_reacted'
        ? 'reaction'
        : attention.waitReason === 'handled_by_team'
          ? 'team'
          : null;
  const open = attention.state === 'needs_reply'
    ? openMessages(item, operatorNames, teamMemberNames).map((entry) => entry.message)
    : [];
  return { ...attention, settledBy, open };
}

/** What someone wrote themselves, without the mail they answer or forward. */
export function ownWords(text: string): string {
  const own = stripForwardedAndQuoted(text);
  return own.replace(/^[ \t]*>.*$/gm, '').trim() || own;
}

/** Stands for a "?" inside a link, which asks nothing: "https://northwind.example/invoice?id=7". */
const LINK_MARK = '\uE000';
const LINK_RE = /\b(?:https?:\/\/|www\.)\S*[^\s?？؟!.,;:)\]]/gi;
/** The text with as many characters as before, and with question marks only where something is asked. */
export const withoutLinkMarks = (text: string): string => text.replace(LINK_RE, (link) => link.replace(/[?？؟]/g, LINK_MARK));

const REQUEST_RE = /[?？؟]|\b(?:please|let me know|(?:can|could|would|will) you|(?:i|we) (?:still )?need)\b/i;
// "How are you?" waits for nothing. "How are you getting on with the logo?" does.
const SMALL_TALK_RE = new RegExp(`(?<!\\p{L})(?:how (?:are|have) (?:you|things)(?: been| doing| going)?|how(?:['’]?s| is) (?:it going|everything|life)|` +
  `what['’]?s up|wie geht(?:['’]?s| es)(?: dir| euch| ihnen)?|alles (?:gut|klar)(?: bei (?:dir|euch|ihnen))?|qu[eé] tal(?: todo| est[aá]s)?|` +
  `c[oó]mo (?:est[aá][sn]?|vas?|andas|te va|vai)|(?:comment )?[çc]a va(?: bien)?|comment (?:vas|allez)[- ](?:tu|vous)|(?:tu vas|vous allez) bien|` +
  `come (?:stai|sta|va)|tutto bene|tudo (?:bem|bom)|hoe gaat het(?: met (?:je|jou|u))?|alles goed|nas[ıi]ls[ıi]n(?:[ıi]z)?|как дела)` +
  `(?:\\s+\\p{L}+)?\\s*(?:[?？؟!.,]|$)|كيف حالك|कैसे (?:हो|हैं)|お元気|你好吗|잘 지내`, 'giu');
// "Let me know if you have any questions" asks for nothing. "Do you have any feedback on the poster?" does.
const HAVE_QUESTIONS = `(?:you (?:have|need)|there(?: is| are|['’]s)) (?:(?:any|some|more|further|other|additional) )*` +
  `(?:questions?|queries|concerns?|doubts?|issues?|problems?|trouble|help|anything|something)\\b(?: (?:else|about|on|regarding|with|from|or)\\b[^,;.?!]*)?`;
const OFFER_RE = new RegExp(`^\\W*(?:and |but |so )?if ${HAVE_QUESTIONS}[^?]*|\\bif ${HAVE_QUESTIONS}|\\blet me know if anything\\b[^,;.?!]*|` +
  `\\bif (?:i|we) can (?:help|assist|support|do)\\b[^,;.?!]*|` +
  `\\bdo you (?:have (?:any )?(?:(?:more|further|other) )?(?:questions?|queries)|need (?:any (?:more |further )?help|anything))\\b[^,;.?!]*|` +
  `(?:please )?(?:\\bfeel free|\\b(?:do not|don['’]?t) hesitate)\\b[^,;.?!]*`, 'gi');
/** What goes with an offer. Alone, "let me know" asks. */
const GET_IN_TOUCH_RE = /\b(?<!\b(?:please|just|do|and) )(?:(?:please|just|do|and) )*(?:let (?:me|us) know|(?:contact|call|ask|write|message|text) (?:me|us)|reach out|get in touch)\b/gi;
/** A way to say that a file is attached, or that something is so. */
const POLITE_START_RE = /\bplease (?:find|see)\b/i;
const POLITE_STATEMENT_RE = /^please (?:find|see)\b[^]*\b(?:attached|attachment|enclosed|below|above)\b/i;
/** Where the first "please find" has no such word behind it, no later one has either, so only the first is read. */
const withoutPoliteStatements = (text: string): string => text.replace(/[^?]+/g, (part) => {
  const start = part.search(POLITE_START_RE);
  return start < 0 ? part : part.slice(0, start) + part.slice(start).replace(POLITE_STATEMENT_RE, ' ');
}).replace(/\bplease note\b/gi, ' ');

const GREETING = `^\\W*(?:hi|hey|hello|good (?:morning|afternoon|evening)|hallo|moin|servus|guten (?:morgen|tag|abend)|hola|` +
  `buen[oa]s(?: d[ií]as| tardes| noches)?|salut|bonjour|bonsoir|coucou|ciao|buongiorno|buonasera|ol[áa]|oi|bom dia|boa tarde|merhaba|selam|cześć|hej|` +
  `привет|здравствуйте|مرحبا|السلام عليكم|नमस्ते|こんにちは|お疲れ様です|你好|안녕하세요)`;
const GREETING_RE = new RegExp(`${GREETING}(?:[\\s,]+\\p{L}+){0,2}[^\\p{L}\\p{N}]*$`, 'iu');
/** Without the words after it, which can be a name and can be "yes, Friday". */
const ONLY_GREETING_RE = new RegExp(`${GREETING}[^\\p{L}\\p{N}]*$`, 'iu');

const countWords = (text: string) =>
  text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{M}\p{N}]+/gu)?.length ?? 0;

/** A sentence without small talk and offers. Empty when nothing else is said, as in "How are you, Dana?". */
function besidesSmallTalk(sentence: string): string {
  if (GREETING_RE.test(sentence) || countWords(sentence) === 0) return '';
  const withoutOffer = sentence.replace(OFFER_RE, ' ');
  const rest = (withoutOffer === sentence ? sentence : withoutOffer.replace(GET_IN_TOUCH_RE, ' ')).replace(SMALL_TALK_RE, ' ');
  return rest === sentence || (countWords(rest) > 2 && !GREETING_RE.test(rest)) ? rest : '';
}

/** A text without the sentences that are only a greeting, small talk or an offer. Empty when it holds nothing else. */
export const withoutSmallTalk = (text: string): string => text.split(SENTENCE_BREAK_RE).filter(besidesSmallTalk).join(' ');

/** The sentences of a text that ask for something. */
export const askingParts = (text: string): string[] =>
  text.split(SENTENCE_BREAK_RE).filter((part) => REQUEST_RE.test(withoutPoliteStatements(besidesSmallTalk(withoutLinkMarks(part)))));

/** Words of four letters or more in which two messages agree that are about different things. */
const WORDS_OF_ASKING = new Set((`could would should please send sent share shared give given tell know need want like look check make take
  kannst können könnt könnte könnten könntest würde würden würdest bitte schick schicke schicken schickst sende senden gibst geben sagen brauche brauchen
  nicht eine einen einem einer habe haben sind wird werden auch oder aber dass wenn dann schon noch mehr sehr euch ihnen unser unsere dein deine mein meine
  diese dieser dieses mich dich
  puedes puede pueden podrías podría podéis favor envía enviar envías mandar mandas manda necesito necesitas quiero tienes tiene para como pero esta este esto
  está cuando porque también todo gracias hola
  peux pouvez pourrais pourriez peut envoyer envoie envoyez besoin avez avec pour dans vous nous votre notre plaît merci bonjour cette quand mais plus être sont
  puoi potresti potete favore mandarmi inviare inviarmi bisogno avete quando questo questa sono anche grazie ciao della
  pode podes poderia podia enviar envia preciso precisa você isso também obrigado
  kunt kunnen willen alsjeblieft alstublieft sturen stuur geven nodig heeft hebben voor niet deze maar naar jullie`).split(/\s+/));

const CLAUSE_BREAK_RE = /(?<=[.!?？؟;,،؛])\s+|(?<=[。！？，、])/;
/** "By the way, did you pay?" says nothing before it asks. */
const LEAD_IN_RE = new RegExp(`(?<!\\p{L})(?:sorry|also|well|so|oh|and|but|by the way|btw|(?:a |one )?quick question|(?:one more|another) thing|actually|anyway|` +
  `übrigens|apropos|noch (?:was|etwas)|sag mal|entschuldigung|und|por cierto|oye|perdón|perdona|disculpa|y|au fait|dis|pardon|désolée?|et|` +
  `a proposito|scusa|senti|a propósito|desculpa|trouwens)(?!\\p{L})`, 'giu');

/** What a message says besides asking. "By Friday, and is the poster ready?" says "By Friday,". */
const statementsIn = (text: string, names: string[] = []): string =>
  text.split(CLAUSE_BREAK_RE).filter((part) => {
    if (askingParts(part).length > 0 || !besidesSmallTalk(part)) return false;
    const words = names.reduce((rest, name) => rest.replaceAll(name, ' '), part).replace(LEAD_IN_RE, ' ');
    return countWords(words) > 0;
  }).join(' ');

/** Asks for something to be done. "Can you send the logo?" does, "Can you tell me when it starts?" asks to know. */
const ASKS_TO_DO_RE = new RegExp(`\\b(?:please|(?:can|could|would|will) you|(?:i|we) (?:still )?need)\\b` +
  `(?!\\W+(?:(?:please|just|maybe|also|kindly|to)\\W+){0,8}(?:tell|say|know|explain|confirm|advise|remember|let (?:me|us) know|be|come|join|make it|like|want|prefer|think)\\b)`, 'i');

/** "We need two more days" asks for nothing. "I need your signature" does. */
const CLEAR_REQUEST_RE =
  /[?？؟]|\b(?:please|let me know|(?:can|could|would|will) you)\b|^(?:(?!\bneed\b).)*\bneed\b.*\byou(?:rs?)?\b/im;

const whatItSays = keeping((text) => statementsIn(ownWords(text)));

/** Whether a message on another channel says something about what was asked. "Which contract do you mean?" only asks back. */
export const speaksAbout = (ask: string, text: string): boolean => sharesTopicWithAsk(ask, whatItSays(text), WORDS_OF_ASKING);

/**
 * What the operator asked and nobody on the other side answered: the same rules, seen from the other
 * side. It claims less than they do. Only a clear question or request counts, and only while no later
 * message of theirs could be the answer.
 */
export function openQuestions(
  item: Pick<CommsItem, 'conversationKey' | 'messages'>, names: string[] = [], teamMemberNames: string[] = []
): { message: CommsMessage; asks: string[] }[] {
  const isSomeoneElse = teamOrMachine(teamMemberNames);
  const said = messagesForAttention(item.conversationKey, item.messages ?? [])
    .map((message) => ({ ...message, text: withoutLinkMarks(ownWords(message.text)) }))
    .filter((message) => message.external !== false && (message.isOperator || (!isSomeoneElse(message.sender) && !ONLY_GREETING_RE.test(message.text))));
  const asksIn = (text: string) => askingParts(text).filter((part) => CLEAR_REQUEST_RE.test(part));
  const asked = said.map(({ isOperator, text }) => (isOperator ? asksIn(text) : []));
  if (asked.every((parts) => parts.length === 0)) return [];
  const turned = said.map((message) => ({ ...message, isOperator: !message.isOperator }));
  // What each of their messages says, read once for all questions. "Thanks" says nothing about any of them.
  const heard = new Map<number, { yes: boolean; told: string }>();
  const hear = (index: number) => {
    const known = heard.get(index);
    if (known) return known;
    const closing = closingOf(turned[index].text, names, true);
    const found = { yes: closing === 'yes', told: closing ? '' : statementsIn(turned[index].text, names) };
    heard.set(index, found);
    return found;
  };
  // Whether what they said at `index` is about something else that was asked before.
  const isAboutAnother = (told: string, ask: string, index: number) => !sharesTopicWithAsk(ask, told, WORDS_OF_ASKING) &&
    asked.slice(0, index).flat().some((other) => !other.includes(ask) && sharesTopicWithAsk(other, told, WORDS_OF_ASKING));
  // One of two questions answered in Spanish, or with a photo, leaves the rules both.
  const mayBeAnswered = ({ messageIndex, text }: PendingAsk) => {
    let isNext = true;
    let theySaid = false;
    for (let index = messageIndex + 1; index < turned.length; index++) {
      const reply = turned[index];
      if (!reply.isOperator) {
        isNext &&= !theySaid;
        continue;
      }
      if (isBridgeStubText(reply.text)) {
        if (!/sticker/i.test(reply.text)) return true;
        continue;
      }
      const { yes, told } = hear(index);
      // "👍" and "Perfect" say yes to what was asked just before.
      if (yes && isNext) return true;
      if (!told) continue;
      theySaid = true;
      // Right after a question, "The printers have it on Monday" is the answer, whatever it names.
      if (isNext && !ASKS_TO_DO_RE.test(text) && !isAboutAnother(told, text, index)) return true;
      if (answersAsk(text, told, 'direct')) return true;
    }
    return false;
  };
  const open = new Map<number, string[]>();
  for (const ask of conversationReplies(turned, [], names, true).pending) {
    const asks = asksIn(ask.text);
    if (asks.length > 0 && !mayBeAnswered(ask)) open.set(ask.messageIndex, [...(open.get(ask.messageIndex) ?? []), ...asks]);
  }
  const shown = (text: string) => text.replaceAll(LINK_MARK, '?');
  return [...open].map(([index, asks]) => ({ message: { ...said[index], text: shown(said[index].text) }, asks: asks.map(shown) }));
}

/**
 * By what a note is filed: its file and the account first, and then these together with the contact, the title and for a mail the
 * other side and the subject. The first of the two that names a workspace decides.
 */
function filedBy(file: string, { account, source, contact, title }: ParsedFrontmatter, channel: string, parsed: ParsedMessageBlock, isOperatorLast: boolean): { hints: [string, string]; counterparty: string | null } {
  const hint = `${file} ${account} ${source}`;
  // An email row is one thread with one person, so it is named after that person, not the inbox.
  const otherSide = channel === 'Email' ? (isOperatorLast ? parsed.recipient ?? '' : parsed.lastSender) : '';
  const counterparty = otherSide && otherSide !== 'Email' ? otherSide : null;
  return { hints: [hint, `${hint} ${contact} ${title}${counterparty ? ` ${counterparty} ${parsed.subjectOverride ?? ''}` : ''}`], counterparty };
}

/**
 * One note as a conversation: what it is filed by, all names in it, those of the person's colleagues apart, its day, and its messages. Notes
 * with the same `key` are parts of one, and for a look also those with the same `thread`, the ID that the mailbox gave.
 */
export interface NoteTalk {
  file: string; key: string; thread?: string | null; channel: VaultCommsChannel; title: string; hints: string[]; names: string[]; colleagues: string[];
  day: string | null; isSent: boolean; messages: NotedMessage[];
}

const personIn = (one: string | RecipientBox): Person => {
  if (typeof one !== 'string') return { address: one.address ?? null, names: [one.name ?? ''].filter(Boolean) };
  return { address: /[^\s<>"',;]+@[^\s<>"',;]+/.exec(one)?.[0] ?? null, names: [one.replace(/<[^>]*>/g, '').trim()].filter(Boolean) };
};

/** Whether a file of this name is a conversation that Dusk may show. */
export const isNoteFile = (filename: string): boolean => !shouldSkipFilename(filename);

/**
 * The conversation in a note, of any age, with the person's own messages marked. Null for one that Dusk does not show. It has up to
 * `most` letters of each message, and a call with its transcript.
 */
export function talkInNote(filename: string, content: string, config: Pick<RuntimeConfig, 'operatorNames' | 'operatorEmail' | 'me'>, most: number): NoteTalk | null {
  const fm = parseFrontmatter(content, filename);
  if (!isNoteFile(filename) || fm.internal || !fm.channel) return null;
  const ownAddresses = [...(config.operatorEmail ? [config.operatorEmail] : []), ...(config.me?.addresses ?? [])];
  const parsed = extractLastMessages(content, fm.channel, config.operatorNames, config.operatorEmail, ownAddresses, namesOf(config), most);
  if (!parsed) return null;
  const messages = markOwnMessages(parsed.messages, config, fm.channel);
  // As in Comms, the key and the client of a mail that the person sent go by whom it went to.
  if (fm.channel === 'Email') parsed.isOperatorLast = messages.at(-1)!.isOperator;
  const isMail = fm.channel === 'Email' || fm.channel === 'Missive';
  const head = isMail ? boxesAbove(/^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? '') : [];
  const people = namesOfOthers([...(parsed.people ?? []), ...head].map(personIn), ownAddresses);
  return {
    file: filename, key: conversationKeyForVaultFile(filename, fm.channel, parsed, fm.account), thread: parsed.sourceThread ?? null, channel: fm.channel, title: parsed.subjectOverride || fm.title, isSent: /-(?:sent|outbox)\b/i.test(filename),
    hints: filedBy(filename, fm, fm.channel, parsed, parsed.isOperatorLast).hints,
    names: [`${filename} ${fm.account} ${fm.source}`, fm.contact, fm.title, parsed.subjectOverride ?? '', ...people.names].filter(Boolean), colleagues: people.colleagues, day: fm.day, messages,
  };
}

export function collectVaultComms(config: RuntimeConfig): VaultCommsResult {
  const meetingsDir = path.join(config.vaultDir, 'meetings');
  if (!fs.existsSync(meetingsDir)) return { items: [], scannedOk: false, supersededFiles: [] };

  const cutoffMs = Date.now() - 7 * 24 * 3600 * 1000;
  const items: CommsItem[] = [];
  const resolved = new Set<string>();
  const supersededFiles: string[] = [];
  const notedMails: NotedMail[] = [];

  interface Candidate {
    f: string;
    full: string;
    mtimeMs: number;
    /** YYYYMMDD from the filename, or from the modification time when the name has no date. */
    fileDate: number;
    snapshotClock: number;
    channel: VaultCommsChannel;
  }
  interface Loaded {
    fm: ParsedFrontmatter;
    parsed: ParsedMessageBlock;
  }

  // Newest first by what the filename says. The modification time only breaks ties, because a
  // git checkout or a late rewrite of an old snapshot makes it newer than the file really is.
  const newestFirst = (a: Candidate, b: Candidate): number =>
    b.fileDate - a.fileDate ||
    b.snapshotClock - a.snapshotClock ||
    b.mtimeMs - a.mtimeMs ||
    b.f.localeCompare(a.f);

  const readFrontmatterPrefix = (filePath: string): string => {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(8192);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.subarray(0, bytesRead).toString('utf8');
      // If frontmatter is longer than 8 KiB without closing delimiter, fall back to full file read
      if (head.startsWith('---') && !/^---\r?\n[\s\S]*?\r?\n---/.test(head)) {
        return fs.readFileSync(filePath, 'utf8');
      }
      return head;
    } finally {
      fs.closeSync(fd);
    }
  };

  const loadedCache = new Map<string, Loaded | null>();
  const load = (entry: Candidate): Loaded | null => {
    const cached = loadedCache.get(entry.f);
    if (cached !== undefined) return cached;
    let result: Loaded | null = null;
    try {
      const content = fs.readFileSync(entry.full, 'utf8');
      const fm = parseFrontmatter(content, entry.f);
      if (!fm.internal && fm.channel) {
        const ownAddresses = [
          ...(config.operatorEmail ? [config.operatorEmail] : []),
          ...(config.me?.addresses ?? []),
        ];
        const parsed = extractLastMessages(content, fm.channel, config.operatorNames, config.operatorEmail, ownAddresses, namesOf(config));
        if (parsed) {
          parsed.archiveBackfill = archiveBackfill(entry.f, content);
          result = { fm, parsed };
        }
      }
    } catch {
      // File may have been renamed or deleted by a concurrent vault sync; skip cleanly
      result = null;
    }
    loadedCache.set(entry.f, result);
    return result;
  };

  try {
    const candidates: Candidate[] = [];
    for (const f of fs.readdirSync(meetingsDir)) {
      if (shouldSkipFilename(f)) continue;
      const full = path.join(meetingsDir, f);
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.mtimeMs < cutoffMs) continue;
        const fmPeek = parseFrontmatter(readFrontmatterPrefix(full), f);
        if (fmPeek.internal || !fmPeek.channel) continue;
        candidates.push({
          f,
          full,
          mtimeMs: st.mtimeMs,
          fileDate: extractVaultFileDate(f) || dateNumberFromMs(st.mtimeMs),
          snapshotClock: extractSnapshotClock(f),
          channel: fmPeek.channel,
        });
      } catch {
        continue;
      }
    }
    candidates.sort(newestFirst);

    // The key of a mail that the person sent names whom it went to, so who wrote is found out before there are keys.
    for (const entry of candidates) {
      const mail = entry.channel === 'Email' ? load(entry)?.parsed : null;
      if (!mail) continue;
      const [message] = mail.messages;
      const [marked] = markOwnMessages([{ ...message, automatedEvidence: mail.bodyLooksAutomated }], config, 'Email');
      mail.messages = [{ ...marked, automatedEvidence: message.truncated ? Boolean(mail.bodyLooksAutomated) : message.automatedEvidence }];
      mail.isOperatorLast = marked.isOperator;
    }

    // Group every candidate by conversation. Because candidates are already newest first, each
    // group is newest first too, so an empty or half-written newest snapshot falls back to the
    // previous valid one for the same conversation.
    const groups = new Map<string, Candidate[]>();
    for (const entry of candidates) {
      let key: string;
      if (entry.channel === 'Email') {
        const loaded = load(entry);
        if (!loaded) continue;
        key = conversationKeyForVaultFile(
          entry.f,
          loaded.fm.channel ?? entry.channel,
          loaded.parsed,
          loaded.fm.account
        );
      } else {
        key = conversationKeyForVaultFile(entry.f, entry.channel);
      }
      const group = groups.get(key);
      if (group) group.push(entry);
      else groups.set(key, [entry]);
    }

    const orderedGroups = Array.from(groups.entries()).sort(
      ([, a], [, b]) =>
        b[0].fileDate - a[0].fileDate || b[0].mtimeMs - a[0].mtimeMs || b[0].f.localeCompare(a[0].f)
    );

    for (const [conversationKey, group] of orderedGroups) {
      const winnerIndex = group.findIndex((entry) => load(entry) !== null);
      if (winnerIndex < 0) continue;
      const entry = group[winnerIndex];
      const { fm, parsed } = load(entry)!;
      const channel = fm.channel ?? entry.channel;

      // Merge earlier files of the same WhatsApp chat or Email thread so the full conversation
      // and unanswered-question burst stay intact across snapshots and days. Preserve distinct
      // event/message IDs and distinct timestamps (never collapsing two separate "Yes." replies),
      // while deduplicating replayed identical IDs across snapshots.
      const isSyntheticCommsId = (msg: Pick<CommsMessage, 'id' | 'syntheticId'>) =>
        msg.syntheticId !== undefined
          ? msg.syntheticId
          : /^(?:wa|email|missive|call)_[a-f0-9]{12}$/i.test(msg.id) || /^missive_\d+$/i.test(msg.id);
      const writtenText = (msg: CommsMessage) => (msg.keyText ?? msg.text).replace(/\s+/g, ' ').trim();
      const initialSeen = new Set<string>();
      let messages = parsed.messages
        .filter((m) => {
          if (!isSyntheticCommsId(m)) {
            if (initialSeen.has(m.id)) return false;
            initialSeen.add(m.id);
          }
          return true;
        })
        .map((m) => ({
          ...m,
          sentAt: m.sentAt ?? new Date(entry.mtimeMs).toISOString(),
          _hasExplicitSentAt: Boolean(m.sentAt),
        }));
      if (channel === 'WhatsApp' || channel === 'Email') {
        const maxMergeFiles = channel === 'Email' ? MAX_EMAIL_MERGE_FILES : MAX_WHATSAPP_MERGE_FILES;
        const older = group.slice(winnerIndex + 1, winnerIndex + 1 + maxMergeFiles * 2);
        let mergedFiles = 0;
        for (const prev of older) {
          if (mergedFiles >= maxMergeFiles) break;
          const prevLoaded = load(prev);
          if (!prevLoaded) continue;
          const seen = new Set(messages.map((m) => m.id));
          const seenSyntheticTimed = new Set(
            messages
              .filter((m) => isSyntheticCommsId(m) && m._hasExplicitSentAt && m.sentAt)
              .map((m) => `${m.sender.toLowerCase()}|${m.sentAt}|${writtenText(m)}`)
          );
          const seenUndatedBodies = new Set(
            messages
              .filter((m) => isSyntheticCommsId(m) && !m._hasExplicitSentAt)
              .map((m) => `${m.sender.toLowerCase()}|${writtenText(m)}`)
          );
          const prevMessages = prevLoaded.parsed.messages
            .filter((m) => {
              if (seen.has(m.id)) return false;
              if (!isSyntheticCommsId(m)) {
                seen.add(m.id);
                return true;
              }
              const normText = writtenText(m);
              if (m.sentAt) {
                const key = `${m.sender.toLowerCase()}|${m.sentAt}|${normText}`;
                if (seenSyntheticTimed.has(key)) return false;
                seen.add(m.id);
                seenSyntheticTimed.add(key);
                return true;
              }
              const key = `${m.sender.toLowerCase()}|${normText}`;
              if (seenUndatedBodies.has(key)) return false;
              seen.add(m.id);
              seenUndatedBodies.add(key);
              return true;
            })
            .map((m) => ({
              ...m,
              sentAt: m.sentAt ?? new Date(prev.mtimeMs).toISOString(),
              _hasExplicitSentAt: Boolean(m.sentAt),
            }));
          if (prevMessages.length === 0) continue;
          mergedFiles++;
          messages = [...prevMessages, ...messages];
        }
      }
      messages = messages.slice(-MAX_READ_MESSAGES);
      if (channel !== 'Email') messages = markOwnMessages(messages, config, channel);
      const newest = messages.at(-1);
      const isOperatorLast = parsed.isOperatorLast || (newest?.isOperator === true && newest.sender === parsed.lastSender);
      const cleanMessages = messages.map(({ _hasExplicitSentAt: _ignored, keyAt: _key, ...rest }) => rest);
      const updatedIso = lastActivityIso(cleanMessages, entry.mtimeMs);
      for (const candidate of group) loadedCache.delete(candidate.f);

      const id = `comm_${crypto.createHash('sha1').update(conversationKey).digest('hex').slice(0, 14)}`;

      // File name and account come first, so an external sender's subject line can never redirect
      // an email into an unrelated isolated workspace.
      const { hints, counterparty } = filedBy(entry.f, fm, channel, parsed, isOperatorLast);
      const contact = (counterparty && senderDisplayName(counterparty)) || fm.contact;
      const workspace = workspaceNamedBy(config, hints) ?? fallbackWorkspaceId(config);

      const attention = classifyConversation({
        channel,
        parsed: { ...parsed, isOperatorLast, messages: cleanMessages },
        sourceFile: entry.f,
        operatorNames: namesOf(config),
        teamMemberNames: config.workspaces.find((ws) => ws.id === workspace)?.teamMemberNames,
      });
      if (attention.waitReason === 'handled_by_team' || attention.waitReason === 'operator_replied' ||
          (attention.waitReason === 'acknowledged' && cleanMessages.some((m) => m.isOperator || withdrawalScope(m.text)))) {
        resolved.add(id);
      }
      const latest = channel === 'Calls' ? parsed.lastLine : `${parsed.lastSender}: ${parsed.lastLine}`;
      const inbound =
        messages.findLast((message) => !message.isOperator && message.external !== false) ??
        messages.findLast((message) => !message.isOperator);
      const keyAt = (inbound ?? messages.at(-1))?.keyAt;
      if (channel === 'Email' && fm.source === 'zoho-mail' && fm.account && inbound?.sentAt) {
        notedMails.push({
          row: id, workspace, account: fm.account, mail: /^\d+$/.test(inbound.id) ? inbound.id : null,
          thread: parsed.sourceThread ?? null, sender: inbound.sender, at: Date.parse(inbound.sentAt),
        });
      }
      items.push({
        id,
        workspace,
        channel,
        sourceMessageId: inbound?.id ?? null,
        lastInboundAt: inbound?.sentAt ?? null,
        lastActivityAt: cleanMessages.at(-1)?.sentAt ?? null,
        ...(keyAt ? { keyAt } : {}),
        direction: attention.direction,
        state: attention.state,
        conversationKey,
        waitReason: attention.waitReason,
        contact,
        subject: parsed.subjectOverride
          ? `${parsed.subjectOverride} · ${fm.date}`
          : `${fm.title} · ${fm.date}`,
        fullText: parsed.tailBlock,
        ...conversationPreview(cleanMessages, latest, attention.pending, attention.open, namesOf(config)),
        sourceFile: entry.f,
        threadId: null,
        threadLink: null,
        createdAt: updatedIso,
        updatedAt: updatedIso,
      });
    }
    const selected = selectVaultConversations(items, resolved);
    // Only prune older snapshots when we are returning their replacement.
    for (const item of selected) {
      for (const candidate of groups.get(item.conversationKey!) ?? []) {
        if (candidate.f !== item.sourceFile) supersededFiles.push(candidate.f);
      }
    }
    return { items: selected, scannedOk: true, supersededFiles, notedMails };
  } catch (err) {
    console.warn('[comms-collector] failed:', (err as Error).message);
    return { items, scannedOk: false, supersededFiles };
  }
}
