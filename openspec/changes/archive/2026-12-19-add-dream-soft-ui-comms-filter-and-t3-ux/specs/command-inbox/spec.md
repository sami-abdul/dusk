## REMOVED Requirements

### Requirement: Nocturne Cool Visual World and Urgency Color Coding
**Reason**: The dark-default Nocturne theme, the Ice light theme, the radial aura, and the Inter and Mona Sans typefaces are replaced by the Dream soft design system.
**Migration**: Covered by the added requirement "Dream Soft Visual System and Urgency Signal Meter". A saved theme choice in `localStorage` is still honoured, and operators with no saved choice now start in the light theme.

## MODIFIED Requirements

### Requirement: Trustworthy Workspace-Scoped Left-Rail Notification Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active workspace filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in workspace; `Workstreams` counts `needs_you` and `failed` streams in workspace; `Comms` counts strictly inbound `needs_reply` items in workspace, meaning a client or team member is waiting for the operator's response, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty connectors and signed-out subscriptions only.

#### Scenario: Switching workspace filters updates Needs you, Workstreams, and Comms badges accurately
- **WHEN** the operator switches the workspace filter from `All` to a single workspace
- **THEN** the `Needs you`, `Workstreams`, and `Comms` rail badges update to match the exact actionable counts for that workspace while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a workspace holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that workspace is hidden

### Requirement: Inline Thread Timeline, Safe Markdown, and Editable Drafts
The decision workspace SHALL render card bodies, thread messages, and comms content as safe formatted Markdown without raw HTML injection, SHALL show the recent timestamped T3 thread inline as chat bubbles with the ask message always expanded and scrolled into view, SHALL allow local editing of extracted outbound drafts before copying, and SHALL expose recent audit entries in an on-demand Activity drawer.

#### Scenario: Operator inspects buried ask context inline
- **WHEN** an operator opens a T3 card whose ask was followed by later agent or webhook turns
- **THEN** Command Inbox displays the recent timestamped operator and agent turns as chat bubbles in thread order with the ask bubble expanded and scrolled into view

#### Scenario: Operator opens a card and reads the ask without extra clicks
- **WHEN** an operator selects an open T3 card whose ask is longer than one screen
- **THEN** the full ask renders in an expanded bubble with its closing `NEEDS YOU` block removed, earlier turns appear above it with senders and times, and no "Expand full message" control or "Ask message / Thread timeline" tab is shown

### Requirement: Multi-Channel Vault Communications with Snapshot Deduplication
The vault communications collector SHALL ingest recent WhatsApp, Missive, Email (Zoho Mail and Gmail), and Call summary files from the configured vault meetings directory, SHALL identify each item by conversation (one WhatsApp chat across daily logs, one Missive conversation across dated snapshots, one email thread per feed and normalized subject) so only the newest snapshot appears per conversation, SHALL prune stored rows superseded by that identity, SHALL strip HTML tags and quoted reply chains from email bodies, SHALL extract summary sections without raw transcript walls from call recordings, and SHALL skip internal draft files, GitHub rollups, and audio metadata notes.

#### Scenario: Hourly Missive snapshots collapse to one fresh item
- **WHEN** multiple hourly Missive snapshot files exist for the same date and conversation
- **THEN** only the newest snapshot is stored and displayed under `Comms`
- **AND** superseded hourly snapshot rows from earlier syncs are pruned

#### Scenario: One conversation snapshotted on two days stays one row
- **WHEN** the same WhatsApp chat, Missive conversation, or email thread has files dated on two different days
- **THEN** `collectVaultComms` returns one item for it built from the newest file
- **AND** a stored row from the older day is pruned on the next sync

#### Scenario: Operator filters communications by channel and keyword
- **WHEN** an operator types a query or selects a channel filter (`WhatsApp`, `Missive`, `Email`, `Calls`) in `CommsView`
- **THEN** the communications list filters live with accurate channel counts while preserving pending outbound draft confirmation gates

### Requirement: Structured Comms History and Full-Table Actionable Counts
Vault communications ingestion SHALL preserve up to 40 structured per-message turns (`id`, `sender`, `isOperator`, `sentAt`, `text`) in `CommsItem.messages`, `DashboardSnapshot.counts` SHALL report full-table actionable comms counts per workspace alongside `healthIssues`, where actionable means `direction = 'inbound'` and `state = 'needs_reply'`, and the snapshot SHALL include every counted comms row so the default Comms list can show exactly what the badge counts.

#### Scenario: WhatsApp and Missive logs retain per-sender bubble history
- **WHEN** `collectVaultComms` reads a multi-turn WhatsApp or Missive log
- **THEN** the resulting `CommsItem.messages` contains individual sender-attributed turns with operator flags and timestamps

#### Scenario: Badge count equals the default Comms list
- **WHEN** the store holds more comms rows than the snapshot's recent-row cap, including older inbound `needs_reply` rows
- **THEN** every inbound `needs_reply` row is present in `DashboardSnapshot.comms` and their number per workspace equals `counts.commsActionableByWorkspace`

### Requirement: Code-Split Frontend Bundles and Headless UI Smoke Tests
The web production build SHALL split vendor chunks and lazy-load secondary views, dialogs, and heavy artifact renderers so no emitted JavaScript chunk exceeds 500 kB, and the repository SHALL include a repeatable headless browser smoke test (`pnpm test:ui`) verifying core desktop and mobile flows against synthetic in-memory fixtures with zero console or page errors.

#### Scenario: Automated UI smoke test validates core views and mobile navigation
- **WHEN** `pnpm test:ui` runs against the built frontend and an isolated in-memory server
- **THEN** headless Chrome verifies the light default theme and dark toggle, Inbox tab persistence, workspace filtering with the strict Comms badge, the always-expanded ask and always-visible composer, per-decision sending through `POST /api/cards/:id/decide`, rich tables, CSV, image lightbox and sandboxed HTML preview, Comms chat bubbles, Activity drawer, Command Palette, Workstreams and the New Workstream modal, Health, batch select with Undo, the shortcuts guide, and mobile `390x844` drill-in with zero horizontal overflow and zero console or page errors

### Requirement: Persisted Sync Metadata, Normalized Comms Channels, Shortcuts Guide, and PWA Icons
The backend SHALL persist the last completed sync timestamp across restarts and normalize comms channel labels consistently (`Email`, `WhatsApp`, `Missive`, `Calls`), while the frontend SHALL render formatted inline markdown in queue previews, provide a `?` keyboard shortcuts guide and `1-4` view navigation that yields the digit keys to the decision list while the open card has two or more pending decisions, and ship installable PWA icons with theme-synchronized `theme-color` metadata.

#### Scenario: Operator opens keyboard shortcuts guide and switches views cleanly
- **WHEN** the operator presses `?` outside text inputs
- **THEN** Command Inbox opens the keyboard shortcuts guide listing navigation, triage, decision, composer, voice, and view-switching shortcuts, and closes cleanly on Escape

## ADDED Requirements

### Requirement: Dream Soft Visual System and Urgency Signal Meter
Command Inbox SHALL default to the Soft Light theme (`--canvas #F7F5F0`, `theme-color #F7F5F0`) and offer the Soft Velvet Charcoal dark theme (`--canvas #1A1C1F`, `theme-color #1A1C1F`) while honoring `?theme=` and a saved choice, SHALL self-host Geist Variable and Geist Mono Variable with no external font request, SHALL lay the app out as an inset shell with a fog sidebar (Search `⌘K`, 30px navigation rows, right-aligned rolling counters) around one rounded workspace container, and SHALL mark every open inbox card with a 4-bar signal meter (Urgent 4 bars in vermilion-coral with an `Urgent` badge, High or due soon 3 bars in amber, Normal 2 bars in slate-indigo, Low 1 bar in muted gray) while every text and pill color pair passes WCAG AA 4.5:1 in both themes and motion respects `prefers-reduced-motion`.

#### Scenario: Operator opens Command Inbox with no saved theme
- **WHEN** Command Inbox loads with no saved theme preference and open cards contain an urgent ask and a card due in 2 hours
- **THEN** the root element has no `.dark` class and `theme-color` is `#F7F5F0`, the urgent card shows a 4-bar meter and an `Urgent` badge, and the due-soon card shows a 3-bar amber meter with a countdown chip under the `Due` section

#### Scenario: Operator switches to the dark theme
- **WHEN** the operator activates the theme toggle
- **THEN** the root element gains `.dark`, `theme-color` becomes `#1A1C1F`, and the choice persists across reloads

#### Scenario: Token contrast is enforced by a test
- **WHEN** `pnpm test` runs
- **THEN** the contrast test reads both theme token blocks from `web/src/index.css` and fails if any registered text or pill pair is below 4.5:1

### Requirement: Fluid and Liquid Glass Component Composition
The web client SHALL build its composer, message scroller, chat entrance motion, code blocks, tables, badges, buttons, tabs, tooltips, menus, banners, and confirmations from the `@fluid` registry components installed under `web/src/components/ui/`, SHALL keep those files and every file under `web/src/components/liquid-glass/` unmodified, SHALL take motion timings from `@/lib/springs`, and SHALL NOT fetch executable code from a third-party origin at runtime.

#### Scenario: A PDF attachment does not reach a public CDN
- **WHEN** the operator attaches a PDF in the composer
- **THEN** the attachment shows a document tile, uploads through `POST /api/uploads`, and the browser makes no request to an origin other than the Command Inbox server

### Requirement: Human-Waiting Comms Attention Filter
The vault communications collector SHALL mark an inbound item `needs_reply` only when a person is waiting for the operator, and SHALL mark it `waiting` with a stored reason when the last message is the operator's (`operator_replied`), when the sender or content is automated (`automated`: `noreply`, `no-reply`, `donotreply`, `mailer-daemon`, `postmaster`, notification, alert, billing, receipt, update, and newsletter mailboxes, known notification services, one-time codes, security and sign-in alerts, digests, calendar notices, and email or Missive bodies containing `unsubscribe`, `manage preferences`, `do not reply`, or `view in browser`), when every inbound message since the operator's last message is a short closing acknowledgment without a question (`acknowledged`), or when the item is a call summary (`call`). The server count, the web fallback count, and the default `Waiting on you` tab SHALL use the same rule: `direction = 'inbound'` and `state = 'needs_reply'`.

#### Scenario: Real client message raises the badge
- **WHEN** a client's last WhatsApp message is "Looks good, can we launch Monday?" and the operator has not replied
- **THEN** the item is `inbound` and `needs_reply` and the Comms badge for its workspace counts it once

#### Scenario: Team member comment raises the badge
- **WHEN** the newest entry in a Missive conversation is an internal comment from a teammate asking the operator a question
- **THEN** the item is `inbound` and `needs_reply`

#### Scenario: Automated mail never raises the badge
- **WHEN** an email arrives from `noreply@service.example`, from `billing@vendor.example`, with a one-time code subject, or with an `unsubscribe` footer
- **THEN** the item is stored as `waiting` with reason `automated` and the Comms badge does not count it

#### Scenario: Closing acknowledgment never raises the badge
- **WHEN** the operator's last message is followed only by "ok thanks 👍" from the contact
- **THEN** the item is stored as `waiting` with reason `acknowledged`

#### Scenario: A question before the thanks still needs a reply
- **WHEN** the operator's last message is followed by "Can you also add the export?" and then "thanks"
- **THEN** the item stays `needs_reply`

#### Scenario: Calls and operator-last conversations never raise the badge
- **WHEN** an item is a call summary, or the operator sent the last message
- **THEN** the item is `waiting` and is not counted

#### Scenario: Default Comms tab matches the badge
- **WHEN** the operator opens Comms
- **THEN** the `Waiting on you` tab is selected and lists exactly the items the Comms rail badge counts for the active workspace filter

### Requirement: Three-Row Decision Canvas with Always-Expanded Ask
The Inbox detail SHALL be a non-overlapping column of a 48px header carrying the `Done`, `Snooze`, `Priority`, and `Hide` action group, a scrolling thread, and a docked decision matrix and composer, SHALL render the ask message identified by `card.askMessageId` (falling back to the ask timestamp, then to the card body) fully expanded at column width with a soft urgency border, and SHALL NOT use a floating action dock, an "Ask message / Thread timeline" tab pair, an "Expand full message" control, or a hidden "Write reply" button.

#### Scenario: Composer is visible without a click
- **WHEN** the operator selects an open card
- **THEN** the composer is rendered below the thread without being focused, `J` and `K` still move between cards, and `R` or `/` focuses the composer

#### Scenario: Thread cannot be read
- **WHEN** the T3 thread messages request fails for the selected card
- **THEN** the card body renders as the expanded ask and the decision matrix and composer stay usable

### Requirement: Per-Decision Matrix with Persisted Drafts
For an open card with decision items the Inbox SHALL show one row per item with the exact ask and the exact proposed default (`Agent will: ...`, `Agent will, once you approve: ...` for an irreversible default, or `No default. Agent waits.`), SHALL offer per row only the choices the server accepts (`Use default` or `Approve`, `Override` with inline text, `Hold`, and `Done on my side` on `auth_grant` cards), SHALL offer `Take all defaults` only when every pending item is reversible with a default and `Use N safe defaults` on mixed cards without sending, SHALL keep the draft in `sessionStorage` under `ci.draft.<cardId>`, SHALL preview the exact outgoing reply, and SHALL send through `POST /api/cards/:id/decide` with `expectedAskMessageId` on every call and `expectedDefaultAction` on every `default` and `approve` choice.

#### Scenario: Mixed card sends one default and one override
- **WHEN** a card has item 1 with a reversible default and item 2 with no default, and the operator chooses `Use default` on item 1 and types an override on item 2
- **THEN** one `POST /api/cards/:id/decide` request carries `{ index: 0, choice: "default", expectedDefaultAction }` and `{ index: 1, choice: "override", overrideText }` with `expectedAskMessageId`

#### Scenario: Irreversible default needs explicit approval
- **WHEN** an item has a default that cannot be undone
- **THEN** the row offers `Approve` instead of `Use default`, the bulk `Take all defaults` control is not shown, and `Use N safe defaults` leaves that row unselected

#### Scenario: Draft survives leaving the card
- **WHEN** the operator selects choices on a card, opens another card, and returns
- **THEN** the earlier choices, override text, and note are restored from `sessionStorage`

#### Scenario: Keyboard triage on a multi-decision card
- **WHEN** an open card has two or more pending decisions and focus is outside text fields
- **THEN** `1`-`9` focus a row, `D`, `O`, and `H` set the focused row, `⇧D` selects every safe default without sending, and `⌘↵` sends

### Requirement: T3-Style Prompt Composer
The reply composer SHALL be built on `@fluid/input-message`, SHALL send on `Enter` with an IME composition guard, add a line on `Shift+Enter`, send on `⌘↵` or `Ctrl+↵` from any field of the card, and recall earlier replies on `↑`, SHALL accept files by picker, drag and drop, and clipboard paste and upload them through `POST /api/uploads` with thumbnails and remove controls while blocking send during an upload, SHALL offer click-to-record voice with a live level meter, elapsed time, and cancel plus hold-`Space` push-to-talk that inserts the transcript at the caret without sending, SHALL apply a model change through `POST /api/threads/:threadId/configure` with Undo and carry a lane change in the reply's `lane` field, and SHALL on a dispatch timeout check the thread for the sent text before offering a retry.

#### Scenario: Pasted screenshot is attached and sent
- **WHEN** the operator pastes an image into the composer and presses `Enter` after the upload finishes
- **THEN** the reply request carries the uploaded file path in `attachments` and the tile is cleared after a successful send

#### Scenario: Send waits for uploads
- **WHEN** an upload is still in flight and the operator presses `Enter`
- **THEN** no reply request is made and the composer states that an upload is still running

#### Scenario: Dispatch timeout is verified before retry
- **WHEN** a reply request returns HTTP `504`
- **THEN** the draft is kept, the thread is refetched, and the composer reports the reply as sent if the text is found or offers `Check again` and `Retry` if it is not

#### Scenario: Outbound draft keeps the human confirm gate
- **WHEN** the selected card is an `outbound_draft`
- **THEN** a `Copy for <channel>` control and a slide-to-confirm control sit above the composer and nothing is transmitted to the external contact by Command Inbox

### Requirement: Rich Artifact Rendering
Card, thread, and comms content SHALL render through `react-markdown` with GitHub-flavored Markdown and without raw HTML passthrough: tables in `@fluid/table` with a sticky header, right-aligned numeric columns, horizontal scroll, and copy as CSV or Markdown; fenced `csv` and `tsv` blocks and local `.csv` and `.tsv` paths in a lazily loaded table with search, sort, paging, a raw view, copy, and download; Markdown images and local image paths as image cards served by `/api/media` with a lightbox supporting zoom, pan, `←`, `→`, `0`, `1`, and `Esc`; code in `@fluid/code-block` with a language label, copy, a height cap, and tinted diff lines; and HTML in `Code / Preview` tabs where the preview is an `<iframe sandbox="">` with scripts off by default, an explicit `Run scripts` switch that adds a `connect-src 'none'` policy, and `390 / 768 / Full` widths. Remote images SHALL load only after the operator clicks them.

#### Scenario: Agent sends a table, a CSV block, a screenshot path, and an HTML mockup
- **WHEN** an ask contains a GFM table, a fenced `csv` block, an absolute path to a PNG under an allowed media root, and a fenced `html` block
- **THEN** the ask shows a formatted table, a sortable CSV table, an image card that opens a lightbox and closes on `Esc`, and an HTML preview frame whose `sandbox` attribute is empty

#### Scenario: Raw HTML in a message is not executed
- **WHEN** a message contains `<script>` or an inline event handler outside a code fence
- **THEN** the markup is not inserted into the page as HTML and no script runs

### Requirement: Chat Bubble Threads for Inbox and Comms
Thread and comms history SHALL render through one shared `ChatThread`: agent or contact messages on the left with an avatar, operator messages on the right with a delivery mark, consecutive messages from one sender within five minutes grouped with tightened corner radii, sticky PKT date pills (`Today`, `Yesterday`, or a day and month), history longer than 14 lines clamped behind `Show more`, truncated messages fetched in full on demand, and the ask never clamped. `CommsView` SHALL render `CommsItem.messages` this way and SHALL show a pending outbound draft as a right-aligned dashed `Draft, not sent` bubble with inline editing and the copy and slide-to-confirm gate.

#### Scenario: Comms conversation shows who said what
- **WHEN** the operator opens a WhatsApp conversation with messages from the contact and the operator on two days
- **THEN** contact messages sit on the left, operator messages on the right, and a date pill separates the two days

#### Scenario: Pending draft is visibly unsent
- **WHEN** a conversation has a `pending_review` outbound draft
- **THEN** the draft appears as a dashed right-aligned bubble labelled `Draft, not sent` with the copy and slide-to-confirm controls and is never transmitted automatically
