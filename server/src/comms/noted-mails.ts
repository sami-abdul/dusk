import type { Store } from '../db.js';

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

const addressIn = (text: string) => /[^\s<>"]+@[^\s<>"]+/.exec(text)?.[0].toLowerCase() ?? null;
const isSameSender = (note: string, mail: string) => {
  const [noted, sent] = [addressIn(note), addressIn(mail)];
  return noted ? noted === sent : note.trim() !== '' && mail.replace(/<[^>]*>/, '').trim().toLowerCase() === note.trim().toLowerCase();
};
const timeOf = (mail: StoredMail) => Date.parse(mail.lastInboundAt ?? '');

/** Whether both are the same mail. The subject says nothing: two mails can have the same one. */
const isSame = (note: NotedMail, mail: StoredMail): boolean => {
  if (note.mail || note.thread) return note.mail === mail.sourceMessageId;
  return note.at === timeOf(mail) && isSameSender(note.sender, mail.sender);
};
/** Whether the mailbox has the conversation of this note and has read it at least as far. */
const isCovered = (note: NotedMail, mail: StoredMail) =>
  isSame(note, mail) || (note.thread !== null && note.thread === mail.conversationKey && note.at <= timeOf(mail));

/** The note that a mail of the mailbox stands in too. `own` are the addresses of the mailbox. */
export const noteOf = (notes: readonly NotedMail[], own: readonly string[], mail: StoredMail): NotedMail | undefined => {
  const its = notes.filter((note) => own.includes(note.account));
  return its.find((note) => isSame(note, mail)) ?? its.find((note) => isCovered(note, mail));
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
    for (const note of notes) {
      if (own && !own.includes(note.account)) continue;
      const known = own ? mails : mails.filter((mail) => mail.linkedReply?.answer && note.mail === mail.sourceMessageId);
      const same = known.find((mail) => isSame(note, mail));
      const mail = same ?? known.find((one) => isCovered(note, one));
      if (!mail) continue;
      joined.add(note.row);
      store.placeNotedMail(mail.id, note.workspace);
      // What the person did with the note counts for the mail.
      const before = store.getCommsById(note.row);
      if (!before) continue;
      const item = store.getCommsById(mail.id);
      if (same && item?.state === 'needs_reply') {
        if (before.state === 'archived') store.updateCommsState(mail.id, 'archived');
        else if (before.state === 'waiting' && before.waitReason === 'dismissed') store.resolveCommsEvent(item, 'dismissed');
      }
      store.deleteComms(note.row);
    }
  });
  return joined;
}
