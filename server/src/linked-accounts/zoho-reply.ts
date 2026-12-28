import { addressesIn } from '../comms/addresses.js';
import { readHeaders, readPage, sendReply, ZOHO_MOST, type ZohoAsk, type ZohoPage } from '../connectors/zoho/mail.js';
import { zohoProblemWords, type ZohoAccount, type ZohoNotes } from '../connectors/zoho/account.js';
import { ServiceError } from '../connectors/sign-in/index.js';
import { answerAddress } from './zoho-mail.js';
import { relinked, unknown, type Answerable, type Refusal } from './reply.js';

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

const notThere = nothingWent(409, `This mail is not among the newest ${2 * ZOHO_MOST} in your Inbox any more. Look at it in Zoho.`);
const wroteAfter = nothingWent(409, 'You wrote in this conversation after this mail. Look at it in Zoho.');

/**
 * Why a reply must not go out any more: the last look can be a minute old. The mail has to stand in the Inbox, and the
 * person must not have written in its conversation after it. That takes four requests at most.
 */
async function heldBack(ask: ZohoAsk, { mailbox, inbox, sent, own }: ZohoNotes, id: string): Promise<Refusal | null> {
  let page = await readPage(ask, mailbox, inbox, { limit: ZOHO_MOST });
  if (!page.ids.includes(id)) page = await readPage(ask, mailbox, inbox, { start: 1 + ZOHO_MOST, limit: ZOHO_MOST });
  const mail = page.mails.find((one) => one.id === id);
  if (!mail) return notThere;
  if (!mail.inTalk) return null;
  const isAnswered = ({ mails }: ZohoPage) =>
    mails.some((one) => one.thread === mail.thread && one.at > mail.at && addressesIn(one.from).some((address) => own.includes(address)));
  const talk = await readPage(ask, mailbox, { thread: mail.thread }, { limit: ZOHO_MOST }).catch((error: unknown) => {
    if (problemOf(error).problem !== 'refused') throw error;
    return null;
  });
  if (talk && isAnswered(talk)) return wroteAfter;
  // Somebody wrote there, and nobody can say who or when.
  if (talk?.odd.length) throw new ServiceError('unexpected');
  // Without the mail itself, the list is not what Zoho's page says it is.
  if (talk?.ids.includes(id)) return null;
  return isAnswered(await readPage(ask, mailbox, sent, { limit: ZOHO_MOST })) ? wroteAfter : null;
}

export async function sendZohoReply(
  zoho: Pick<ZohoAccount, 'ask' | 'notes'>, item: Answerable, html: string
): Promise<Refusal | null> {
  const { generation, recipient, from, subject, firstLines } = item.linkedReply;
  const { sourceMessageId: mail } = item;
  const notes = zoho.notes();
  if (!notes) return relinked;
  const ask = zoho.ask(generation, true);
  try {
    const held = await heldBack(ask, notes, mail);
    if (held) return held;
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
      case 'forbidden': return mayNotSend;
      // Never repeated by itself. The next check renews the session.
      case 'signed_out': return nothingWent(409, 'Zoho ended the session just then. Send it again.');
      case 'refused': return nothingWent(409, 'Zoho did not take this reply.');
      case 'busy': return nothingWent(409, 'Zoho asks to wait a little.');
      default: return unknown;
    }
  }
}
