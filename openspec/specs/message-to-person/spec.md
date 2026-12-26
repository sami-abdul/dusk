# message-to-person Specification

## Purpose
How a card opens the right conversation and shares one draft with Comms.

## Requirements

### Requirement: Open The Chat Finds The Right Conversation
When a card item's reading brings a message to a person (`what === 'message'`), the server SHALL populate `commsId` with the matching non-archived Comms chat conversation (`kind === 'chat'`) when Comms unambiguously knows that recipient and channel, and `null` otherwise. Matching SHALL prefer the card's group, then its workspace, and SHALL match by exact email address, full name, or a single unambiguous person whose name or given name matches `to`. When `via` names a channel, only a conversation on that channel SHALL match.

#### Scenario: Unambiguous recipient and matching channel
- **WHEN** a card item brings a message to "Nora" via "WhatsApp" and Comms has one non-archived WhatsApp chat with "Nora Stein" in that workspace
- **THEN** the snapshot card carries that conversation's ID in `commsId`

#### Scenario: Ambiguous first name
- **WHEN** a card item brings a message to "Nora" without a distinguishing channel and Comms has chats with both "Nora Stein" and "Nora Ali" in that workspace
- **THEN** `commsId` is `null`

#### Scenario: Recipient known only on another channel
- **WHEN** a card item brings a message to "Nora Stein" via "WhatsApp" and Comms only has an Email thread with "Nora Stein"
- **THEN** `commsId` is `null`

#### Scenario: Archived chat only
- **WHEN** the only Comms chat for the recipient is archived
- **THEN** `commsId` is `null`

### Requirement: One Shared Draft Between Card And Comms
A plan-read message to a person SHALL be represented as the same `outbound_draft` in Comms, once, without adding any word rule that looks for drafts. If an `outbound_draft` already exists in Comms for the same thread, message, compatible recipient, compatible channel (when `via` is named), and text, `Brought.draftId` SHALL point to it and no second draft SHALL be created. Otherwise the server SHALL file one deterministic `draft_read_` `outbound_draft` row in Comms while the card item waits, keep it across `DRAFT_BLOCK` retirement passes, verify it against its source message text (including Markdown quote blocks) on confirmation, and archive it once its card closes, its item is answered, or a newer reading replaces it. Closing a non-draft card (such as a failed run) SHALL NOT archive unrelated formatted drafts on the thread.

#### Scenario: Structured draft already exists in Comms
- **WHEN** a thread message has a `**Draft for Nora, WhatsApp**` block already filed as an `outbound_draft` and the plan's reading brings that same message
- **THEN** `Brought.draftId` equals the existing draft's ID and Comms holds one draft row

#### Scenario: Quote-block text without a structured draft header
- **WHEN** a card item brings a message cut from a quote block in an earlier thread message with no `**Draft for**` header
- **THEN** Comms holds one `draft_read_` `outbound_draft` row, `Brought.draftId` points to it, and confirming that draft in Comms passes the source-message check

### Requirement: Confirming In Either Place Settles Both
Confirming that a message went out from either the card or Comms SHALL settle the same draft in both places without sending any message to the recipient itself.

#### Scenario: Sent from the card
- **WHEN** the person answers a card item via `/api/cards/:id/decide` with an `offered` answer marked `sent: true`
- **THEN** the linked Comms `outbound_draft` (`draftId`) moves to `approved`

#### Scenario: Confirmed in Comms on a multi-item card
- **WHEN** the person confirms (`approved_sent`) the linked `outbound_draft` in Comms while another question on the same card still waits
- **THEN** the message item on the card is marked answered and the card stays open for the remaining question

#### Scenario: Confirmed in Comms on a single-item card
- **WHEN** the person confirms (`approved_sent`) the linked `outbound_draft` in Comms and no other item on the card waits
- **THEN** the card closes as done

### Requirement: Shown Once On The Card And In Comms
An open card whose reading brings a message with a linked `draftId` SHALL keep that draft out of the Comms Drafts tab (as `inNeedsYou`, while keeping it in the person's conversation) and SHALL NOT render a duplicate draft editor or `CardDrafts` box alongside `DecisionPanel` for that same draft.

#### Scenario: Open card with a linked message draft
- **WHEN** an open card carries an unanswered item with a brought message linked to `draftId`
- **THEN** `draftsInNeedsYou` contains that `draftId` and `draftsOfCard` omits it
