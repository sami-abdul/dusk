import { createHash } from 'node:crypto';
import { commsDisplayName, draftWords, readCommsRow } from '@dusk/shared/comms-people';
import { isAutomatedContent, ownWords, teamOrMachine } from '../../collectors/comms.js';
import { withoutSlackMarks } from '../../comms/people.js';
import type { CommsItem } from '../../types.js';
import { signsIn, type Signs } from './signs.js';

/** One message as somebody sent it. */
export interface Said {
  /** Names it for good, also when another row holds its conversation by then. */
  key: string;
  at: string;
  /** The person wrote it, or an agent of theirs did. */
  out: boolean;
  /** Whom it is from, or to when it is `out`, as the channel calls them. */
  who: string;
  /** Their own words, without what they quote. */
  text: string;
  /** The message that the person answered with it, in Dusk. */
  answers?: string;
}

/** A stored conversation, or a draft. */
export interface Talk {
  id: string;
  /** What its channel knows it by, which is the same for a newer copy of it. */
  chat: string | null;
  channel: string;
  workspace: string;
  /** The group it stands in. */
  group: string | null;
  /** Whom it is with, or the name of the group chat. */
  with: string;
  /** Whether several people speak in this conversation. */
  several: boolean;
  /** What the subject of a mail names. Each message in it is about that. */
  subject: Signs | null;
  /** The subject line of a mail, or null for chats. */
  mailSubject: string | null;
  said: Said[];
  /** Of a draft: the thread that wrote it, its words, and when it was written. */
  draft: { thread: string | null; link: string | null; words: string; at: string } | null;
}

const isMachine = teamOrMachine([]);
const NO_NAME = /^(?:contact|email|missive|system|teammate|unknown|whatsapp)$/i;
const isMail = (channelGroup: string) => channelGroup === 'Email' || channelGroup === 'Missive';

/** The words of a text and nothing else, to find a draft again in what was sent. */
export const wordsOnly = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** Agents write the subject of a mail in the first line of its draft. */
const withoutSubject = (text: string) => text.replace(/^\s*(?:\*\*)?Subject:.*(?:\n|$)/iu, '');

const keyOf = (item: CommsItem, id: string, at: string, text: string) =>
  `${item.conversationKey ?? item.id}/${id || createHash('sha1').update(`${at}\n${text}`).digest('hex')}`;

/** What was said in a stored conversation. A call has no messages, and what a machine sent was said by nobody. */
export function talkOf(stored: CommsItem): Talk {
  const item = withoutSlackMarks(stored);
  const { id, channel, workspace, groupId: group = null } = item;
  const { kind, name, channelGroup, group: several } = readCommsRow(item, { isSomeoneElse: isMachine });
  const talk: Talk = { id, chat: item.conversationKey ?? null, channel, workspace, group, with: name, several: Boolean(several), subject: null, mailSubject: null, said: [], draft: null };
  if (kind === 'draft') {
    const text = withoutSubject(draftWords(item.fullText)).trim();
    talk.draft = { thread: item.threadId, link: item.threadLink, words: wordsOnly(text), at: item.createdAt };
    if (item.state === 'approved') talk.said.push({ key: `draft:${id}`, at: item.updatedAt, out: true, who: name, text });
    return talk;
  }
  if (kind === 'call') return talk;
  if (isMail(channelGroup)) {
    talk.subject = signsIn(item.subject);
    talk.mailSubject = item.subject || null;
  }
  for (const message of item.messages ?? []) {
    const text = ownWords(message.text);
    if (!text.trim()) continue;
    if (!message.isOperator && (message.automatedEvidence || isMachine(message.sender)
      || (isMail(channelGroup) && isAutomatedContent({ subject: item.subject, sender: message.sender, text: message.text })))) continue;
    const at = message.sentAt ?? item.lastActivityAt ?? item.updatedAt;
    const key = keyOf(item, message.id, at, text);
    const sender = commsDisplayName(message.sender);
    talk.said.push({ key, at, out: message.isOperator, who: message.isOperator || (!several && (!sender || NO_NAME.test(sender))) ? name : sender, text });
    // An account holds one message in each row, and what the person answered to it beside that.
    const answer = item.linkedReply?.answer;
    if (answer?.text.trim() && !message.isOperator) talk.said.push({ key: `answer:${key}`, at: answer.at, out: true, who: commsDisplayName(item.contact) || name, text: answer.text, answers: key });
  }
  return talk;
}
