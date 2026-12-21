import { createHash } from 'node:crypto';
import { z } from 'zod';
import { classifyStoredCommsItem } from '../collectors/comms.js';
import { slackProbeVerdict } from '../connectors/health-monitor.js';
import type { CommsItem } from '../types.js';
import type { LinkedHttpResponse, LinkedItem, LinkedReader } from './types.js';

type Reply = NonNullable<CommsItem['linkedReply']>;
type Provider = Reply['connectorId'];
export const messageServices = {
  slack: 'https://slack.com/api/',
  missive: 'https://public.missiveapp.com/v1/',
  'outlook-zoho': 'https://graph.microsoft.com/v1.0/me/',
};
export function refused(id: Provider, res: LinkedHttpResponse) {
  return res.status === 401 || res.status === 403 || (id === 'slack' &&
    slackProbeVerdict(JSON.stringify(res.body)).kind === 'auth');
}

interface Inbound {
  thread: string;
  id: string;
  sender: string;
  recipient: string;
  from?: string;
  subject: string;
  text: string;
  at: string;
}
type Read = (path: string, allowMissing?: boolean) => Promise<unknown>;
interface Page {
  items: Inbound[];
  /** An incomplete list only settles the conversations we actually inspected. */
  scanned?: string[];
}

const slackMessage = z.object({
  user: z.string().optional(), text: z.string().optional(), ts: z.string().regex(/^\d+\.\d+$/),
  bot_id: z.string().optional(), subtype: z.string().optional(),
});

async function slack(read: Read, offset: number): Promise<Page> {
  const me = z.object({ user_id: z.string().min(1) }).parse(await read('auth.test')).user_id;
  const { channels, response_metadata } = z.object({
    response_metadata: z.object({ next_cursor: z.string().optional() }).optional(), channels: z.array(z.object({
    id: z.string().regex(/^[DC][A-Z0-9]+$/), name: z.string().optional(),
    is_im: z.boolean().optional(), is_member: z.boolean().optional(),
  })) }).parse(await read('conversations.list?types=im,public_channel&exclude_archived=true&limit=200'));
  const items: Inbound[] = [];
  // History is per conversation. Bound the fan-out on large teams and prefer direct messages.
  const joined = channels.filter(c => c.is_im || c.is_member).sort((a,b) => Number(!!b.is_im) - Number(!!a.is_im));
  const start = offset % (joined.length || 1);
  const page = joined.slice(start).concat(joined.slice(0, start)).slice(0, 10);
  for (const channel of page) {
    const { messages } = z.object({ messages: z.array(slackMessage) }).parse(
      await read(`conversations.history?channel=${channel.id}&limit=15`));
    for (const m of messages) {
      if (m.user === me) break;
      if (!m.user || !m.text || m.bot_id || m.subtype) continue;
      if (!channel.is_im && !m.text.includes(`<@${me}>`)) continue;
      items.push({
        thread: channel.id, id: m.ts, sender: m.user, recipient: channel.id,
        subject: channel.is_im ? 'Direct message' : '#' + (channel.name ?? channel.id),
        at: new Date(Number(m.ts) * 1000).toISOString(), text: m.text,
      });
      break;
    }
  }
  const partial = joined.length > page.length || response_metadata?.next_cursor;
  return { items, scanned: partial ? page.map(c => c.id) : undefined };
}

const email = z.object({ address: z.string().email() });
const missiveMessage = z.object({
  id: z.string().min(1), type: z.literal('email'), author: z.null().optional(),
  from_field: email, to_fields: z.array(email), reply_to_fields: z.array(email).optional(),
  subject: z.string().nullish(), preview: z.string(), delivered_at: z.number(),
});
async function missive(read: Read): Promise<Page> {
  const { conversations } = z.object({ conversations: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9-]+$/), messages_count: z.number().optional(),
  })) }).parse(await read('conversations?inbox=true&limit=10'));
  const items: Inbound[] = [];
  for (const c of conversations.slice(0, 10)) {
    if (c.messages_count === 0) continue;
    const { messages } = z.object({ messages: z.array(z.unknown()) }).parse(
      await read(`conversations/${c.id}/messages?limit=1`));
    // Only inbound email. A teammate's outgoing message has an author.
    const parsed = missiveMessage.safeParse(messages[0]);
    if (!parsed.success) continue;
    const m = parsed.data;
    items.push({
      thread: c.id, id: m.id, sender: m.from_field.address,
      recipient: m.reply_to_fields?.[0]?.address ?? m.from_field.address,
      from: m.to_fields.length === 1 ? m.to_fields[0].address : undefined,
      subject: m.subject ?? '', text: m.preview, at: new Date(m.delivered_at * 1000).toISOString(),
    });
  }
  return { items, scanned: conversations.length >= 10 ? conversations.slice(0, 10).map(c => c.id) : undefined };
}

const graphAddress = z.object({ emailAddress: email });
async function outlook(read: Read): Promise<Page> {
  const page = z.object({ '@odata.nextLink': z.string().optional(), value: z.array(z.object({
    id: z.string().min(1), conversationId: z.string(), from: graphAddress.nullish(),
    replyTo: z.array(graphAddress).optional(), subject: z.string().nullish(), bodyPreview: z.string(),
    receivedDateTime: z.string(), isRead: z.boolean(), isDraft: z.boolean(),
  })) }).parse(await read('mailFolders/inbox/messages?$top=30&$orderby=receivedDateTime%20desc' +
    '&$select=id,conversationId,from,replyTo,subject,bodyPreview,receivedDateTime,isRead,isDraft'));
  const seen = new Set<string>();
  const items: Inbound[] = [];
  for (const m of page.value) {
    if (seen.has(m.conversationId) || m.isDraft) continue;
    seen.add(m.conversationId);
    if (m.isRead || !m.from) continue;
    items.push({
      thread: m.conversationId, id: m.id, sender: m.from.emailAddress.address,
      recipient: m.replyTo?.[0]?.emailAddress.address ?? m.from.emailAddress.address,
      subject: m.subject ?? '', text: m.bodyPreview, at: new Date(m.receivedDateTime).toISOString(),
    });
  }
  return { items, scanned: page['@odata.nextLink'] ? [...seen] : undefined };
}

function messageItem(id: Provider, generation: number, m: Inbound): LinkedItem | null {
  if (!m.text.trim() || m.subject.length > 296 || /[\r\n]/.test(m.subject)) return null;
  const reply: Reply = {
    connectorId: id, generation, recipient: m.recipient, from: m.from,
    subject: id === 'slack' ? m.subject : /^re:/i.test(m.subject) ? m.subject : 'Re: ' + m.subject,
  };
  // Reconnecting cannot turn an answered message into a new ask. Session checks live on the
  // stored reply target and confirmation token, separate from the source event's identity.
  const externalId = createHash('sha256').update(JSON.stringify([
    id, m.thread, m.id, m.sender, m.recipient, m.from, m.subject, m.text,
  ])).digest('hex');
  const comms: CommsItem = {
    id: `linked:${id}:${externalId}`, conversationKey: m.thread, sourceMessageId: m.id, linkedReply: reply,
    workspace: '', channel: id === 'slack' ? 'Slack' : id === 'missive' ? 'Missive' : 'Outlook',
    direction: 'inbound', state: 'needs_reply', contact: m.sender, subject: m.subject,
    preview: m.text.slice(0, 260), fullText: m.text,
    messages: [{ id: m.id, isOperator: false, sender: m.sender, sentAt: m.at, text: m.text, external: id !== 'slack' }],
    sourceFile: null, threadId: null, threadLink: null,
    createdAt: m.at, updatedAt: m.at, lastInboundAt: m.at, lastActivityAt: m.at,
  };
  const attention = classifyStoredCommsItem(id === 'outlook-zoho' ? { ...comms, channel: 'Email' } : comms);
  if (attention.state !== 'needs_reply') return null;
  return {
    connectorId: id, externalId, reason: 'Reply', title: m.subject || comms.preview,
    where: null, from: m.sender, url: null, updatedAt: m.at, comms,
  };
}

// A full first page says nothing about an older ask. Rotate through those still open and
// settle only a message explicitly gone from the inbox or marked handled by this account.
async function checkOlderMail(id: Provider, read: Read, rows: CommsItem[], scanned: string[], offset: number) {
  const older = rows.filter(row => row.sourceMessageId && row.conversationKey && !scanned.includes(row.conversationKey));
  if (!older.length) return 0;
  const start = offset % older.length;
  const batch = older.slice(start).concat(older.slice(0, start)).slice(0, 4);
  const me = id === 'missive' ? z.object({
    users: z.array(z.object({ id: z.string(), me: z.boolean().optional() })),
  }).parse(await read('users')).users.find(user => user.me)?.id : undefined;
  for (const row of batch) {
    const thread = row.conversationKey!;
    if (id === 'outlook-zoho') {
      const result = await read(`mailFolders/inbox/messages/${encodeURIComponent(row.sourceMessageId!)}?$select=isRead`, true);
      if (result === undefined || z.object({ isRead: z.boolean() }).parse(result).isRead) scanned.push(thread);
    } else if (me) {
      const result = await read(`conversations/${encodeURIComponent(thread)}`, true);
      if (result === undefined) {
        scanned.push(thread);
        continue;
      }
      const { conversations } = z.object({ conversations: z.array(z.object({
        users: z.array(z.object({
          id: z.string(), archived: z.boolean(), closed: z.boolean(), trashed: z.boolean(), junked: z.boolean(),
        })),
      })) }).parse(result);
      const owner = conversations[0]?.users.find(user => user.id === me);
      if (owner && (owner.archived || owner.closed || owner.trashed || owner.junked)) scanned.push(thread);
    }
  }
  return start + batch.length;
}

export function messageReaders(
  generationOf: (id: string) => number,
  openMessages: () => CommsItem[] = () => []
): Record<Provider, LinkedReader> {
  let slackOffset = 0;
  const offsets = { missive: 0, 'outlook-zoho': 0 };
  const reader = (id: Provider, collect: (read: Read) => Promise<Page>): LinkedReader => async (cred, ctx) => {
    const generation = generationOf(id);
    let authFailed = false;
    try {
      const read: Read = async (path, allowMissing) => {
        if (!cred.token || generation !== generationOf(id)) throw new Error();
        const res = await ctx.http({
          url: messageServices[id] + path, method: path === 'auth.test' ? 'POST' : 'GET', headers: { Authorization: `Bearer ${cred.token}` },
        });
        if (allowMissing && res.status === 404) return undefined;
        authFailed = refused(id, res);
        if (res.status !== 200 || (id === 'slack' && slackProbeVerdict(JSON.stringify(res.body)).kind !== 'ok')) {
          throw new Error();
        }
        return res.body;
      };
      const { items, scanned } = await collect(read);
      if (scanned) {
        const pending = openMessages().filter(row => row.linkedReply?.connectorId === id && row.state === 'needs_reply');
        // Never query a previous account's message IDs with a replacement account's credentials.
        for (const row of pending) {
          if (row.linkedReply?.generation !== generation && row.conversationKey) scanned.push(row.conversationKey);
        }
        if (id !== 'slack') offsets[id] = await checkOlderMail(id, read, pending, scanned, offsets[id]);
      }
      if (generation !== generationOf(id)) throw new Error();
      return { items: items.map(m => messageItem(id, generation, m)).filter(m => m !== null), scanned };
    } catch {
      return authFailed && generation === generationOf(id)
        ? { items: [], authFailed: true } : { items: [], error: 'could not be read' };
    }
  };
  return {
    slack: reader('slack', async read => {
      const page = await slack(read, slackOffset);
      slackOffset = page.scanned ? slackOffset + page.scanned.length : 0;
      return page;
    }),
    missive: reader('missive', missive),
    'outlook-zoho': reader('outlook-zoho', outlook),
  };
}
