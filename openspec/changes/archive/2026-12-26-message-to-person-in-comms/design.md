## Context

`packages/shared/src/contracts/asks.ts` defines `Brought` with optional `draftId?: string | null` and `commsId?: string | null`, and `OfferedAnswer.sent?: true`. The card UI renders `BroughtBox` with Copy, "Open the chat" (when `commsId` is set), "Change the text", and the `sent: true` answer button. Comms already stores agent-written drafts as `outbound_draft` rows in `comms_items`.

## Goals / Non-Goals

- Goals:
  - Populate `Brought.commsId` deterministically from Comms people without false positives on ambiguous first names or wrong channels.
  - Represent every plan-read message to a person as the same `outbound_draft` row in Comms, deduplicated with existing `DRAFT_BLOCK` drafts.
  - Keep card `"I sent it"` (`sent: true`), Comms confirm/archive, and manual card close/reopen in sync across single-item and multi-item cards.
  - Keep `buildSnapshot` strictly read-only: enrichment runs on snapshot copies while DB draft sync runs during sync/card updates.
- Non-Goals:
  - No new regex or word rule looking for drafts in thread text.
  - No automatic sending of messages to people by Dusk.
  - No change to the Comms slide-to-confirm interaction for agent-written words.

## Decisions

- **Read-only enrichment in `buildSnapshot`, write-time draft sync in `sync`:** `GET /api/snapshot` enriches `card.items[].reading.brings` with `commsId` and `draftId` without mutating SQLite. A separate `syncBroughtDrafts` reconciler creates/retires `draft_read_<hash>` rows when cards are synced or updated, and can also be called directly whenever an ask reading lands on a card.
- **Deterministic `draft_read_` prefix:** Plan-read drafts that do not match an existing `DRAFT_BLOCK` draft (matching thread, text, compatible contact, and compatible channel when `via` is given) use `draft_read_` + 20 hex chars of SHA-1 over `(threadId, askMessageId, messageId, normalized to, normalized via, normalized text)`. `retireSupersededThreadDrafts` skips `draft_read_` rows so `DRAFT_BLOCK` passes never wipe out active plan-read drafts; `syncBroughtDrafts` retires orphaned `draft_read_` rows once their card closes, their item is answered, or a newer reading replaces them (respecting `isDraftHeld`). Non-draft cards (`failed_run`, `decision`, etc.) only hold or move drafts explicitly linked by an unanswered brought message, never arbitrary metadata draft IDs.
- **Edited sent text (`sentText`):** When the operator edits a message before confirming "I sent it" on the card (`overrideText`), the approved Comms draft keeps its original `fullText` and records the sent wording in `sentText`, which Comms displays for approved drafts.
- **Channel matching for `"Open the chat"`:** Only non-archived `kind === 'chat'` conversations qualify so clicking "Open the chat" always opens a live conversation cleanly in Comms. When `via` names a channel, only a chat on that channel (or matching `normalizeChannelGroup` when not `'Other'`) matches; when `via` is null, the person's newest non-archived chat is chosen.
- **Ambiguity safety:** Exact email address or full name (two or more words, folded) matches first; a single-word name matches only when exactly one person in the card's group (or workspace fallback) has that name or given name (or when `via` narrows multiple candidates to one). Otherwise `commsId` is `null`.
- **`holdsDraft` for `draft_read_` drafts:** Because plan-read drafts may come from quote blocks or prose rather than `**Draft for ...**`, `holdsDraft` accepts a `draft_read_` draft when the source message text (stripping leading `>` quote prefixes and normalizing whitespace) still contains the draft's text verbatim.
