## MODIFIED Requirements

### Requirement: Atomic Batch Card Triage with Undo
The Inbox SHALL support selecting multiple visible cards and applying local status transitions (`done`, `snoozed`, `hidden`, `open`) in a single atomic transaction without dispatching external messages or T3 replies, returning previous card states so the operator can undo the entire batch in one click. The confirmation SHALL start with the number of cards, such as "2 cards marked done".

#### Scenario: Operator batch-completes selected cards and restores them via Undo
- **WHEN** the operator selects multiple open cards in `InboxView`, marks them done, and clicks Undo on the confirmation toast
- **THEN** `POST /api/cards/batch-status` updates all selected cards transactionally, records a single audit entry, and `POST /api/cards/batch-restore` restores every card to its exact prior status and snooze timestamp

### Requirement: Persisted Sync Metadata, Normalized Comms Channels, Shortcuts Guide, and PWA Icons
The backend SHALL persist the last completed sync timestamp across restarts and normalize comms channel labels consistently (`Email`, `WhatsApp`, `Missive`, `Calls`), while the frontend SHALL render formatted inline markdown in queue previews, provide a `?` keyboard shortcuts guide that lists every key the app binds in the words used on the screen, except those that do nothing on the open card, and `1-5` view navigation that yields the digit keys to the decision list while the open card has two or more pending decisions, and ship installable PWA icons with theme-synchronized `theme-color` metadata.

#### Scenario: Operator opens keyboard shortcuts guide and switches views cleanly
- **WHEN** the operator presses `?` outside text inputs
- **THEN** Command Inbox opens the keyboard shortcuts guide listing navigation, triage, decision, composer, voice, and view-switching shortcuts, and closes cleanly on Escape

### Requirement: Urgent, Due, and Elapsed Queue Ordering
Open cards SHALL preserve first-seen ask time and display a deadline or Now. A card without a deadline SHALL show none. Needs You SHALL sort by earliest deadline, followed by immediate and urgent undated requests, then other requests by priority and longest wait. Urgent cards SHALL retain their visual styling.

#### Scenario: Urgent and soonest-due open cards surface ahead of undated asks
- **WHEN** a normal card has a deadline and three undated cards include one urgent ask
- **THEN** the dated card comes first, followed by the urgent ask and then the other asks in priority and wait order

#### Scenario: Competing times
- **WHEN** an ask and its default mention a start time and an explicit deadline
- **THEN** the deadline controls ordering and the badge uses the deadline clock's zone and applicable day

### Requirement: Dream Soft Visual System and Urgency Signal Meter
Command Inbox SHALL default to the Soft Light theme (`--canvas #F7F5F0`, `theme-color #F7F5F0`) and offer the Soft Velvet Charcoal dark theme (`--canvas #1A1C1F`, `theme-color #1A1C1F`) while honoring `?theme=` and a saved choice, SHALL self-host Geist Variable and Geist Mono Variable with no external font request, SHALL lay the app out as an inset shell with a fog sidebar (Search `⌘K`, 30px navigation rows, right-aligned rolling counters) around one rounded workspace container, and SHALL mark every open inbox card with a 4-bar signal meter (Urgent 4 bars in vermilion-coral under the `Urgent` heading, with an `Urgent` badge where the heading says something else, High or due soon 3 bars in amber, Normal 2 bars in slate-indigo, Low 1 bar in muted gray) while every text and pill color pair passes WCAG AA 4.5:1 in both themes and motion respects `prefers-reduced-motion`.

#### Scenario: Operator opens Command Inbox with no saved theme
- **WHEN** Command Inbox loads with no saved theme preference and open cards contain an urgent ask and a card due in 2 hours
- **THEN** the root element has no `.dark` class and `theme-color` is `#F7F5F0`, the urgent card shows a 4-bar meter under the `Urgent` section, and the due-soon card shows a 3-bar amber meter with a countdown chip under the `Due` section

#### Scenario: Operator switches to the dark theme
- **WHEN** the operator activates the theme toggle
- **THEN** the root element gains `.dark`, `theme-color` becomes `#1A1C1F`, and the choice persists across reloads

#### Scenario: Token contrast is enforced by a test
- **WHEN** `pnpm test` runs
- **THEN** the contrast test reads both theme token blocks from `web/src/index.css` and fails if any registered text or pill pair is below 4.5:1

### Requirement: Immediate Action Feedback, Clickable Card Toasts, and Health Rail Parity
Command Inbox SHALL show immediate loading spinners and completion badges on tracker triage actions (`Tomorrow`, `Close`), header actions, decision buttons, and Comms actions, SHALL suppress redundant generic decision rows on `tracker_triage` cards when actionable tracker rows are shown, SHALL name the card in card-related notification toasts and open it when that name is pressed, alongside any `Undo` button, and SHALL keep the Health left-rail badge count and tone in 1:1 parity with all broken, signed-out, degraded, and unchecked connectors shown in the Health view.

#### Scenario: Health badge reflects degraded connectors in amber and outages in crimson
- **WHEN** three connectors are degraded or unchecked and zero connectors are broken or signed out
- **THEN** the Health left-rail badge displays `3` in amber tone matching the Health banner, and escalates to crimson whenever any connector is broken or any subscription is signed out

## REMOVED Requirements

### Requirement: Preference and Priority Learning Loop
**Reason**: Hide no longer asks for a reason and a rule before it hides a card.
**Migration**: `Rules For Cards` keeps what a rule does. In `inbox-list`, `Hide offers a rule` says how one is made, and `A rule reads as a sentence` how Settings shows it.

## ADDED Requirements

### Requirement: Rules For Cards
The system SHALL persist operator priority overrides, and what the operator chooses to always hide, as rules that adjust ranking and send matching cards to Closed on future syncs. A rule about a thread SHALL keep the thread's name. The same request sent twice SHALL make one rule.

#### Scenario: Hiding a card and then its thread
- **WHEN** the operator hides a card and takes the offer of its notice to always hide the thread
- **THEN** the rule is stored, future cards of the thread go directly to Closed, and the operator can switch it off or delete it in Settings

#### Scenario: Taking a rule away
- **WHEN** the operator deletes a rule that hides cards
- **THEN** the cards that the rule closed are back in Open, and a card that the operator hid by hand stays in Closed
