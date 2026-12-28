import { createHash } from 'node:crypto';
import { z } from 'zod';
import { emailAddressIn } from '@dusk/shared/comms-people';
import { computeRecipientRole, type RecipientBox } from '../collectors/comms.js';
import { slackProbeVerdict } from '../connectors/health-monitor.js';
import { USUAL_WAIT_MS } from '../connectors/sign-in/http.js';
import { LESS_OFTEN, missingWords } from '../connectors/sign-in/words.js';
import { readableText } from '../long-texts.js';
import type { CommsItem } from '../types.js';
import { rec, UNREADABLE } from './ask.js';
import type { LinkedHttpResponse, LinkedItem, LinkedReader } from './types.js';

type Reply = NonNullable<CommsItem['linkedReply']>;
/** Zoho Mail is read by `zoho-mail.ts`. */
type Provider = Exclude<Reply['connectorId'], 'zoho-mail'>;
export const messageServices = {
  slack: 'https://slack.com/api/',
  missive: 'https://public.missiveapp.com/v1/',
  'outlook-zoho': 'https://graph.microsoft.com/v1.0/me/',
};
export type MessageServiceId = Provider;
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
  recipientRole?: 'to' | 'cc';
}
/** A message without a text, such as a picture or an answer to an invitation. It asks nothing, so what came before it decides. */
const saysNothing = (text: string | null | undefined) => !text?.trim();
type Read = (path: string, allowMissing?: boolean) => Promise<unknown>;
interface Page {
  items: Inbound[];
  failed?: boolean;
  commit?: () => void;
  /** An incomplete list only settles the conversations we actually inspected. */
  scanned?: string[];
  /** How many came that may wait for an answer and could not be read. */
  missing?: number;
}

const slackMessage = z.object({
  user: z.string().optional(), text: z.string().optional(), ts: z.string().regex(/^\d+\.\d+$/),
  thread_ts: z.string().regex(/^\d+\.\d+$/).optional(), reply_count: z.number().optional(),
  reply_users: z.array(z.string()).optional(), latest_reply: z.string().optional(),
  bot_id: z.string().optional(), subtype: z.string().optional(),
});
const slackHistory = z.object({
  messages: z.array(slackMessage), has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

interface SlackPage {
  generation: number;
  cursor: string;
  remaining?: string[];
  names: Map<string, string>;
  conversations: Map<string, SlackConversation>;
  joined: Set<string>;
  threadTurn: number;
}

async function forReadBatch<T>(batch: T[], visit: (item: T) => Promise<void>, workers = 3) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(workers, batch.length) }, async () => {
    while (next < batch.length) await visit(batch[next++]);
  }));
}

type SlackMessage = z.infer<typeof slackMessage>;

class RateLimited extends Error {}
class ExpiredCursor extends Error {}
class ThreadUnavailable extends Error {}

interface HistoryProgress {
  through?: string;
  // Do not advance through a gap. Finish the walk to the old boundary first.
  backlog?: { next: string; top: string; oldest?: string; pages: number; first?: boolean };
}
interface SlackConversation extends HistoryProgress {
  lastTurn?: number;
  pendingChecks: Map<string, SlackMessage>;
  directAnswer?: string;
  awaitingNames: Map<string, Inbound>;
  threads: Map<string, { cursor?: string; answer?: string; unseen?: Set<string> }>;
  recent: Map<string, { version?: string; inspected?: string; lastProbe?: number }>;
  discoveryWait: number;
}

async function readHistory(read: Read, channel: string, progress: HistoryProgress) {
  const path = `conversations.history?channel=${channel}&limit=15`;
  const messages = new Map<string, SlackMessage>();
  // If the newest page used the entire window, spend the next turn on
  // one saved page. An older page alone cannot prove a DM history complete.
  const resume = progress.backlog?.first ? progress.backlog : undefined;
  // Return to fresh history even if the saved page is malformed or stalls.
  if (resume) resume.first = false;
  let next = resume?.next ?? '';
  let top = resume?.top ?? '';
  let pages = resume?.pages ?? 0;
  let complete = false;
  let received = false;
  for (let page = 0; page < (resume ? 1 : 3); page++) {
    const result = await read(path + next).catch(error => {
      if (error instanceof RateLimited) {
        if (progress.backlog && (received || resume)) progress.backlog.first = true;
        if (!received) throw error;
      }
      // A cursor can expire between polls. Resume just before the last message read.
      if (error instanceof ExpiredCursor && progress.backlog) {
        const { oldest } = progress.backlog;
        if (oldest) progress.backlog.next = '&latest=' + oldest;
        else progress.backlog = undefined;
      }
      return null;
    });
    const history = slackHistory.safeParse(result).data;
    if (!history) break;
    received = true;
    const rows = history.messages;
    for (const m of rows) if (!messages.has(m.ts)) messages.set(m.ts, m);
    const oldest = rows.at(-1)?.ts;
    const cursor = history.response_metadata?.next_cursor;
    const more = cursor || history.has_more || (history.has_more === undefined && rows.length >= 15);
    if (!page && !resume) {
      top = rows[0]?.ts ?? '';
      complete = !more;
      if (progress.backlog && more) {
        ({ next, top, pages } = progress.backlog);
        continue;
      }
    }
    // On first connection import recent history only. On subsequent visits, resume
    // until the previous boundary even if a burst spans more than three pages.
    pages++;
    if (!more || (!progress.through && pages >= 3) || (oldest && progress.through && oldest <= progress.through)) {
      if (top && (!progress.through || top > progress.through)) progress.through = top;
      progress.backlog = undefined;
      break;
    }
    const after = cursor ? '&cursor=' + encodeURIComponent(cursor) : oldest ? '&latest=' + oldest : '';
    if (!after || after === next) break;
    next = after;
    progress.backlog = { next, top, oldest, pages };
  }
  return { messages, complete, received, backlogOnly: !!resume };
}

// Keep three pages of public post IDs, including posts without replies yet.
// Slack does not move a post back to the top when its first reply arrives.
function nextPublicThread(state: SlackConversation, messages: Map<string, SlackMessage>, backlogOnly: boolean) {
  for (const m of messages.values()) {
    if (m.thread_ts && m.thread_ts !== m.ts) continue;
    const version = m.reply_count ? [m.latest_reply, m.reply_count].join('/') : undefined;
    if (state.recent.get(m.ts)?.version !== version || !state.recent.has(m.ts)) {
      state.recent.set(m.ts, { version });
    }
  }
  const newest = [...state.recent.keys()].sort().reverse();
  for (const root of newest.splice(45)) state.recent.delete(root);

  // Prefer newly active public threads. Use spare turns to revisit posts
  // outside the history page, least recently checked first.
  let older: string | undefined;
  for (const root of newest) {
    if (state.threads.has(root)) continue;
    const post = state.recent.get(root)!;
    const changed = post.version && post.version !== post.inspected;
    if (changed && !post.lastProbe) return root;
    // A saved older page says nothing about what left the newest page.
    if ((changed || (!backlogOnly && !messages.has(root))) && (!older ||
        (post.lastProbe ?? 0) < (state.recent.get(older)!.lastProbe ?? 0))) older = root;
  }
  return older;
}

type ReplyKind = 'fresh' | 'tracked' | 'discovery';
interface ReplySlots {
  available(): boolean;
  onlyDiscovery(kind: ReplyKind): boolean;
  releaseDiscovery(): void;
  take(kind: ReplyKind): boolean;
}

// Yield when all remaining calls are reserved. The worker can start the next
// history, then return here if another channel releases a call.
async function* readSlackChannel(
  read: Read, me: string, channel: { id: string; is_im?: boolean; name?: string },
  state: SlackConversation, earlier: CommsItem[], slots: ReplySlots
): AsyncGenerator<ReplyKind, Page | null> {
  const { messages, complete, received, backlogOnly } = await readHistory(read, channel.id, state);
  if (!received) return null;
  const missing = new Set<string>();
  const checked = new Set<string>();
  const resumed = new Set<string>();
  for (const [ts, saved] of state.pendingChecks) {
    if (messages.has(ts) || (complete && (!saved.thread_ts || saved.thread_ts === ts))) continue;
    messages.set(ts, saved);
    resumed.add(ts);
  }
  state.pendingChecks.clear();
  const roots = new Set<string>();
  const observed = (m: SlackMessage) => {
    const root = m.thread_ts ?? m.ts;
    if (m.user === me && !m.bot_id &&
        (m.subtype === 'file_share' || (m.text && (!m.subtype || ['thread_broadcast', 'me_message'].includes(m.subtype))))) {
      if (root !== m.ts) {
        const thread = state.threads.get(root) ?? {};
        if (!thread.answer || thread.answer < m.ts) thread.answer = m.ts;
        state.threads.set(root, thread);
      } else if (channel.is_im && (!state.directAnswer || state.directAnswer < m.ts)) {
        state.directAnswer = m.ts;
      }
    }
    if ((m.reply_count || root !== m.ts) && (channel.is_im || m.user === me ||
        m.text?.includes(`<@${me}>`) || m.reply_users?.includes(me))) roots.add(root);
  };
  for (const m of messages.values()) observed(m);
  const answered = (ts: string, root: string) =>
    (state.directAnswer ?? '') > ts || (state.threads.get(root)?.answer ?? '') > ts;

  // Keep watching known threads, including answered ones. A new reply can be a new ask.
  for (const row of earlier) {
    const ts = row.sourceMessageId;
    const root = row.linkedReply?.slackThreadTs ?? ts;
    if (ts && root && !messages.has(ts) && !answered(ts, root) && !(channel.is_im && complete && ts === root)) roots.add(root);
  }
  // Give newly mentioned threads first look, but reserve a turn for older asks.
  const fresh = [...roots].filter(root => !state.threads.has(root));
  for (const root of fresh) state.threads.set(root, {});
  const discovery = channel.is_im ? undefined : nextPublicThread(state, messages, backlogOnly);
  if (!discovery) slots.releaseDiscovery();
  const order = fresh.slice(0, 3);
  // Even on a busy visit, new direct mentions go before background checks.
  state.discoveryWait = discovery ? state.discoveryWait + 1 : 0;
  if (discovery && state.discoveryWait > 2) order.push(discovery);
  order.push(...state.threads.keys());
  if (discovery) order.push(discovery);
  const deleted = new Set<string>();
  const queue = new Set(order);
  while (queue.size && slots.available()) {
    // Use the protected call without losing the first waiting direct mention.
    const [first] = queue;
    const priority = fresh.includes(first) ? 'fresh' : 'tracked';
    const root = discovery && queue.has(discovery) && slots.onlyDiscovery(priority) ? discovery : first;
    const kind = root === discovery ? 'discovery' : priority;
    queue.delete(root);
    const thread = state.threads.get(root) ?? {};
    // Slack reports the newest reply on the root. If that is still our answer,
    // there cannot be a newer ask in this thread.
    if (!thread.cursor && thread.answer && messages.get(root)?.latest_reply === thread.answer) continue;
    if (!slots.take(kind)) {
      yield kind;
      if (!slots.available() || !slots.take(kind)) break;
    }
    state.threads.delete(root);
    state.threads.set(root, thread);
    if (root === discovery) {
      state.recent.get(root)!.lastProbe = state.lastTurn;
      state.discoveryWait = 0;
    }
    for (let page = 0; page < 2; page++) {
      if (page) {
        if (!slots.available() || slots.onlyDiscovery('tracked')) break;
        if (!slots.take('tracked')) {
          yield 'tracked';
          if (!slots.available() || !slots.take('tracked')) break;
        }
      }
      const result = await read(`conversations.replies?channel=${channel.id}&ts=${root}&limit=15` +
        (thread.cursor ? '&cursor=' + encodeURIComponent(thread.cursor) : ''), true).catch(error => {
        if (error instanceof ExpiredCursor) thread.cursor = undefined;
        if (error instanceof ThreadUnavailable) checked.add(root);
        return null;
      });
      if (result === undefined) {
        missing.add(root);
        state.recent.delete(root);
        state.threads.delete(root);
        break;
      }
      const history = slackHistory.safeParse(result).data;
      if (!history) break;
      // Only a complete walk from the parent can prove a reply was deleted.
      // Carry the unmatched IDs across pages and discard them on a restart.
      if (!thread.cursor) {
        thread.unseen = history.messages.some(m => m.ts === root)
          ? new Set(earlier.filter(row => row.linkedReply?.slackThreadTs === root)
            .flatMap(row => row.sourceMessageId ? [row.sourceMessageId] : [])) : undefined;
      }
      for (const m of history.messages) {
        if (m.ts !== root && m.thread_ts !== root) continue;
        thread.unseen?.delete(m.ts);
        if (!messages.has(m.ts) || resumed.has(m.ts)) messages.set(m.ts, m);
        observed(m);
      }
      const next = history.response_metadata?.next_cursor;
      thread.cursor = next && next !== thread.cursor ? next : undefined;
      if (!thread.cursor) {
        if (!history.has_more && !next) {
          checked.add(root);
          for (const ts of thread.unseen ?? []) deleted.add(ts);
          thread.unseen = undefined;
          const post = state.recent.get(root);
          if (post) post.inspected = post.version;
        }
        break;
      }
    }
    if (root === discovery && !roots.has(root) && !thread.cursor) state.threads.delete(root);
  }

  // Keep a bounded rotation of previously relevant threads outside the current
  // window. Open asks and in-progress reply walks always keep their place.
  let inactive = 0;
  for (const [root, thread] of state.threads) {
    if (!roots.has(root) && !thread.cursor && ++inactive > 32) state.threads.delete(root);
  }

  const items: Inbound[] = [];
  for (const item of state.awaitingNames.values()) {
    const root = item.slackThreadTs ?? item.id;
    if (!messages.has(item.id) && !missing.has(root) && !answered(item.id, root) &&
        !(channel.is_im && complete && root === item.id)) items.push(item);
  }
  state.awaitingNames.clear();
  for (const m of messages.values()) {
    if (m.user === me || !m.user || !m.text || m.bot_id || (m.subtype && m.subtype !== 'thread_broadcast')) continue;
    if (!channel.is_im && !m.text.includes(`<@${me}>`)) continue;
    const root = m.thread_ts ?? m.ts;
    if (answered(m.ts, root) || missing.has(root) || deleted.has(m.ts)) continue;
    // A mention with replies is only a candidate until the operator's answer
    // has been checked. A queue or page limit cannot justify a push alert.
    if ((m.reply_count || root !== m.ts) && !checked.has(root)) {
      state.pendingChecks.set(m.ts, m);
      continue;
    }
    items.push({
      thread: channel.id, id: m.ts, sender: m.user, senderId: m.user, recipient: channel.id,
      slackThreadTs: root !== m.ts ? root : undefined,
      subject: channel.is_im ? 'Direct message' : '#' + (channel.name ?? channel.id),
      at: new Date(Number(m.ts) * 1000).toISOString(), text: m.text,
    });
  }
  const scanned: string[] = [];
  for (const row of earlier) {
    const ts = row.sourceMessageId;
    const root = row.linkedReply?.slackThreadTs ?? ts;
    if (!ts || !root || state.pendingChecks.has(ts)) continue;
    // A DM history covers top-level messages only. Replies require their own evidence.
    if (answered(ts, root) || deleted.has(ts) || missing.has(root) || messages.has(ts) ||
        (channel.is_im && complete && ts === root)) scanned.push(row.id);
  }
  return { items, scanned };
}

async function lookupSlackName(read: Read, state: SlackPage, id: string) {
  if (state.names.has(id)) return;
  const result = await read('users.info?user=' + encodeURIComponent(id)).catch(() => null);
  const profile = z.object({ user: z.object({
    real_name: z.string().optional(), name: z.string().optional(),
    profile: z.object({ display_name: z.string().optional(), real_name: z.string().optional() }).optional(),
  }) }).safeParse(result);
  const user = profile.data?.user;
  const name = user?.profile?.display_name || user?.profile?.real_name || user?.real_name || user?.name;
  if (name) state.names.set(id, name);
}

async function slack(
  read: Read, state: SlackPage, pending: CommsItem[], canStart: (method: string) => boolean, deferProfiles: () => boolean
): Promise<Page> {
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
  const byId = new Map(joined.map(c => [c.id, c]));
  const pendingIds = state.remaining?.filter(id => byId.has(id)) ?? [...byId.keys()];
  const page = pendingIds.slice(0, 10).map(id => byId.get(id)!);
  // Protect one of the four calls after two missed visits. Keep this
  // separate from tracked asks, even if they belong to the same channel.
  const wait = (id: string) => state.conversations.get(id)?.discoveryWait ?? 0;
  let overdue: string | undefined = page.filter(c => wait(c.id) >= 2).sort((a, b) => wait(b.id) - wait(a.id))[0]?.id;
  // Leave one call for a new ask, even if its history finishes last.
  let freshSlot = true;
  let remaining = 4;
  const tracked = (id: string) => !!state.conversations.get(id)?.threads.size;
  const waiting = page.filter(c => tracked(c.id) || (c.id !== overdue && wait(c.id)));
  const turn = (id: string) => state.conversations.get(id)?.lastTurn ?? 0;
  const reserved = new Set(waiting.sort((a, b) =>
    Number(tracked(b.id)) - Number(tracked(a.id)) || turn(a.id) - turn(b.id)
  ).slice(0, overdue ? 2 : 3).map(c => c.id));

  // Retry deferred names alongside histories. Giving them only the time left
  // after a slow history can prevent even a healthy lookup from ever finishing.
  const retry = [...new Set(page.flatMap(c =>
    [...(state.conversations.get(c.id)?.awaitingNames.values() ?? [])].map(item => item.sender)))];
  const prefetch = forReadBatch(retry, id => lookupSlackName(read, state, id), 1);
  const attempted = new Set<string>();
  let finished = 0;
  const workers = retry.length ? 2 : 3;
  type Walk = ReturnType<typeof readSlackChannel>;
  const deferredReads: Record<ReplyKind, Walk[]> = { fresh: [], tracked: [], discovery: [] };
  // Hold released calls for the priority queue. Otherwise later histories
  // can spend them before earlier walks get to resume.
  let shared = remaining - reserved.size - Number(!!overdue) - Number(freshSlot);
  let released = 0;
  const collect = (result: Page | null) => {
    if (!result) return;
    finished++;
    items.push(...result.items);
    scanned.push(...result.scanned ?? []);
  };
  const advance = async (walk: Walk) => {
    const step = await walk.next();
    if (step.done) collect(step.value);
    else deferredReads[step.value].push(walk);
  };
  await forReadBatch(page, async channel => {
    try {
      if (!canStart('conversations.history')) return;
      attempted.add(channel.id);
      const conversation: SlackConversation = state.conversations.get(channel.id) ??
        { threads: new Map(), recent: new Map(), discoveryWait: 0, awaitingNames: new Map(), pendingChecks: new Map() };
      state.conversations.set(channel.id, conversation);
      const hasRegularCall = (kind: ReplyKind) =>
        reserved.has(channel.id) || (kind === 'fresh' && (freshSlot || released > 0)) || shared > 0;
      const walk = readSlackChannel(read, me, channel, conversation,
        pending.filter(c => c.conversationKey === channel.id), {
          available: () => remaining > 0 && canStart('conversations.replies'),
          onlyDiscovery: kind => overdue === channel.id && !hasRegularCall(kind),
          releaseDiscovery() {
            if (overdue === channel.id) {
              overdue = undefined;
              released++;
            }
          },
          take(kind) {
            if (kind === 'discovery' && overdue === channel.id) overdue = undefined;
            else if (!hasRegularCall(kind)) return false;
            else if (!reserved.delete(channel.id)) {
              if (kind === 'fresh' && freshSlot) freshSlot = false;
              else if (kind === 'fresh' && released) released--;
              else shared--;
            }
            remaining--;
            conversation.lastTurn = ++state.threadTurn;
            return true;
          },
        });
      await advance(walk);
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      attempted.delete(channel.id);
    } finally {
      if (reserved.delete(channel.id)) released++;
      if (overdue === channel.id) {
        overdue = undefined;
        released++;
      }
      // Spend idle reservations on waiting mentions now. A slow history
      // on another worker may use the rest of the account deadline.
      while (released && deferredReads.fresh.length && canStart('conversations.replies')) {
        await advance(deferredReads.fresh.shift()!);
      }
    }
  }, workers);
  // Finish fresh walks before starting lower priority ones. This preserves
  // priority for a second fresh root in the same walk, too.
  freshSlot = false;
  released = 0;
  shared = remaining;
  for (const kind of ['fresh', 'tracked', 'discovery'] as const) {
    await forReadBatch(deferredReads[kind], advance, workers);
  }
  await prefetch;
  const missing = [...new Set(items.map(m => m.sender))].filter(id => !state.names.has(id) && !retry.includes(id));
  await forReadBatch(missing, id => lookupSlackName(read, state, id));
  // Names affect classification. Keep unresolved events, including off-page ones,
  // until the rate limit lifts. A deferred edit must not settle the old card.
  const ready = items.filter(item => {
    const name = state.names.get(item.sender);
    if (!name && deferProfiles()) {
      state.conversations.get(item.thread)!.awaitingNames.set(item.id, item);
      return false;
    }
    item.sender = name ?? item.sender;
    return true;
  });
  const deferred = new Set(pending.filter(row => row.conversationKey && row.sourceMessageId &&
    state.conversations.get(row.conversationKey)?.awaitingNames.has(row.sourceMessageId)).map(row => row.id));
  // A 429 did not use that conversation's turn. Concurrent successes can
  // land anywhere in the batch, so keep IDs in order rather than a count.
  state.remaining = pendingIds.filter(id => !attempted.has(id));
  if (!state.remaining.length) {
    state.cursor = response_metadata?.next_cursor ?? '';
    state.remaining = undefined;
    // Membership is authoritative only after a complete walk of the channel list.
    if (!state.cursor) {
      for (const row of pending) {
        if (row.conversationKey && !state.joined.has(row.conversationKey)) scanned.push(row.id);
      }
      for (const id of state.conversations.keys()) if (!state.joined.has(id)) state.conversations.delete(id);
      state.joined.clear();
    }
  }
  return { items: ready, scanned: scanned.filter(id => !deferred.has(id)), failed: page.length > 0 && finished === 0 };
}

const mailbox = z.object({ name: z.string().nullish(), address: z.string().nullish() }).nullish();
type Mailbox = z.infer<typeof mailbox>;
export interface MailOwnIdentity {
  addresses: readonly string[];
  names: readonly string[];
}
const boxesOf = (list: readonly Mailbox[] | null | undefined): RecipientBox[] =>
  (list ?? []).filter((b): b is NonNullable<Mailbox> => Boolean(b)).map((b) => ({ name: b.name, address: b.address }));
/**
 * The first of these that mail can go to. A strict pattern refuses addresses that work, such as
 * m&s@shop.example. A notice from a sender that is no address waits for no answer.
 */
const answerable = (boxes: Mailbox[]) =>
  boxes.map(box => box?.address).find((address): address is string => /^[^\s<>@]+@[^\s<>@][^\s<>@.]*\.[^\s<>@]+$/.test(address ?? ''));
/** Where an answer goes. A mail that names a place for it which is no address is odd: its sender may read no mail. */
function answerTo(sender: string, named: Mailbox[]): string {
  const to = answerable(named);
  if (!to && named.some(box => box?.address)) throw new Error('No address to answer to');
  return to ?? sender;
}

const missiveConversation = z.object({ id: z.string().regex(/^[a-zA-Z0-9-]+$/), messages_count: z.number().nullish() });
const missiveMessage = z.object({
  id: z.string().min(1), from_field: mailbox, to_fields: z.array(mailbox).nullish(), cc_fields: z.array(mailbox).nullish(),
  reply_to_fields: z.array(mailbox).nullish(),
  subject: z.string().nullish(), preview: z.string().nullish(), delivered_at: z.number(),
});
/** What waits in one conversation: its newest message that says something, if that is an email somebody else sent. */
async function missiveAsk(read: Read, thread: string, count: number | null | undefined, own: MailOwnIdentity): Promise<Inbound | null> {
  // Ten is the most Missive sends. They are asked for only when the newest says nothing.
  for (const limit of count === 1 ? [1] : [1, 10]) {
    const { messages } = z.object({ messages: z.array(z.unknown()) }).parse(await read(`conversations/${thread}/messages?limit=${limit}`));
    for (const message of messages) {
      // A teammate's outgoing message has an author.
      const { type, author } = z.object({ type: z.string(), author: z.unknown() }).parse(message);
      if (author || type !== 'email') return null;
      const m = missiveMessage.parse(message);
      if (saysNothing(m.preview)) continue;
      const sender = answerable([m.from_field]);
      const toBoxes = boxesOf(m.to_fields);
      const ccBoxes = boxesOf(m.cc_fields);
      const recipientRole = toBoxes.length > 0 || ccBoxes.length > 0
        ? computeRecipientRole(toBoxes, ccBoxes, own.addresses, own.names)
        : undefined;
      return sender ? {
        thread, id: m.id, sender, recipient: answerTo(sender, m.reply_to_fields ?? []),
        from: m.to_fields?.length === 1 ? answerable(m.to_fields) : undefined,
        subject: m.subject ?? '', text: m.preview ?? '', at: new Date(m.delivered_at * 1000).toISOString(),
        ...(recipientRole ? { recipientRole } : {}),
      } : null;
    }
  }
  return null;
}
async function missive(read: Read, own: MailOwnIdentity): Promise<Page> {
  const { conversations } = z.object({ conversations: z.array(z.unknown()) }).parse(await read('conversations?inbox=true&limit=10'));
  const newest = conversations.slice(0, 10);
  const items: Inbound[] = [];
  const scanned: string[] = [];
  /** Why Missive did not answer for one of them. One that came in an odd shape is no fault of Missive's. */
  let failure: unknown;
  const noted: Read = async path => {
    try {
      return await read(path);
    } catch (error) {
      failure = error instanceof RateLimited ? error : failure ?? error;
      throw error;
    }
  };
  await forReadBatch(newest, async raw => {
    // A pause that Missive asks for holds for every conversation.
    if (failure instanceof RateLimited) return;
    try {
      const { id, messages_count: count } = missiveConversation.parse(raw);
      const ask = count === 0 ? null : await missiveAsk(noted, id, count, own);
      if (ask) items.push(ask);
      scanned.push(id);
    } catch {
      // It counts as not read below, and keeps its card.
    }
  });
  if (failure && scanned.length === 0) throw failure;
  const missing = newest.length - scanned.length;
  return { items, missing, scanned: missing > 0 || conversations.length >= 10 ? scanned : undefined };
}

const graphAddress = z.object({ emailAddress: mailbox }).nullish();
const outlookMessage = z.object({
  id: z.string().min(1), conversationId: z.string(), from: graphAddress,
  replyTo: z.array(graphAddress).nullish(),
  toRecipients: z.array(graphAddress).nullish(),
  ccRecipients: z.array(graphAddress).nullish(),
  subject: z.string().nullish(), bodyPreview: z.string(),
  receivedDateTime: z.string(), isRead: z.boolean(), isDraft: z.boolean(),
});
/** What waits in an unread mail, or null when nobody can answer its sender. */
function outlookAsk(raw: unknown, own: MailOwnIdentity): Inbound | null {
  const m = outlookMessage.parse(raw);
  const sender = answerable([m.from?.emailAddress]);
  const toBoxes = boxesOf((m.toRecipients ?? []).map((one) => one?.emailAddress));
  const ccBoxes = boxesOf((m.ccRecipients ?? []).map((one) => one?.emailAddress));
  const recipientRole = toBoxes.length > 0 || ccBoxes.length > 0
    ? computeRecipientRole(toBoxes, ccBoxes, own.addresses, own.names)
    : undefined;
  return sender ? {
    thread: m.conversationId, id: m.id, sender, recipient: answerTo(sender, (m.replyTo ?? []).map(one => one?.emailAddress)),
    subject: m.subject ?? '', text: m.bodyPreview, at: new Date(m.receivedDateTime).toISOString(),
    ...(recipientRole ? { recipientRole } : {}),
  } : null;
}
async function outlook(read: Read, own: MailOwnIdentity): Promise<Page> {
  const page = z.object({ '@odata.nextLink': z.string().optional(), value: z.array(z.unknown()) })
    .parse(await read('mailFolders/inbox/messages?$top=30&$orderby=receivedDateTime%20desc' +
    '&$select=id,conversationId,from,replyTo,toRecipients,ccRecipients,subject,bodyPreview,receivedDateTime,isRead,isDraft'));
  /** Conversations by their newest mail that says something, and whether it could be read. An older one says nothing about what waits there. */
  const threads = new Map<string, boolean>();
  const items: Inbound[] = [];
  let missing = 0;
  for (const raw of page.value) {
    // A draft waits for no answer, and neither does a mail that was read, whatever else it lacks.
    const { conversationId, isRead, isDraft } = rec(raw);
    const thread = typeof conversationId === 'string' ? conversationId : null;
    if (isDraft === true || (thread !== null && threads.has(thread))) continue;
    let clear = true;
    try {
      const ask = isRead === true ? null : outlookAsk(raw, own);
      if (ask && saysNothing(ask.text)) continue;
      if (ask) items.push(ask);
    } catch {
      clear = false;
      missing++;
    }
    if (thread !== null) threads.set(thread, clear);
  }
  const scanned = [...threads].filter(([, clear]) => clear).map(([thread]) => thread);
  return { items, missing, scanned: missing > 0 || page['@odata.nextLink'] ? scanned : undefined };
}

function messageItem(id: Provider, generation: number, m: Inbound): LinkedItem | null {
  if (saysNothing(m.text)) return null;
  // The subject goes into the reply too, where it is one line of at most 300 characters.
  const subject = m.subject.replace(/\s+/g, ' ').trim().slice(0, 296);
  const reply: Reply = {
    connectorId: id, generation, recipient: m.recipient, from: m.from, slackThreadTs: m.slackThreadTs,
    subject: id === 'slack' ? subject : /^re:/i.test(subject) ? subject : 'Re: ' + subject,
  };
  // Reconnecting cannot turn an answered message into a new ask. Session checks live on the
  // stored reply target and confirmation token, separate from the source event's identity.
  const externalId = createHash('sha256').update(JSON.stringify([
    id, m.thread, m.id, m.senderId ?? m.sender, m.recipient, m.from, m.subject, m.text,
  ])).digest('hex');
  const text = readableText(m.text);
  const comms: CommsItem = {
    id: `linked:${id}:${externalId}`, conversationKey: m.thread, sourceMessageId: m.id, linkedReply: reply,
    workspace: '', channel: id === 'slack' ? 'Slack' : id === 'missive' ? 'Missive' : 'Outlook',
    direction: 'inbound', state: 'needs_reply', contact: m.sender, subject,
    preview: text.slice(0, 260), fullText: text,
    messages: [{
      id: m.id, isOperator: false, sender: m.sender, sentAt: m.at, text, external: id !== 'slack',
      ...(m.recipientRole ? { recipientRole: m.recipientRole } : {}),
      ...(text === m.text ? {} : { truncated: true }),
    }],
    sourceFile: null, threadId: null, threadLink: null,
    createdAt: m.at, updatedAt: m.at, lastInboundAt: m.at, lastActivityAt: m.at,
  };
  return {
    connectorId: id, externalId, reason: 'Reply', title: subject || comms.preview,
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
          id: z.string(), archived: z.boolean(), closed: z.boolean(), trashed: z.boolean(), junked: z.boolean(), snoozed: z.boolean().nullish(),
        })),
      })) }).parse(result);
      const owner = conversations[0]?.users.find(user => user.id === me);
      if (owner && (owner.archived || owner.closed || owner.trashed || owner.junked || owner.snoozed)) scanned.push(thread);
    }
  }
  return start + batch.length;
}

const timeIsUp = (signal: AbortSignal | undefined) => (signal?.reason as Error | undefined)?.name === 'TimeoutError';

/** What one of a service's items is called beside the count of those that could not be read. */
const ONE: Record<Provider, string> = { slack: 'message', missive: 'conversation', 'outlook-zoho': 'email' };

export function messageReaders(
  generationOf: (id: string) => number,
  openMessages: () => CommsItem[] = () => [],
  ownIdentity?: (id: Provider) => MailOwnIdentity
) {
  let slackPage: SlackPage | undefined;
  const offsets = { missive: 0, 'outlook-zoho': 0 };
  const reader = (id: Provider, collect: (
    read: Read, signal: AbortSignal | undefined, limitedMethods: Set<string>, own: MailOwnIdentity
  ) => Promise<Page>): LinkedReader => async (cred, ctx) => {
    const generation = generationOf(id);
    let authFailed = false;
    /** Whether the service answered at all, so its fault is not taken for a computer without a network. */
    let answered = false;
    /** How long the service asks to be left alone, and what was asked of it when it said so. Each of Slack's methods has its own limit. */
    let waitMs: number | undefined;
    const limitedMethods = new Set<string>();
    try {
      const read: Read = async (path, allowMissing) => {
        ctx.signal?.throwIfAborted();
        if (!cred.token || generation !== generationOf(id) || authFailed) throw new Error();
        // Slack's other methods still finish what this read has begun.
        const method = path.split('?', 1)[0];
        if (limitedMethods.has(method)) throw new RateLimited();
        const res = await ctx.http({
          url: messageServices[id] + path, method: path === 'auth.test' ? 'POST' : 'GET', headers: { Authorization: `Bearer ${cred.token}` },
        });
        answered = true;
        const limited = res.status === 429 || (id === 'slack' && rec(res.body).error === 'ratelimited');
        const asked = res.retryAfterMs ?? (limited ? USUAL_WAIT_MS : 0);
        // One that is out of order may say when to come back too.
        if (asked && (limited || res.status >= 500)) waitMs = Math.max(waitMs ?? 0, asked);
        if (limited) {
          limitedMethods.add(method);
          throw new RateLimited();
        }
        if (id === 'slack' && (res.body as { error?: string } | null)?.error === 'invalid_cursor') throw new ExpiredCursor();
        if (allowMissing && id === 'slack' && (res.body as { error?: string } | null)?.error === 'missing_scope') {
          throw new ThreadUnavailable();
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
      const extra = ownIdentity?.(id) ?? { addresses: [], names: [] };
      const accountAddr = cred.account ? emailAddressIn(cred.account) : null;
      const own: MailOwnIdentity = {
        addresses: [...new Set([...(accountAddr ? [accountAddr] : []), ...extra.addresses])],
        names: [...new Set(extra.names)],
      };
      const { items, scanned, failed, missing = 0, commit } = await collect(read, ctx.signal, limitedMethods, own);
      // A read whose time is up hands over what came until then. One that Dusk stopped is dropped.
      if (!timeIsUp(ctx.signal)) ctx.signal?.throwIfAborted();
      if (authFailed || generation !== generationOf(id)) throw new Error();
      if (failed) {
        // Only the scheduling position moved. Retry failed channels on the next lap.
        commit?.();
        throw new Error();
      }
      if (scanned) {
        const pending = openMessages().filter(row => row.linkedReply?.connectorId === id && row.state === 'needs_reply');
        // Never query a previous account's message IDs with a replacement account's credentials.
        for (const row of pending) {
          if (row.linkedReply?.generation !== generation && row.conversationKey) scanned.push(id === 'slack' ? row.id : row.conversationKey);
        }
        if (id !== 'slack' && waitMs === undefined) {
          try {
            offsets[id] = await checkOlderMail(id, read, pending, scanned, offsets[id]);
          } catch {
            // An older item that cannot be checked stays open. Keep the successful first page.
            offsets[id]++;
            if (authFailed) throw new Error();
          }
        }
      }
      if (authFailed || generation !== generationOf(id)) throw new Error();
      const result = items.map(m => messageItem(id, generation, m)).filter(m => m !== null);
      const note = missingWords(missing, ONE[id]);
      return { items: result, scanned, afterStored: commit, waitMs, ...(note ? { note, partial: true } : {}) };
    } catch (error) {
      if (authFailed && generation === generationOf(id)) return { items: [], authFailed: true };
      if (limitedMethods.size > 0) return { items: [], error: LESS_OFTEN, waitMs };
      if (timeIsUp(ctx.signal)) return { items: [], error: 'timed out', waitMs };
      return { items: [], error: answered ? UNREADABLE : 'could not be read', waitMs };
    }
  };
  const readers: Record<Provider, LinkedReader> = {
    slack: reader('slack', async (read, signal, limitedMethods) => {
      const generation = generationOf('slack');
      if (slackPage?.generation !== generation) {
        slackPage = {
          generation, cursor: '', names: new Map(), conversations: new Map(), joined: new Set(), threadTurn: 0,
        };
      }
      const page = slackPage;
      // Finish before the feed's hard deadline. Completed pages can still be published
      // when the transport ignores cancellation. The feed aborts outstanding requests.
      const histories = new AbortController();
      const profiles = new AbortController();
      const historyTimer = setTimeout(() => histories.abort(), 3000);
      const profileTimer = setTimeout(() => profiles.abort(), 3500);
      const bounded: Read = async (path, allowMissing) => {
        const deadline = path.startsWith('users.info?') ? profiles.signal : histories.signal;
        deadline.throwIfAborted();
        const cutoff = Promise.withResolvers<never>();
        const abort = () => cutoff.reject(deadline.reason);
        deadline.addEventListener('abort', abort, { once: true });
        try {
          return await Promise.race([read(path, allowMissing), cutoff.promise]);
        } finally {
          deadline.removeEventListener('abort', abort);
        }
      };
      try {
        const pending = openMessages().filter(c => c.linkedReply?.connectorId === 'slack' &&
          c.linkedReply.generation === generation && c.state === 'needs_reply');
        // Do not move history boundaries, reply cursors or remembered answers if
        // an abort, rejected sign-in or account change discards the read.
        const staged = structuredClone(page);
        const result = await slack(bounded, staged, pending,
          method => !histories.signal.aborted && !limitedMethods.has(method),
          () => profiles.signal.aborted || limitedMethods.has('users.info'));
        return { ...result, commit: () => {
          if (slackPage === page) slackPage = staged;
        } };
      } catch (error) {
        // Cursors may expire between polls. Restart listing with the next sync.
        if (error instanceof ExpiredCursor && !signal?.aborted) {
          page.cursor = '';
          page.remaining = undefined;
          page.joined.clear();
        }
        throw error;
      } finally {
        clearTimeout(historyTimer);
        clearTimeout(profileTimer);
      }
    }),
    missive: reader('missive', (read, _signal, _limited, own) => missive(read, own)),
    'outlook-zoho': reader('outlook-zoho', (read, _signal, _limited, own) => outlook(read, own)),
  };
  return readers;
}
