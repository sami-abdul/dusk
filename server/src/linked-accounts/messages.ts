import { createHash } from 'node:crypto';
import { z } from 'zod';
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
  return res.status === 401 || (id === 'slack' &&
    slackProbeVerdict(JSON.stringify(res.body)).kind === 'auth');
}

interface Inbound {
  thread: string;
  id: string;
  sender: string;
  senderId?: string;
  slackThreadTs?: string;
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
  thread_ts: z.string().regex(/^\d+\.\d+$/).optional(), reply_count: z.number().optional(),
  bot_id: z.string().optional(), subtype: z.string().optional(),
});
const slackHistory = z.object({
  messages: z.array(slackMessage), has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

interface SlackPage {
  generation: number;
  cursor: string;
  offset: number;
  names: Map<string, string>;
  retryAt: number;
  olderOffsets: Map<string, number>;
  joined: Set<string>;
  threadCursors: Map<string, string>;
}

async function forReadBatch<T>(batch: T[], visit: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, batch.length) }, async () => {
    while (next < batch.length) await visit(batch[next++]);
  }));
}

async function slack(read: Read, state: SlackPage, pending: CommsItem[], signal?: AbortSignal): Promise<Page> {
  const me = z.object({ user_id: z.string().min(1) }).parse(await read('auth.test')).user_id;
  const { channels, response_metadata } = z.object({
    response_metadata: z.object({ next_cursor: z.string().optional() }).optional(), channels: z.array(z.object({
      id: z.string().regex(/^[DC][A-Z0-9]+$/), name: z.string().optional(),
      is_im: z.boolean().optional(), is_member: z.boolean().optional(),
    })),
  }).parse(await read('conversations.list?types=im,public_channel&exclude_archived=true&limit=200' +
    (state.cursor ? '&cursor=' + encodeURIComponent(state.cursor) : '')));
  const items: Inbound[] = [];
  const scanned: string[] = [];
  const joined = channels.filter(c => c.is_im || c.is_member).sort((a,b) => Number(!!b.is_im) - Number(!!a.is_im));
  for (const channel of joined) state.joined.add(channel.id);
  const page = joined.slice(state.offset, state.offset + 10);
  await forReadBatch(page, async channel => {
    const history = slackHistory.parse(await read(`conversations.history?channel=${channel.id}&limit=15`));
    const { messages } = history;
    const partial = history.has_more || history.response_metadata?.next_cursor || messages.length >= 15;
    // Slack history is newest first. Only an unthreaded DM can answer earlier asks
    // across the conversation. A channel post never answers another thread.
    const fromMe = (m: z.infer<typeof slackMessage>) => m.user === me && !m.bot_id &&
      (m.subtype === 'file_share' || (m.text && (!m.subtype || m.subtype === 'thread_broadcast' || m.subtype === 'me_message')));
    const own = messages.filter(fromMe);
    const direct = channel.is_im && own.find(m => !m.thread_ts || m.thread_ts === m.ts);
    const earlier = pending.filter(c => c.conversationKey === channel.id);
    const replies = own.filter(m => m.thread_ts && m.thread_ts !== m.ts);
    const missing = new Set<string>();
    const checked = new Set<string>();
    const answered = (ts: string, root = ts) => (direct && direct.ts > ts) ||
      replies.some(r => r.thread_ts === root && r.ts > ts);
    // Check at most two pages per thread per pass. Keep the cursor for busy threads.
    const checkThread = async (root: string) => {
      if (checked.has(root)) return;
      checked.add(root);
      const key = channel.id + ':' + root;
      for (let page = 0; page < 2; page++) {
        const cursor = state.threadCursors.get(key);
        const result = await read(`conversations.replies?channel=${channel.id}&ts=${root}&limit=15` +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), true).catch(() => null);
        signal?.throwIfAborted();
        // Only thread_not_found means the ask is gone. A missing scope leaves it open.
        if (result === undefined) missing.add(root);
        const history = slackHistory.safeParse(result).data;
        const next = history?.response_metadata?.next_cursor;
        for (const r of history?.messages ?? []) {
          if (fromMe(r) && r.thread_ts === root && r.ts !== root) replies.push(r);
        }
        if (!next || next === cursor) {
          state.threadCursors.delete(key);
          return;
        }
        state.threadCursors.set(key, next);
      }
    };
    if (channel.is_im && !partial) scanned.push(channel.id);
    for (const m of messages) {
      if (m.user === me || !m.user || !m.text || m.bot_id || (m.subtype && m.subtype !== 'thread_broadcast')) continue;
      if (!channel.is_im && !m.text.includes(`<@${me}>`)) continue;
      const root = m.thread_ts ?? m.ts;
      if ((m.reply_count || root !== m.ts) && !answered(m.ts, root)) await checkThread(root);
      if (answered(m.ts, root)) continue;
      items.push({
        thread: channel.id, id: m.ts, sender: m.user, senderId: m.user, recipient: channel.id,
        slackThreadTs: root !== m.ts ? root : undefined,
        subject: channel.is_im ? 'Direct message' : '#' + (channel.name ?? channel.id),
        at: new Date(Number(m.ts) * 1000).toISOString(), text: m.text,
      });
    }
    // Rotate through one off-page thread per channel. A missing or unreadable
    // thread stays open until we actually see our reply.
    const older = earlier.flatMap(({ sourceMessageId: ts, linkedReply }) => {
      const root = linkedReply?.slackThreadTs ?? ts;
      return ts && root && !messages.some(m => m.ts === ts) && !answered(ts, root) ? [root] : [];
    });
    if (older.length && (!channel.is_im || partial)) {
      const index = (state.olderOffsets.get(channel.id) ?? 0) % older.length;
      await checkThread(older[index]);
      signal?.throwIfAborted();
      state.olderOffsets.set(channel.id, index + 1);
    }
    for (const old of earlier) {
      const ts = old.sourceMessageId;
      const root = old.linkedReply?.slackThreadTs ?? ts;
      if (ts && root && (answered(ts, root) || missing.has(root) || messages.some(m => m.ts === ts))) scanned.push(old.id);
    }
  });
  const missing = [...new Set(items.map(m => m.sender))].filter(id => !state.names.has(id));
  await forReadBatch(missing, async id => {
    const result = await read('users.info?user=' + encodeURIComponent(id)).catch(() => null);
    const profile = z.object({ user: z.object({
      real_name: z.string().optional(), name: z.string().optional(),
      profile: z.object({ display_name: z.string().optional(), real_name: z.string().optional() }).optional(),
    }) }).safeParse(result);
    const user = profile.data?.user;
    const name = user?.profile?.display_name || user?.profile?.real_name || user?.real_name || user?.name;
    if (name) state.names.set(id, name);
  });
  for (const item of items) item.sender = state.names.get(item.sender) ?? item.sender;
  signal?.throwIfAborted();
  state.offset += page.length;
  if (state.offset >= joined.length) {
    state.cursor = response_metadata?.next_cursor ?? '';
    state.offset = 0;
    // Membership is authoritative only after a complete walk of the channel list.
    if (!state.cursor) {
      for (const row of pending) {
        if (row.conversationKey && !state.joined.has(row.conversationKey)) scanned.push(row.id);
      }
      state.joined.clear();
    }
  }
  return { items, scanned };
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
  await forReadBatch(conversations.slice(0, 10), async c => {
    if (c.messages_count === 0) return;
    const { messages } = z.object({ messages: z.array(z.unknown()) }).parse(
      await read(`conversations/${c.id}/messages?limit=1`));
    // Only inbound email. A teammate's outgoing message has an author.
    const parsed = missiveMessage.safeParse(messages[0]);
    if (!parsed.success) return;
    const m = parsed.data;
    items.push({
      thread: c.id, id: m.id, sender: m.from_field.address,
      recipient: m.reply_to_fields?.[0]?.address ?? m.from_field.address,
      from: m.to_fields.length === 1 ? m.to_fields[0].address : undefined,
      subject: m.subject ?? '', text: m.preview, at: new Date(m.delivered_at * 1000).toISOString(),
    });
  });
  return { items, scanned: conversations.length >= 10 ? conversations.slice(0, 10).map(c => c.id) : undefined };
}

const graphAddress = z.object({ emailAddress: email });
async function outlook(read: Read): Promise<Page> {
  const message = z.object({
    id: z.string().min(1), conversationId: z.string(), from: graphAddress.nullish(),
    replyTo: z.array(graphAddress).optional(), subject: z.string().nullish(), bodyPreview: z.string(),
    receivedDateTime: z.string(), isRead: z.boolean(), isDraft: z.boolean(),
  });
  const page = z.object({ '@odata.nextLink': z.string().optional(), value: z.array(z.unknown()) })
    .parse(await read('mailFolders/inbox/messages?$top=30&$orderby=receivedDateTime%20desc' +
    '&$select=id,conversationId,from,replyTo,subject,bodyPreview,receivedDateTime,isRead,isDraft'));
  const seen = new Set<string>();
  const items: Inbound[] = [];
  let partial = Boolean(page['@odata.nextLink']);
  for (const raw of page.value) {
    const parsed = message.safeParse(raw);
    if (!parsed.success || !Number.isFinite(Date.parse(parsed.data.receivedDateTime))) {
      partial = true;
      continue;
    }
    const m = parsed.data;
    if (seen.has(m.conversationId) || m.isDraft) continue;
    seen.add(m.conversationId);
    if (m.isRead || !m.from) continue;
    items.push({
      thread: m.conversationId, id: m.id, sender: m.from.emailAddress.address,
      recipient: m.replyTo?.[0]?.emailAddress.address ?? m.from.emailAddress.address,
      subject: m.subject ?? '', text: m.bodyPreview, at: new Date(m.receivedDateTime).toISOString(),
    });
  }
  return { items, scanned: partial ? [...seen] : undefined };
}

function messageItem(id: Provider, generation: number, m: Inbound): LinkedItem | null {
  if (!m.text.trim() || m.subject.length > 296 || /[\r\n]/.test(m.subject)) return null;
  const reply: Reply = {
    connectorId: id, generation, recipient: m.recipient, from: m.from, slackThreadTs: m.slackThreadTs,
    subject: id === 'slack' ? m.subject : /^re:/i.test(m.subject) ? m.subject : 'Re: ' + m.subject,
  };
  // Reconnecting cannot turn an answered message into a new ask. Session checks live on the
  // stored reply target and confirmation token, separate from the source event's identity.
  const externalId = createHash('sha256').update(JSON.stringify([
    id, m.thread, m.id, m.senderId ?? m.sender, m.recipient, m.from, m.subject, m.text,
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
  let slackPage: SlackPage | undefined;
  const offsets = { missive: 0, 'outlook-zoho': 0 };
  const reader = (id: Provider, collect: (read: Read, signal?: AbortSignal) => Promise<Page>): LinkedReader => async (cred, ctx) => {
    const generation = generationOf(id);
    let authFailed = false;
    try {
      const read: Read = async (path, allowMissing) => {
        ctx.signal?.throwIfAborted();
        if (!cred.token || generation !== generationOf(id) || authFailed) throw new Error();
        if (id === 'slack' && slackPage && slackPage.retryAt > Date.now()) throw new Error();
        const res = await ctx.http({
          url: messageServices[id] + path, method: path === 'auth.test' ? 'POST' : 'GET', headers: { Authorization: `Bearer ${cred.token}` },
        });
        if (id === 'slack' && slackPage && slackPage.generation === generation &&
            (res.status === 429 || (res.body as { error?: string } | null)?.error === 'ratelimited')) {
          slackPage.retryAt = Math.max(slackPage.retryAt, Date.now() + (res.retryAfterMs || 60_000));
          throw new Error();
        }
        if (allowMissing && id === 'slack' && res.status === 200 &&
            (res.body as { error?: string } | null)?.error === 'thread_not_found') return undefined;
        if (allowMissing && id !== 'slack' && res.status === 404) return undefined;
        authFailed ||= refused(id, res);
        if (res.status !== 200 || (id === 'slack' && slackProbeVerdict(JSON.stringify(res.body)).kind !== 'ok')) {
          throw new Error();
        }
        return res.body;
      };
      const { items, scanned } = await collect(read, ctx.signal);
      ctx.signal?.throwIfAborted();
      if (scanned) {
        const pending = openMessages().filter(row => row.linkedReply?.connectorId === id && row.state === 'needs_reply');
        // Never query a previous account's message IDs with a replacement account's credentials.
        for (const row of pending) {
          if (row.linkedReply?.generation !== generation && row.conversationKey) scanned.push(id === 'slack' ? row.id : row.conversationKey);
        }
        if (id !== 'slack') {
          try {
            offsets[id] = await checkOlderMail(id, read, pending, scanned, offsets[id]);
          } catch {
            // An older item that cannot be checked stays open. Keep the successful first page.
            offsets[id]++;
            if (authFailed) throw new Error();
          }
        }
      }
      if (authFailed || generation !== generationOf(id) || (id === 'slack' && slackPage && slackPage.retryAt > Date.now())) throw new Error();
      return { items: items.map(m => messageItem(id, generation, m)).filter(m => m !== null), scanned };
    } catch {
      return authFailed && generation === generationOf(id)
        ? { items: [], authFailed: true } : { items: [], error: 'could not be read' };
    }
  };
  return {
    slack: reader('slack', async (read, signal) => {
      const generation = generationOf('slack');
      if (slackPage?.generation !== generation) {
        slackPage = {
          generation, cursor: '', offset: 0, names: new Map(), retryAt: 0,
          olderOffsets: new Map(), joined: new Set(), threadCursors: new Map(),
        };
      }
      const page = slackPage;
      try {
        const pending = openMessages().filter(c => c.linkedReply?.connectorId === 'slack' &&
          c.linkedReply.generation === generation && c.state === 'needs_reply');
        return await slack(read, page, pending, signal);
      } catch (error) {
        // Cursors may expire between polls. Restart listing with the next sync.
        if (!signal?.aborted && slackPage === page && page.retryAt <= Date.now()) slackPage = undefined;
        throw error;
      }
    }),
    missive: reader('missive', missive),
    'outlook-zoho': reader('outlook-zoho', outlook),
  };
}
