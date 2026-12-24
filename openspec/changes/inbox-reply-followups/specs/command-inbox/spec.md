## MODIFIED Requirements

### Requirement: Per-Decision Matrix with Persisted Drafts
For an open card with decision items the Inbox SHALL show one row per item with the exact ask and the exact proposed default (`Agent will: ...`, `Agent will, once you approve: ...` for an irreversible default, `Default: ...` with the agent's own words for one that names no step, such as `wait`, or `The agent waits for your answer.` without a default), SHALL offer `Approve default` first on every row whose text gives a default, also when the default is to wait, SHALL offer per row only the choices the server accepts (`Approve default`, `Approve`, `Override` with inline text, `Hold`, and `Done on my side` on `auth_grant` cards), SHALL offer `Approve all defaults` only when every pending item has a default that can be undone or by which nothing happens, and `Use N safe defaults` on mixed cards without sending, SHALL keep the draft with the card's reply box in the browser, one copy for every open window, SHALL preview the exact outgoing reply, and SHALL send through `POST /api/cards/:id/decide` with `expectedAskMessageId` on every call and `expectedDefaultAction` on every `default` and `approve` choice.

#### Scenario: Mixed card sends one default and one override
- **WHEN** a card has item 1 with a reversible default and item 2 with no default, and the operator chooses `Approve default` on item 1 and types an override on item 2
- **THEN** one `POST /api/cards/:id/decide` request carries `{ index: 0, choice: "default", expectedDefaultAction }` and `{ index: 1, choice: "override", overrideText }` with `expectedAskMessageId`

#### Scenario: Irreversible default needs explicit approval
- **WHEN** an item has a default that cannot be undone
- **THEN** the row says `Agent will, once you approve: ...`, the bulk `Approve all defaults` control is not shown, and `Use N safe defaults` leaves that row unselected

#### Scenario: Draft survives leaving the card
- **WHEN** the operator selects choices on a card, opens another card, and returns
- **THEN** the earlier choices, override text, and note are restored

#### Scenario: Keyboard triage on a multi-decision card
- **WHEN** an open card has two or more pending decisions and focus is outside text fields
- **THEN** `1`-`9` focus a row, `D`, `O`, and `H` set the focused row, `⇧D` selects every safe default without sending, and `⌘↵` sends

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
