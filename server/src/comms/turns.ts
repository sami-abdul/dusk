import { normalizeChannelGroup, readCommsRow } from '@dusk/shared/comms-people';
import { isWhatsAppMacConversation } from '@dusk/shared/whatsapp';
import { firstLookOfStoredItem } from '../collectors/comms.js';
import { hasPendingOutgoingReply, type Store, type StoredTurnReading } from '../db.js';
import type { AskAtOnce } from '../services/ask-at-once.js';
import type { CommsItem, RuntimeConfig } from '../types.js';
import { addressesIn } from './addresses.js';
import { hasOwnReaction } from './first-look.js';
import { namesOf } from './own-messages.js';
import {
  chatTurnStateForChat, isTurnEligibleRow, MAX_AGE_DAYS, mergeChatMessages, packTurnQuestions, safeTurnSubject,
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

/** Every address of the other side that a stored conversation names. */
const addressesOf = (item: CommsItem): string[] => [
  item.contact, item.linkedReply?.recipient ?? '', ...(item.messages ?? []).filter((m) => !m.isOperator).flatMap((m) => [m.sender, m.address ?? '']),
].flatMap(addressesIn);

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
  /** Whether a plan is picked. */
  hasPlan?: () => boolean;
  /** Called once one or more rows changed, or a new mail need not wait for the plan any more, so open browsers learn of it. */
  onChanged: () => void;
  debounceMs?: number;
  cooldownMs?: number;
  now?: () => number;
}

/**
 * Reads waiting Comms conversations shortly after messages arrive and clears those that are surely
 * answered or only a note, via `PlanAtOnce`. Never puts non-waiting chats back onto "Waiting on
 * you", never sends external messages, and never overrides dismissed/archived chats, own reactions,
 * or pending outgoing replies.
 */
export class CommsTurns {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly inFlight = new Set<string>();
  private readonly lastAttempted = new Map<string, number>();
  private pendingAgain = false;
  private stopped = false;

  constructor(private readonly deps: CommsTurnsDeps) {}

  /** Whether conversations are read now, as far as that is known without asking. */
  mayRead(): boolean {
    return !this.stopped && (this.deps.hasPlan?.() ?? true) && this.deps.isEnabled();
  }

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

  /** Groups eligible waiting chats in the store right now and reads any that need a turn reading. */
  async runNow(opts: { signal?: AbortSignal; force?: boolean; permit?: () => string | null } = {}): Promise<TurnsRunResult> {
    const totals: TurnsRunResult = { cleared: 0, read: 0 };
    if (this.stopped || opts.signal?.aborted) return totals;
    if (!this.deps.isEnabled()) return totals;
    const refusedBefore = opts.permit?.();
    if (refusedBefore) return { ...totals, stopped: refusedBefore };

    const now = (this.deps.now ?? Date.now)();
    const byWorkspace = this.eligibleByWorkspace(now, Boolean(opts.force));
    // No question holds the others, such as a mail that is too old, so nothing is to wait for.
    this.releaseUnasked(new Set([...byWorkspace.values()].flat().flatMap(({ rows }) => rows.map(({ id }) => id))));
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
    const result: TurnsRunResult = { cleared: 0, read: 0 };
    const batches = packTurnQuestions(chats.map((c) => c.turnInput), { now });
    const byChatId = new Map(chats.map((c) => [c.chatKey, c]));
    // Nobody asks about a chat that is too long for a question.
    const packed = new Set(batches.flatMap((batch) => batch.chats.map(({ id }) => id)));
    this.withoutPlan(chats.filter(({ chatKey }) => !packed.has(chatKey)));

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
        if (answer.none === 'stopped') {
          result.stopped = answer.why;
          break;
        }
        if (answer.none === 'no-plan' || answer.none === 'no-room') {
          this.withoutPlan(chats);
          result.stopped = answer.why;
          break;
        }
        // Failed or unusable: keep the first look and try later.
        this.withoutPlan(batch.chats.flatMap(({ id }) => byChatId.get(id) ?? []));
        continue;
      }

      if (this.stopped || signal?.aborted || !this.deps.isEnabled()) break;
      const afterPermit = permit?.();
      if (afterPermit) {
        result.stopped = afterPermit;
        break;
      }

      const checked = checkTurnAnswer(batch, answer.data);
      // The plan left these out of its answer.
      this.withoutPlan(batch.chats.flatMap(({ id }) => (checked.has(id) ? [] : byChatId.get(id) ?? [])));
      let anyMutated = false;

      // What needs no second question comes first, so that its cards do not wait for the answers to those.
      const inOrder = [...checked].sort(([, a], [, b]) => Number(Boolean(a.needsRecheck)) - Number(Boolean(b.needsRecheck)));
      for (const [chatKey, initialReading] of inOrder) {
        if (this.stopped || signal?.aborted || !this.deps.isEnabled()) break;
        const chat = byChatId.get(chatKey);
        if (!chat) continue;

        let reading = initialReading;
        if (reading.needsRecheck) {
          const beforeSolo = permit?.();
          if (beforeSolo) {
            result.stopped = beforeSolo;
            break;
          }
          const [soloBatch] = packTurnQuestions([chat.turnInput], { now: (this.deps.now ?? Date.now)() });
          if (!soloBatch) continue;
          if (anyMutated) this.deps.onChanged();
          anyMutated = false;
          const soloAnswer = await this.deps.askAtOnce({
            key: `comms-turns:${workspace}`,
            workspace,
            prompt: soloBatch.prompt,
            schema: soloBatch.schema,
            validator: soloBatch.validator,
            quick: true,
            signal,
            stillWanted: () => !permit?.() && this.isBatchStillWanted(workspace, [{ chatKey: chat.chatKey, state: chat.state }]),
          });
          if ('none' in soloAnswer) {
            const afterSoloRefused = permit?.();
            if (afterSoloRefused) {
              result.stopped = afterSoloRefused;
              break;
            }
            if (soloAnswer.none === 'no-plan' || soloAnswer.none === 'no-room' || soloAnswer.none === 'stopped') {
              if (soloAnswer.none !== 'stopped') this.withoutPlan(chats);
              result.stopped = soloAnswer.why;
              break;
            }
            // Solo recheck failed or unusable: keep waiting rather than clearing from a shared batch.
            this.withoutPlan([chat]);
            continue;
          }
          if (this.stopped || signal?.aborted || !this.deps.isEnabled()) break;
          const afterSoloPermit = permit?.();
          if (afterSoloPermit) {
            result.stopped = afterSoloPermit;
            break;
          }
          const soloReading = checkTurnAnswer(soloBatch, soloAnswer.data).get(chatKey);
          if (!soloReading) {
            this.withoutPlan([chat]);
            continue;
          }
          reading = soloReading;
        }

        const nowIso = new Date((this.deps.now ?? Date.now)()).toISOString();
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
          anyMutated = true;
        }
      }

      if (anyMutated) this.deps.onChanged();
      if (result.stopped) break;
    }
    return result;
  }

  /** Lets the cards of new mails come that no plan will be asked about: all but `asked`. */
  releaseUnasked(asked: ReadonlySet<string> = new Set()): void {
    if (this.deps.store.endWaitForPlan(this.deps.store.listUnjudgedComms().filter((id) => !asked.has(id)))) this.deps.onChanged();
  }

  /** No plan can judge these now, so a new mail among them shows in the Inbox without one. */
  private withoutPlan(chats: readonly GroupedChat[]): void {
    if (this.deps.store.endWaitForPlan(chats.flatMap(({ rows }) => rows.map(({ id }) => id)))) this.deps.onChanged();
  }

  /**
   * Says of each mail whether the person ever wrote to its sender: in the conversation, in any other one that is held here,
   * or as the mailbox says. Left out where nobody knows.
   */
  private addWhetherYouWrote(chats: readonly GroupedChat[]): void {
    const mails = chats.filter(({ channel }) => normalizeChannelGroup(channel) === 'Email');
    if (mails.length === 0) return;
    const writtenTo = new Set<string>();
    for (const { id } of this.deps.config.workspaces) {
      for (const item of this.deps.store.listCommsInWorkspace(id)) {
        const wrote = item.linkedReply?.answer || (item.direction === 'outbound_draft' ? item.state === 'approved' : item.messages?.some((m) => m.isOperator));
        if (wrote) for (const address of addressesOf(item)) writtenTo.add(address);
      }
    }
    for (const { rows, messages, turnInput } of mails) {
      const said = messages.filter((m) => !m.isOperator).map((m) => m.youWrote);
      // Somebody else may write in the conversation of a client, whose own mail is one of those before.
      const facts = [...said, ...(turnInput.replaced ?? []).map(({ message }) => message.youWrote)];
      if (said.length < messages.length || facts.includes(true) || rows.flatMap(addressesOf).some((address) => writtenTo.has(address))) turnInput.youWroteToThem = true;
      else if (facts.every((one) => one === false)) turnInput.youWroteToThem = false;
    }
  }

  /** Re-checks right before sending that every chat in the batch is still allowed, waiting, and unchanged. */
  private isBatchStillWanted(workspace: string, expected: readonly { chatKey: string; state: string }[]): boolean {
    if (this.stopped || !this.deps.isEnabled()) return false;
    const groups = this.groupWorkspaceChats(workspace);
    for (const { chatKey, state } of expected) {
      const chat = groups.get(chatKey);
      if (!chat) return false;
      if (chat.state !== state) return false;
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
    const cooldown = this.deps.cooldownMs ?? CHAT_COOLDOWN_MS;
    const storedTurns = new Map<string, StoredTurnReading>(
      this.deps.store.listCommsTurns().map((t) => [`${t.workspace}\n${t.chat}`, t])
    );

    const byWorkspace = new Map<string, GroupedChat[]>();
    const workspaces = new Set(
      (this.deps.store.db.prepare("SELECT DISTINCT workspace FROM comms_items WHERE state = 'needs_reply' AND direction = 'inbound'").all() as { workspace: string }[])
        .map((r) => r.workspace)
    );

    for (const workspace of workspaces) {
      const grouped = this.groupWorkspaceChats(workspace);
      const list: GroupedChat[] = [];
      for (const chat of grouped.values()) {
        if (chat.newestAtMs < cutoff) continue;
        const compositeKey = `${workspace}\n${chat.chatKey}`;
        const prev = storedTurns.get(compositeKey) ?? null;
        if (prev && prev.state === chat.state) continue;
        // The person put it back. That holds until somebody else writes again, also when the question to the plan changed.
        if (prev?.undone && chat.newestInboundAtMs <= parseTime(prev.readAt)) continue;
        // The card of a new mail waits for this, and each mail is asked about once.
        if (!force && !chat.rows.some(({ linkedReply }) => linkedReply?.unjudgedUntil)) {
          const last = this.lastAttempted.get(compositeKey);
          if (last !== undefined && now - last < cooldown) continue;
        }
        list.push(chat);
      }
      if (list.length > 0) {
        this.addWhetherYouWrote(list);
        list.sort((a, b) => b.newestAtMs - a.newestAtMs);
        byWorkspace.set(workspace, list);
      }
    }
    return byWorkspace;
  }

  private groupWorkspaceChats(workspace: string): Map<string, GroupedChat> {
    const items = this.deps.store.listCommsInWorkspace(workspace);
    const operatorNames = namesOf(this.deps.config);
    const deniedOwnNames = Object.values(this.deps.config.me?.said ?? {})
      .filter((entry) => entry.mine === false)
      .map((entry) => entry.name);
    const team = this.deps.config.workspaces.find((ws) => ws.id === workspace)?.teamMemberNames ?? [];

    const moved = this.deps.store.listMovedToADay();
    /** The mails whose place a newer one took, by conversation. */
    const replaced = new Map<string, CommsItem[]>();
    const buckets = new Map<string, { rows: CommsItem[]; isGroup: boolean; subject: string | null }>();
    const hiddenChatKeys = new Set<string>();

    for (const item of items) {
      if (!isTurnEligibleRow(item)) {
        if (item.linkedReply && item.direction === 'inbound' && normalizeChannelGroup(item.channel) === 'Email') {
          const { chatKey } = readCommsRow(item);
          replaced.set(chatKey, [...(replaced.get(chatKey) ?? []), item]);
        }
        continue;
      }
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
      // Clear-only: only currently waiting chats (stored `needs_reply`, no pending outgoing reply) are eligible.
      if (!rows.some((r) => r.direction === 'inbound' && r.state === 'needs_reply')) continue;
      if (rows.some((r) => hasPendingOutgoingReply(r))) continue;
      // The person moved this mail to a day. That holds until another one comes in the conversation.
      if (rows.some((r) => r.linkedReply && r.state === 'needs_reply' && normalizeChannelGroup(r.channel) === 'Email' && moved.has(r.id))) continue;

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
      if (firstLook.state !== 'needs_reply') continue;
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

      const toolAuthoritative =
        isWhatsAppMacConversation(newest.conversationKey) ||
        rows.some((r) => Boolean(r.linkedReply));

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
          conversationKey: newest.conversationKey,
          isGroup,
          contact: newest.contact,
          subject,
          messages,
          team,
          operatorNames,
          deniedOwnNames,
          toolAuthoritative,
          newestAtMs,
          replaced: (replaced.get(chatKey) ?? []).flatMap((item) => mergeChatMessages([item]).filter((m) => !m.isOperator)
            .map((message) => ({ message, waited: item.state === 'waiting', hidden: !this.deps.mayRead({ workspace: item.workspace, groupId: item.groupId }) }))),
          firstLookOpenIds,
          firstLookWaits,
          firstLookReason: firstLook.waitReason,
        },
      });
    }
    return result;
  }
}
