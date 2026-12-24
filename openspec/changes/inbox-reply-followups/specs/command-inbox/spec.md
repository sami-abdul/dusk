## MODIFIED Requirements

### Requirement: Per-Decision Matrix with Persisted Drafts
For an open card with decision items the Inbox SHALL show one row per item with the exact ask and the exact proposed default (`Agent will: ...`, `Agent will, once you approve: ...` for an irreversible default, `The default is: ...` or `Once you approve: ...` for one that only answers the question, or, without a default to take, `The agent waits for your answer` with the reason it gave, or `If you do not answer: ...` with its own words). It SHALL offer per row only the choices the server accepts: `Take default`, or `Approve` when the default cannot be undone or the agent waits for a yes, or `I did it` when the item is a step of the person, and none of these when only words answer it; `Something else` beside a default and else `Answer`, both with inline text; and `Not now`. `Take default` on the only open item SHALL send at one press. The Inbox SHALL offer `Take all defaults` only when several items are open, each is reversible with a default and no row holds words of the operator, and `Use N safe defaults` on mixed cards without sending. It SHALL keep the draft with the card's reply box in the browser, one copy for every open window, SHALL show the words that go out before they do, and SHALL send through `POST /api/cards/:id/decide` with `expectedAskMessageId` on every call and `expectedDefaultAction` on every `default` and `approve` choice.

#### Scenario: Mixed card sends one default and one override
- **WHEN** a card has item 1 with a reversible default and item 2 with no default, and the operator chooses `Take default` on item 1 and types an answer on item 2
- **THEN** one `POST /api/cards/:id/decide` request carries `{ index: 0, choice: "default", expectedDefaultAction }` and `{ index: 1, choice: "override", overrideText }` with `expectedAskMessageId`

#### Scenario: The default of the only open item
- **WHEN** one item is open, its default can be undone, and the operator presses `Take default`
- **THEN** the answer goes out at that press, and the button says `Sent` once it is out
- **AND** when it did not go out the button says `Not sent`, and the next press sends the same message again, or a new one in its place when the item was answered elsewhere since

#### Scenario: The default behind a message that was not sent
- **WHEN** an earlier message of the card was not sent and the operator presses `Take default`
- **THEN** the button says `Waiting`, a notice says that the earlier message has to be sent or removed first, and the default goes out once after it

#### Scenario: Something was added after the default was not sent
- **WHEN** `Take default` did not go out, the operator writes a note, attaches a file or picks a lane, and presses it again
- **THEN** nothing goes out, the note, the files and the lane stay in the box, and a notice points to `Edit` on the earlier message, which brings both together

#### Scenario: Irreversible default needs explicit approval
- **WHEN** an item has a default that cannot be undone
- **THEN** the row offers `Approve` instead of `Take default`, the bulk `Take all defaults` control is not shown, and `Use N safe defaults` leaves that row unselected

#### Scenario: A step of the operator
- **WHEN** an agent asks the operator to sign in somewhere
- **THEN** the row offers `I did it`, `Answer` and `Not now`, and nothing to approve
- **AND** the agent reads `I did it.`, or `1. Done.` for one of several steps, which no other server takes for all of them

#### Scenario: Draft survives leaving the card
- **WHEN** the operator selects choices on a card, opens another card, and returns
- **THEN** the earlier choices, the typed answers and the note are restored

#### Scenario: Keyboard triage on a multi-decision card
- **WHEN** an open card has two or more pending decisions and focus is outside text fields
- **THEN** `1`-`9` focus a row, `D` chooses its first answer, and nothing where only words answer it, `O` opens the field for an answer, `H` chooses `Not now`, `⇧D` selects every safe default, and only `⌘↵` sends

### Requirement: T3-Style Prompt Composer
The reply composer SHALL be built on `@fluid/input-message`, SHALL send on `Enter` with an IME composition guard, add a line on `Shift+Enter`, send on `⌘↵` or `Ctrl+↵` from any field of the card, and recall earlier replies on `↑`, SHALL accept files by picker, drag and drop, and clipboard paste and upload them through `POST /api/uploads` with thumbnails and remove controls while blocking send during an upload, SHALL offer click-to-record voice with a live level meter, elapsed time, and cancel plus hold-`Space` push-to-talk that inserts the transcript at the caret without sending, SHALL apply a model change through `POST /api/threads/:threadId/configure` with Undo and carry a lane change in the reply's `lane` field, and SHALL treat a send without an answer as `inbox-replies` says: the message keeps its ID and is sent again on its own.

#### Scenario: Pasted screenshot is attached and sent
- **WHEN** the operator pastes an image into the composer and presses `Enter` after the upload finishes
- **THEN** the reply request carries the uploaded file path in `attachments` and the tile is cleared after a successful send

#### Scenario: Send waits for uploads
- **WHEN** an upload is still in flight and the operator presses `Enter`
- **THEN** no reply request is made and the composer states that an upload is still running

#### Scenario: Dispatch timeout is verified before retry
- **WHEN** a reply request returns HTTP `504` or gets no answer
- **THEN** the message stays under the conversation and says that T3 has not answered yet, and each retry first looks for its ID in the thread and sends only when it is not there

#### Scenario: Outbound draft keeps the human confirm gate
- **WHEN** the selected card is an `outbound_draft`
- **THEN** a `Copy for <channel>` control and a slide-to-confirm control sit above the composer and nothing is transmitted to the external contact by Command Inbox

### Requirement: Persistent Optimistic Chat Queue and Composer Edge Banners
The inbox detail workspace SHALL append outgoing chat replies optimistically with explicit delivery states (waiting, sending, sent, not sent), SHALL keep them across card switches, reloads and windows with live status badges in the queue list, SHALL poll active threads after sends for fresh assistant turns, SHALL surface explicit banners above the composer when offline, disconnected, usage-limited, or signed out, and SHALL send a message without an answer again on its own with the same ID, so a replay never posts twice.

#### Scenario: Switching cards preserves in-flight delivery and failure status
- **WHEN** the operator sends a message on Card A and immediately switches to Card B while dispatch is still in flight or fails
- **THEN** Card A's queue row displays a live `Sending` or `Send failed` badge and returning to Card A shows the message with its live status and, once it stopped, `Send again`, `Edit` and `Remove`

#### Scenario: Follow-up question keeps unresolved sign-in or decision card open
- **WHEN** the operator sends a follow-up question or clarification on an open `auth_grant`, `outbound_draft`, or multi-decision card
- **THEN** the message dispatches to the T3 thread with `markDone: false` and the card stays open until resolved
