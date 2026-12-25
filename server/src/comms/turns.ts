import { normalizeChannelGroup, readCommsRow } from '@dusk/shared/comms-people';
import { firstLookOfStoredItem } from '../collectors/comms.js';
import type { Store, StoredTurnReading } from '../db.js';
import { personToday } from '../person-time.js';
import type { AskAtOnce } from '../services/ask-at-once.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import { hasOwnReaction } from './first-look.js';
import { namesOf } from './own-messages.js';
import {
  chatTurnStateForChat, MAX_AGE_DAYS, mergeChatMessages, packTurnQuestions, safeTurnSubject,
  type TurnChatInput, type TurnInputMessage,
} from './turn-question.js';
import { checkTurnAnswer } from './turn-reading.js';

const DEFAULT_DEBOUNCE_MS = 1_500;
const CHAT_COOLDOWN_MS = 60_000;
const AGE_CUTOFF_MS = MAX_AGE_DAYS * 24 * 60 * 60_000;

const SKIP_FIRST_LOOK_REASONS = new Set(['call', 'archive_backfill', 'automated', 'unparsed', 'bridge_stub']);

const parseTime = (at: string | null | undefined): number => {
  const value = Date.parse(at ?? '');
  return Number.isFinite(value) ? value : 0;
};

interface GroupedChat {
  workspace: string;
  chatKey: string;
  isGroup: boolean;
  subject: string | null;
  contact: string;
  channel: string;
  newestAtMs: number;
  newestInboundAtMs: number;
  rows: CommsItem[];
  messages: TurnInputMessage[];
  state: string;
  firstLookWaits: boolean;
  firstLookOpenIds: string[];
  turnInput: TurnChatInput;
}

export interface TurnsRunResult {
  cleared: number;
  restored: number;
  read: number;
  stopped?: string;
}

export interface CommsTurnsDeps {
  store: Store;
  config: Pick<RuntimeConfig, 'operatorNames' | 'me' | 'workspaces'>;
  askAtOnce: AskAtOnce;
  mayRead: (row: { workspace: string; groupId?: string | null }) => boolean;
  /** Whether the `reconcile_comms` task and tidying are enabled. */
  isEnabled: () => boolean;
  /** Whether the person agreed to the updated disclosure covering chats with new messages (not only waiting ones). */
  canReadAllChats: () => boolean;
  /** Called once one or more rows changed so open browsers learn of it. */
  onChanged: () => void;
  debounceMs?: number;
  cooldownMs?: number;
  now?: () => number;
}

/**
 * Reads Comms conversations shortly after messages arrive and updates `comms_turns` + `comms_items`
 * through `PlanAtOnce`. Never sends external messages, never overrides dismissed/archived chats or
 * own reactions, and limits non-waiting chats to installs that agreed to the updated disclosure.
 */
export class CommsTurns {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly inFlight = new Set<string>();
  private readonly lastAttempted = new Map<string, number>();
  private pendingAgain = false;
  private stopped = false;

  constructor(private readonly deps: CommsTurnsDeps) {}

  /** Schedules a debounced look (1.5s after the last write). */
  look(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const delay = this.deps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runNow().catch(() => {
        // Errors are already handled inside runNow; keep the first look intact.
      });
    }, delay);
  }

  /** Cancels any scheduled look. */
  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Groups eligible chats in the store right now and reads any that need a turn reading. */
  async runNow(opts: { signal?: AbortSignal; force?: boolean; permit?: () => string | null } = {}): Promise<TurnsRunResult> {
    const totals: TurnsRunResult = { cleared: 0, restored: 0, read: 0 };
    if (this.stopped || opts.signal?.aborted) return totals;
    if (!this.deps.isEnabled()) return totals;
    const refusedBefore = opts.permit?.();
    if (refusedBefore) return { ...totals, stopped: refusedBefore };

    const now = (this.deps.now ?? Date.now)();
    const byWorkspace = this.eligibleByWorkspace(now, Boolean(opts.force));
    if (byWorkspace.size === 0) return totals;

    for (const [workspace, chats] of byWorkspace) {
      if (this.stopped || opts.signal?.aborted) break;
      const refused = opts.permit?.();
      if (refused) {
        totals.stopped = refused;
        break;
      }
      if (this.inFlight.has(workspace)) {
        this.pendingAgain = true;
        continue;
      }
      this.inFlight.add(workspace);
      try {
        const res = await this.readWorkspace(workspace, chats, now, opts.signal, opts.permit);
        totals.cleared += res.cleared;
        totals.restored += res.restored;
        totals.read += res.read;
        if (res.stopped) totals.stopped = res.stopped;
      } finally {
        this.inFlight.delete(workspace);
      }
    }

    if (this.pendingAgain && !this.stopped) {
      this.pendingAgain = false;
      this.look();
    }
    return totals;
  }

  private async readWorkspace(
    workspace: string,
    chats: readonly GroupedChat[],
    now: number,
    signal?: AbortSignal,
    permit?: () => string | null
  ): Promise<TurnsRunResult> {
    const result: TurnsRunResult = { cleared: 0, restored: 0, read: 0 };
    const batches = packTurnQuestions(chats.map((c) => c.turnInput), { now });
    const byChatId = new Map(chats.map((c) => [c.chatKey, c]));

    for (const batch of batches) {
      if (this.stopped || signal?.aborted) break;
      const refused = permit?.();
      if (refused) {
        result.stopped = refused;
        break;
      }
      for (const prepared of batch.chats) {
        this.lastAttempted.set(`${workspace}\n${prepared.id}`, (this.deps.now ?? Date.now)());
      }

      const answer = await this.deps.askAtOnce({
        key: `comms-turns:${workspace}`,
        workspace,
        prompt: batch.prompt,
        schema: batch.schema,
        validator: batch.validator,
        quick: true,
        signal,
        stillWanted: () => !permit?.() && this.isBatchStillWanted(workspace, batch.chats.map((c) => ({ chatKey: c.id, state: c.state }))),
      });

      if ('none' in answer) {
        const afterRefused = permit?.();
        if (afterRefused) {
          result.stopped = afterRefused;
          break;
        }
        if (answer.none === 'no-plan' || answer.none === 'no-room' || answer.none === 'stopped') {
          result.stopped = answer.why;
          break;
        }
        // Failed or unusable: keep the first look and try later.
        continue;
      }

      if (this.stopped || signal?.aborted || !this.deps.isEnabled()) break;
      const afterPermit = permit?.();
      if (afterPermit) {
        result.stopped = afterPermit;
        break;
      }

      const checked = checkTurnAnswer(batch, answer.data);
      let anyMutated = false;
      const nowIso = new Date((this.deps.now ?? Date.now)()).toISOString();

      for (const [chatKey, reading] of checked) {
        const chat = byChatId.get(chatKey);
        if (!chat) continue;
        const applied = this.deps.store.applyCommsTurnReading({
          workspace,
          chatKey,
          rowIds: chat.rows.map((r) => r.id),
          contact: chat.contact,
          channel: chat.channel,
          reading,
          verifyState: () => this.liveChatState(workspace, chatKey),
          nowIso,
        });
        if (applied.applied) {
          result.read += 1;
          result.cleared += applied.cleared;
          result.restored += applied.restored;
          anyMutated = true;
        }
      }

      if (anyMutated) this.deps.onChanged();
    }
    return result;
  }

  /** Re-checks right before sending that every chat in the batch is still allowed, active, and unchanged. */
  private isBatchStillWanted(workspace: string, expected: readonly { chatKey: string; state: string }[]): boolean {
    if (this.stopped || !this.deps.isEnabled()) return false;
    const allowAll = this.deps.canReadAllChats();
    const groups = this.groupWorkspaceChats(workspace);
    for (const { chatKey, state } of expected) {
      const chat = groups.get(chatKey);
      if (!chat) return false;
      if (chat.state !== state) return false;
      if (!allowAll && !chat.firstLookWaits) return false;
    }
    return true;
  }

  /** Computes the current state hash of one chat directly from SQLite right before committing a reading. */
  private liveChatState(workspace: string, chatKey: string): string | null {
    const chat = this.groupWorkspaceChats(workspace).get(chatKey);
    return chat ? chat.state : null;
  }

  private eligibleByWorkspace(now: number, force: boolean): Map<string, GroupedChat[]> {
    const cutoff = now - AGE_CUTOFF_MS;
    const todayYmd = personToday(new Date(now));
    const cooldown = this.deps.cooldownMs ?? CHAT_COOLDOWN_MS;
    const allowAll = this.deps.canReadAllChats();
    const storedTurns = new Map<string, StoredTurnReading>(
      this.deps.store.listCommsTurns().map((t) => [`${t.workspace}\n${t.chat}`, t])
    );

    const byWorkspace = new Map<string, GroupedChat[]>();
    const workspaces = new Set(
      (this.deps.store.db.prepare("SELECT DISTINCT workspace FROM comms_items WHERE state NOT IN ('archived', 'approved') AND direction != 'outbound_draft'").all() as { workspace: string }[])
        .map((r) => r.workspace)
    );

    for (const workspace of workspaces) {
      const grouped = this.groupWorkspaceChats(workspace);
      const list: GroupedChat[] = [];
      for (const chat of grouped.values()) {
        if (chat.newestAtMs < cutoff) continue;
        const compositeKey = `${workspace}\n${chat.chatKey}`;
        const prev = storedTurns.get(compositeKey) ?? null;
        const untilDue = Boolean(prev && !prev.waits && prev.untilDay && todayYmd >= prev.untilDay);
        if (prev && prev.state === chat.state && !untilDue) continue;
        if (!force) {
          const last = this.lastAttempted.get(compositeKey);
          if (last !== undefined && now - last < cooldown) continue;
        }
        if (!allowAll) {
          if (!chat.firstLookWaits) continue;
        } else {
          // With consent: read when first look says "Your turn", or first time ever, or a promised
          // `until` day has arrived, or something new arrived from others since the last reading, or
          // the last reading said "waits" and the person wrote/reacted since.
          const isFirstRead = prev === null;
          const prevReadAt = prev ? parseTime(prev.readAt) : 0;
          const newFromOthers = prev !== null && (chat.newestInboundAtMs === 0 || chat.newestInboundAtMs > prevReadAt);
          const settledSinceWaits = prev !== null && prev.waits;
          if (!chat.firstLookWaits && !isFirstRead && !untilDue && !newFromOthers && !settledSinceWaits) continue;
        }
        list.push(chat);
      }
      if (list.length > 0) {
        list.sort((a, b) => b.newestAtMs - a.newestAtMs);
        byWorkspace.set(workspace, list);
      }
    }
    return byWorkspace;
  }

  private groupWorkspaceChats(workspace: string): Map<string, GroupedChat> {
    const items = this.deps.store.listCommsInWorkspace(workspace);
    const operatorNames = namesOf(this.deps.config);
    const team = this.deps.config.workspaces.find((ws) => ws.id === workspace)?.teamMemberNames ?? [];

    const buckets = new Map<string, { rows: CommsItem[]; isGroup: boolean; subject: string | null }>();
    const hiddenChatKeys = new Set<string>();

    for (const item of items) {
      if (item.direction === 'outbound_draft') continue;
      if (item.state === 'archived' || item.state === 'approved') continue;
      const row = readCommsRow(item);
      if (row.kind !== 'chat') continue;
      if (!this.deps.mayRead({ workspace: item.workspace, groupId: item.groupId })) {
        hiddenChatKeys.add(row.chatKey);
        continue;
      }
      const channelGroup = normalizeChannelGroup(item.channel);
      const rawSubject = channelGroup === 'Email' || channelGroup === 'Missive'
        ? (row.conversation?.subject ?? item.subject)
        : null;
      const entry = buckets.get(row.chatKey) ?? { rows: [], isGroup: row.group !== null, subject: safeTurnSubject(item.channel, rawSubject) };
      entry.rows.push(item);
      if (rawSubject && !entry.subject) entry.subject = safeTurnSubject(item.channel, rawSubject);
      buckets.set(row.chatKey, entry);
    }

    const result = new Map<string, GroupedChat>();
    for (const [chatKey, { rows, isGroup, subject }] of buckets) {
      if (hiddenChatKeys.has(chatKey)) continue;
      // Dismissed chats without anything new stay dismissed and are not sent.
      if (rows.every((r) => r.state === 'waiting' && r.waitReason === 'dismissed')) continue;

      rows.sort((a, b) => {
        const ta = Math.max(parseTime(a.lastActivityAt), parseTime(a.lastInboundAt), parseTime(a.updatedAt));
        const tb = Math.max(parseTime(b.lastActivityAt), parseTime(b.lastInboundAt), parseTime(b.updatedAt));
        return ta - tb;
      });
      const newest = rows[rows.length - 1];
      const messages = mergeChatMessages(rows);
      if (messages.length === 0) continue;

      // Must contain at least one message from somebody else.
      if (!messages.some((m) => !m.isOperator)) continue;

      const mergedItem: CommsItem = { ...newest, messages };
      const firstLook = firstLookOfStoredItem(mergedItem, operatorNames, team);
      if (firstLook.waitReason && SKIP_FIRST_LOOK_REASONS.has(firstLook.waitReason)) continue;
      // If every inbound message in the chat is already answered by an own reaction, skip: the plan never takes an own reaction back.
      if (firstLook.settledBy === 'reaction' && !messages.some((m) => !m.isOperator && !hasOwnReaction(m))) continue;

      const newestAtMs = Math.max(
        ...rows.map((r) => Math.max(parseTime(r.lastActivityAt), parseTime(r.lastInboundAt), parseTime(r.updatedAt))),
        ...messages.map((m) => parseTime(m.sentAt))
      );
      const newestInboundAtMs = messages
        .filter((m) => !m.isOperator)
        .reduce((max, m) => Math.max(max, parseTime(m.sentAt)), 0);

      const firstLookWaits = firstLook.state === 'needs_reply';
      const firstLookOpenIds = firstLook.open.map((m) => m.id).filter(Boolean);
      const state = chatTurnStateForChat(messages, newest.channel, subject, isGroup);

      result.set(chatKey, {
        workspace,
        chatKey,
        isGroup,
        subject,
        contact: newest.contact,
        channel: newest.channel,
        newestAtMs,
        newestInboundAtMs,
        rows,
        messages,
        state,
        firstLookWaits,
        firstLookOpenIds,
        turnInput: {
          id: chatKey,
          channel: newest.channel,
          isGroup,
          contact: newest.contact,
          subject,
          messages,
          team,
          operatorNames,
          newestAtMs,
          firstLookOpenIds,
          firstLookWaits,
          firstLookReason: firstLook.waitReason,
        },
      });
    }
    return result;
  }
}
