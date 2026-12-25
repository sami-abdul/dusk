# Change: Message To A Person Shared Between Cards And Comms

## Why

When the picked plan reads a message to a person from an agent's thread (`Brought` with `what: 'message'` in `packages/shared/src/contracts/asks.ts`), the card needs two things from Comms:

1. Which conversation in Comms belongs to the recipient (`commsId`), so "Open the chat" opens the right chat and never guesses when a name is ambiguous.
2. One shared draft in Comms (`draftId`), reused when a structured `**Draft for ...**` block already exists or filed once as an `outbound_draft` when the text stood in a quote block or earlier message, so confirming in either Needs You or Comms settles the same draft once and never shows two boxes for it.

No new word rule is added to look for drafts: only the plan's reading produces these links. Dusk sends nothing to people by itself, and the slide for what Dusk itself sends stays as it is.

## What Changes

- **Comms conversation matching (`commsId`):** Pure server matcher resolving `Brought.to` and `Brought.via` against Comms people in the card's group/workspace, returning an open/waiting chat `itemId` only when unambiguous and matching the named channel.
- **Shared Comms draft (`draftId`):** Reuses an existing `outbound_draft` in the same thread when present; otherwise upserts one deterministic `draft_read_<hash>` `outbound_draft` row in `comms_items` and retires it once its card closes, its item is answered, or a newer reading no longer brings it.
- **Bidirectional confirm/archive sync:** Pressing an `offered` answer with `sent: true` on `/api/cards/:id/decide` marks the linked Comms draft `approved`. Confirming (`approved_sent`) or archiving (`archive`) that draft in Comms validates its source message (including quote-block text for `draft_read_` drafts) and settles the matching item on any open/snoozed card.
- **Single display on the page:** `draftsInNeedsYou` includes linked read-draft IDs from open cards, `draftsOfCard` excludes drafts already shown in `reading.brings`, and `CardDetail` skips legacy draft UI when the reading already shows that message.

## Impact

- Affected specs: `message-to-person` (new capability spec).
- Affected code:
  - `server/src/comms/message-for-person.ts` (new pure matcher + draft sync/enrichment helpers)
  - `server/src/collectors/thread-drafts.ts` (`holdsDraft` check for `draft_read_` drafts)
  - `server/src/db.ts` (retire guard for `draft_read_` drafts, `moveDraftsWithCards` and `settleBroughtDraftOnCards`)
  - `server/src/sync.ts` (sync read drafts and attach `commsId`/`draftId` onto snapshot cards)
  - `server/src/index.ts` (approve linked Comms draft on `/decide` with `sent: true`; settle card items on `/comms/:id/confirm`)
  - `web/src/lib/comms-people.ts`, `web/src/components/inbox/CardDetail.tsx`, `web/src/components/inbox/card-actions.ts` (deduplicate Comms Drafts tab and card display)
