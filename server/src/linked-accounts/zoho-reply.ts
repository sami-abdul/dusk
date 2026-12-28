import { readHeaders, readPage, sendReply, type ZohoListed } from '../connectors/zoho/mail.js';
import { ZOHO_PAGE, zohoProblemWords, type ZohoAccount } from '../connectors/zoho/account.js';
import { ServiceError } from '../connectors/sign-in/index.js';
import { answerAddress, answeredUntil, readBack, type StoredMail } from './zoho-mail.js';
import { alsoAnswered, relinked, unknown, type Answerable, type Refusal } from './reply.js';

/**
 * Sends one reply from the person's Zoho mailbox. The answer has to say in its body that the reply went out. Anything
 * that leaves this open is "unsure", and it is not sent again.
 */

const nothingWent = (status: number, words: string): Refusal => ({ status, error: `${words} Nothing went out.` });
const mayNotSend = nothingWent(403, 'Zoho does not let this sign-in send mail. Most likely its code was made without the right ZohoMail.messages.CREATE. If so, disconnect Zoho Mail in Settings, Tools, copy all the rights there and connect it again.');
const signedOut = nothingWent(409, 'Sign in to Zoho Mail again to reply.');

const problemOf = (error: unknown) => {
  if (!(error instanceof ServiceError)) throw error;
  return error;
};

export async function sendZohoReply(
  zoho: Pick<ZohoAccount, 'ask' | 'notes'>, item: Answerable, stored: () => StoredMail[], html: string
): Promise<Refusal | null> {
  const { generation, recipient, from, subject, firstLines } = item.linkedReply;
  const { sourceMessageId: mail } = item;
  const notes = zoho.notes();
  if (!notes) return relinked;
  const ask = zoho.ask(generation);
  try {
    // The last look can be a minute old, and the person may have answered in Zoho since.
    const at = Date.parse(item.lastInboundAt ?? item.createdAt);
    const first = await readPage(ask, notes.mailbox, notes.inbox, { limit: ZOHO_PAGE });
    // Zoho names the conversation of a mail only once it is answered, so the mail itself has to be found.
    const inbox = first.ids.includes(mail) ? { ...first, from: at, whole: true } : await readBack(ask, notes.mailbox, notes.inbox, first, at - 1);
    // After a pause the answer can stand behind the newest ones, so this goes back to the last look.
    const sent = await readBack(ask, notes.mailbox, notes.sent, await readPage(ask, notes.mailbox, notes.sent, { limit: ZOHO_PAGE }), notes.looked);
    const now = new Map<string, ZohoListed>(inbox.mails.map((one) => [one.id, one]));
    const threadOf = (row: StoredMail) => now.get(row.sourceMessageId ?? '')?.thread ?? row.conversationKey ?? '';
    const answered = answeredUntil(sent.mails, stored(), threadOf);
    const hasLeft = inbox.whole && at > inbox.from && !now.has(mail) && !inbox.odd.includes(mail) && !inbox.odd.includes(null);
    if (hasLeft || at <= (answered.get(threadOf(item)) ?? 0)) return alsoAnswered(item.channel);
    // An answer from Zoho may stand in the part that did not come.
    if (!sent.whole || !inbox.whole) return nothingWent(502, 'The mailbox changed while it was read. Try again.');
    if (firstLines) {
      // Its headers were not read, because that could have marked it as read.
      const address = answerAddress(recipient, await readHeaders(ask, notes.mailbox, notes.inbox, mail), notes.own);
      if (address !== recipient) return nothingWent(409, `This mail wants its answer at ${address}. Answer it in Zoho.`);
    }
  } catch (error) {
    const { problem } = problemOf(error);
    if (problem === 'signed_out') return signedOut;
    if (problem === 'gone') return relinked;
    return nothingWent(502, `Zoho Mail ${zohoProblemWords(error as ServiceError)}.`);
  }
  try {
    await sendReply(ask, notes.mailbox, mail, { from: from ?? notes.send[0], to: recipient, subject, html });
    return null;
  } catch (error) {
    switch (problemOf(error).problem) {
      // The look a moment ago worked, so what is missing is the right to send.
      case 'forbidden': case 'signed_out': return mayNotSend;
      case 'refused': return nothingWent(409, 'Zoho did not take this reply.');
      case 'busy': return nothingWent(409, 'Zoho asks to wait a little.');
      default: return unknown;
    }
  }
}
