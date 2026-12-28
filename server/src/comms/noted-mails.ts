import type { Store } from '../db.js';
import { addressesIn } from './addresses.js';

/**
 * Some people have their mail written into their notes by another program, hours after it came. When the mailbox is
 * connected too, such a mail would stand in Comms twice. Then the row of the mailbox stays, because it can be answered,
 * and it stands in the group that the note names.
 */

/** The newest mail of one conversation in the notes, as far as its note says. */
export interface NotedMail {
  /** The row that the note would get. */
  row: string;
  workspace: string;
  /** The mailbox it came to. */
  account: string;
  /** The IDs that Zoho gave the mail and its conversation. */
  mail: string | null;
  thread: string | null;
  sender: string;
  at: number;
}

/** A mail that a look at the mailbox brought. */
type StoredMail = ReturnType<Store['listLinkedMails']>[number];

const isSameSender = (note: string, mail: string) => {
  const [noted, sent] = [addressesIn(note).at(-1), addressesIn(mail).at(-1)];
  return noted ? noted === sent : note.trim() !== '' && mail.replace(/<[^>]*>/, '').trim().toLowerCase() === note.trim().toLowerCase();
};
const timeOf = (mail: StoredMail) => Date.parse(mail.lastInboundAt ?? '');

/** Whether a note without an ID may mean this mail. The subject says nothing: two mails can have the same one. */
const fits = (note: NotedMail, mail: StoredMail) =>
  !note.mail && !note.thread && note.at === timeOf(mail) && isSameSender(note.sender, mail.sender);

/** The mail that a note is about. Without an ID it is the only one that fits, and no other note is about it. */
const sameMail = (note: NotedMail, notes: readonly NotedMail[], mails: readonly StoredMail[]): StoredMail | undefined => {
  if (note.mail || note.thread) return mails.find((mail) => mail.sourceMessageId === note.mail);
  const [mail, another] = mails.filter((one) => fits(note, one));
  const isTaken = !mail || another || notes.some((other) => other !== note && (other.mail === mail.sourceMessageId || fits(other, mail)));
  return isTaken ? undefined : mail;
};

/**
 * Joins the notes with the mails that are stored, and returns the rows of notes that must not stand there any more.
 * `own` is null while the mailbox is not connected. Its mails are gone then, and the notes stand for themselves, except
 * for one that was answered from here.
 */
export function joinNotedMails(store: Store, notes: readonly NotedMail[], own: readonly string[] | null): Set<string> {
  const joined = new Set<string>();
  if (notes.length === 0) return joined;
  const mails = store.listLinkedMails('zoho-mail');
  if (mails.length === 0) return joined;
  store.transaction(() => {
    const here = notes.filter((note) => !own || own.includes(note.account));
    for (const note of here) {
      const known = own ? mails : mails.filter((mail) => mail.linkedReply?.answer && note.mail === mail.sourceMessageId);
      const same = sameMail(note, here, known);
      // The mailbox may have read the conversation further than its note.
      const its = known.filter((mail) => mail === same || (note.thread !== null && note.thread === mail.conversationKey && note.at <= timeOf(mail)));
      if (its.length === 0) continue;
      joined.add(note.row);
      for (const mail of its) store.placeNotedMail(mail.id, note.workspace);
      // What the person did with the note counts for the mail.
      const before = store.getCommsById(note.row);
      if (!before) continue;
      const item = same && store.getCommsById(same.id);
      if (item?.state === 'needs_reply') {
        if (before.state === 'archived') store.updateCommsState(item.id, 'archived');
        else if (before.state === 'waiting' && before.waitReason === 'dismissed') store.resolveCommsEvent(item, 'dismissed');
      }
      store.deleteComms(note.row);
    }
  });
  return joined;
}
