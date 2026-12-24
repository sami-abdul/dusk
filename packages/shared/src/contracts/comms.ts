/**
 * The people in Comms, and what Dusk knows about each of them. `comms-people.ts` groups the
 * conversations into people.
 */

import type { CommsItem, DashboardSnapshot } from '../types.js';

export const COMMS_CHANNEL_GROUPS = ['WhatsApp', 'Missive', 'Email', 'Slack', 'Calls', 'Other'] as const;
export type CommsChannelGroup = (typeof COMMS_CHANNEL_GROUPS)[number];

/**
 * Who has the next move. `you`: they wait on the operator. `draft`: an agent's draft waits to be
 * checked. `them`: the operator wrote last. `none`: nobody waits, as after "thanks" or a call.
 */
export const COMMS_NEXT_MOVES = ['you', 'them', 'draft', 'none'] as const;
export type CommsNextMove = (typeof COMMS_NEXT_MOVES)[number];

/**
 * What can be done with a conversation. `here`: a reply goes through a linked account, which for
 * Outlook saves a draft there. `draft_by_agent`: the operator sends it by hand and confirms it.
 * `open_app`: WhatsApp opens with the reply. `read_only`: Dusk only shows it.
 */
export const COMMS_SEND_WAYS = ['here', 'draft_by_agent', 'open_app', 'read_only'] as const;
export type CommsSendWay = (typeof COMMS_SEND_WAYS)[number];

/** One stored conversation, draft or call of a person. Slack files one per message. */
export interface CommsPersonConversation {
  /** `CommsItem.id`. When the snapshot's `comms` leaves it out, `GET /api/comms/items/:id` has it. */
  itemId: string;
  kind: 'chat' | 'draft' | 'call';
  channel: string;
  channelGroup: CommsChannelGroup;
  /** Tells two mail threads with one person apart. Null when it says no more than the name. */
  subject: string | null;
  /** The operator's own address the answer goes out from, when Dusk knows it. */
  account: string | null;
  lastActivityAt: string | null;
  next: CommsNextMove;
  canSend: CommsSendWay;
  /** The group it stands in, as on the Workstreams page. Null when it stands in none. */
  groupId?: string | null;
  /** The operator put it away; an answer from here does not. Said here because the snapshot's `comms` leaves older ones out. */
  archived?: true;
}

export interface CommsLastLine {
  fromYou: boolean;
  text: string;
  /** Who wrote it, when that is not the person: in a group, and for a teammate or a machine. */
  sender: string | null;
  /** The person has nothing but a draft, and this is its first line. Nobody has sent it. */
  unsent: boolean;
}

/** One person in one workspace, over all channels, or one group chat or channel. */
export interface CommsPerson {
  /** Stays the same while their first conversation is stored. Holds no name, address or number. */
  id: string;
  kind: 'person' | 'group';
  name: string;
  workspace: string;
  /** Newest first. All that wait or are drafts to check, and the newest others on each channel. */
  conversations: CommsPersonConversation[];
  /** How many older ones the snapshot leaves out. `GET /api/comms/items/<this ID>` has them all. */
  olderConversations?: number;
  lastActivityAt: string | null;
  lastLine: CommsLastLine | null;
  next: CommsNextMove;
  /** For `you`, when their oldest open message came. For `them`, when the operator wrote last. Else null. */
  waitingSince: string | null;
}

/**
 * `GET /api/comms/items/:id`: one stored conversation, and the person it belongs to. Also takes a
 * `CommsPerson.id`, which leads to that person's first conversation.
 */
export interface CommsItemResponse {
  item: CommsItem;
  /** Null when there is nothing of them to list, as for a draft that was replaced and stands alone. */
  person: CommsPerson | null;
}

/** `PUT /api/comms/my-names`: the person said whether a name is theirs. */
export interface MyNameResponse {
  /** What they had said of that name before, for Undo. Null when nothing. */
  before: boolean | null;
  snapshot: DashboardSnapshot;
}

/** Something one side waits for, and the message that says so. */
export interface CommsOpenPoint {
  id: string;
  text: string;
  at: string | null;
  itemId: string;
  /** The `CommsMessage.id` inside that conversation. */
  messageId: string | null;
}

export interface CommsCall {
  itemId: string | null;
  title: string;
  /** Only the day, as `2026-12-16`: a call record does not say the time. */
  at: string | null;
  line: string | null;
}

export interface CommsFact {
  label: string;
  /** Empty when the time is all there is to say. */
  value: string;
  /** A time that belongs to the fact, or only a day as `2026-12-16`. The page writes it in the reader's time zone. */
  at?: string;
  tone?: 'attention';
  href?: string;
}

export interface CommsLinkedWork {
  kind: 'thread' | 'issue' | 'pull_request';
  title: string;
  state: string;
  link: string | null;
  at: string | null;
  /** For a T3 thread, so the page can open it here. */
  threadId?: string;
}

/** Written by the plan the operator picked for background tidying. */
export interface CommsSummary {
  text: string;
  waitingOnYou: CommsOpenPoint[];
  waitingOnThem: CommsOpenPoint[];
  madeAt: string;
  /** The plan's name. */
  madeBy: string;
  /** The newest message it covers. */
  upToMessageId: string;
}

/**
 * `GET /api/comms/people/:id/about`, also with a `CommsItem.id`. What Dusk does not know is left out:
 * null, or no entry.
 */
export interface CommsAbout {
  personId: string;
  /** One plain sentence or two. Holds no date: `since` is the time that belongs to it. */
  status: { line: string; since: string | null; tone: 'attention' | 'calm' };
  facts: CommsFact[];
  /** Oldest first. */
  waitingOnYou: CommsOpenPoint[];
  waitingOnThem: CommsOpenPoint[];
  /** The newest draft that waits to be checked. */
  draft: { itemId: string; state: string; madeAt: string; line: string } | null;
  /** `next` is null: Dusk reads no calendar, so it cannot say that no call is planned. */
  calls: { next: CommsCall | null; last: CommsCall | null };
  work: CommsLinkedWork[];
  /** Null without a plan, and when something newer than it came in. */
  summary: CommsSummary | null;
}
