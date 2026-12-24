## MODIFIED Requirements

### Requirement: Tier-1 Filtered Web Push Notifications
The system SHALL manage local VAPID Web Push subscriptions and send push notifications strictly for Tier-1 events (new unresolved human blockers, auth/grant requests, newly broken connectors/subscriptions, or urgent inbound items), never for routine agent turn completions. An ask under `RUNNING` SHALL alert only when it is a sign-in or a grant, the alert SHALL name that one, and an ask under `DONE` SHALL never alert. An ask that an earlier version had read past without a card SHALL NOT alert after the update. One of a linked machine that was away until the update SHALL alert when an earlier version would have shown it.

#### Scenario: Routine turn completion emits no push notification
- **WHEN** a T3 thread completes a run with status `DONE` or `RUNNING` and no unresolved human blocker
- **THEN** zero push notifications are sent

#### Scenario: A question while the agent goes on
- **WHEN** an agent closes with `RUNNING` and asks which of two names to take
- **THEN** its card shows with normal priority and nothing alerts

#### Scenario: A sign-in while the agent goes on
- **WHEN** an agent closes with `RUNNING`, asks which of two names to take, and below that asks the person to sign in somewhere
- **THEN** the card alerts once and the alert speaks of the sign-in, and the same request in the next report does not alert again

#### Scenario: A question gets urgent
- **WHEN** an agent asks something under `RUNNING` and later asks the same under `NEEDS YOU`
- **THEN** the same card alerts then

#### Scenario: The first start after an update
- **WHEN** a new version finds a question from yesterday that the version before it did not show, and a card of last night still waits for the end of the quiet hours
- **THEN** both are on the list, and only the card of last night alerts

#### Scenario: A machine that was away during the update
- **WHEN** an agent on a linked machine stopped for a question while that machine could not be reached, and it can be reached again after the update
- **THEN** the question alerts

### Requirement: Inline Thread Timeline, Safe Markdown, and Editable Drafts
The decision workspace SHALL render card bodies, thread messages, and comms content as safe formatted Markdown without raw HTML injection, SHALL show the recent timestamped T3 thread inline as chat bubbles with the ask message always expanded and scrolled into view, SHALL allow local editing of extracted outbound drafts before copying, and SHALL expose recent audit entries in an on-demand Activity drawer. It SHALL leave the closing lines out of the ask message only when the card's decisions say all of them.

#### Scenario: Operator inspects buried ask context inline
- **WHEN** an operator opens a T3 card whose ask was followed by later agent or webhook turns
- **THEN** Command Inbox displays the recent timestamped operator and agent turns as chat bubbles in thread order with the ask bubble expanded and scrolled into view

#### Scenario: Operator opens a card and reads the ask without extra clicks
- **WHEN** an operator selects an open T3 card whose ask is longer than one screen
- **THEN** the full ask renders in an expanded bubble, without its closing lines when the decisions below show them, earlier turns appear above it with senders and times, and no "Expand full message" control or "Ask message / Thread timeline" tab is shown

#### Scenario: A card without decisions
- **WHEN** a card shows no decisions, such as a closed one, one with a draft or one whose closing lines could not be read as questions
- **THEN** the message shows its closing lines as the agent wrote them

#### Scenario: A closing line that no decision says
- **WHEN** a card shows decisions, and one of the closing lines stands in none of them
- **THEN** the message shows all closing lines as the agent wrote them

## ADDED Requirements

### Requirement: An Ask Counts Under Every State Word
A real `Needs operator:` line SHALL make a card whatever state word stands above it. "none", "nothing", an empty line and their like SHALL make none. Under `RUNNING` the card SHALL have normal priority, except for a sign-in or a grant, and under `DONE` low priority. Several pairs in one message SHALL be several points on one card, each with its own default and time. Words a person types in T3 SHALL close such a card only when they fit what it asks. A message that holds a draft to somebody SHALL have a card of its own under every state word, and a newer text to the same person in the same place SHALL take the older one's place.

#### Scenario: The agent goes on while a decision waits
- **WHEN** an agent closes with `RUNNING`, `Needs operator: Pick the launch day.` and `Default: Monday at 18:00`
- **THEN** a card with that question, that default and that time is open

#### Scenario: Nothing needed
- **WHEN** an agent closes with `RUNNING` and `Needs operator: none right now`
- **THEN** there is no card

#### Scenario: A wish under DONE
- **WHEN** a question waits, and the agent closes another task with `DONE` and `Needs operator: One listen to the recording, whenever convenient.`
- **THEN** the wish is a card with low priority, and the question is still open

#### Scenario: A draft while the agent goes on
- **WHEN** an agent closes with `RUNNING` or `DONE`, and its message holds a draft to somebody and asks whether it may go out
- **THEN** a card shows that draft, whatever else the thread asks

#### Scenario: A newer text
- **WHEN** a later message under `DONE` holds another text to the same person in the same place
- **THEN** the thread's card for it shows the newer text, and no card offers the older one

#### Scenario: Asked again without the text
- **WHEN** a later message under `DONE` asks again whether the draft may go out, and does not hold it
- **THEN** the card with the text stays

#### Scenario: Answered in T3
- **WHEN** a report is the only thing that waits in a thread and the person types an answer in T3
- **THEN** its card closes

#### Scenario: Something else typed in T3
- **WHEN** a report waits and the person types words in T3 that speak of something else
- **THEN** its card stays open

### Requirement: Reports Follow Each Other On One Card
A thread SHALL have at most one card for what its messages under `RUNNING` ask. The next message with a `Needs operator:` line SHALL replace what the one before asked. A point it asks again SHALL keep the card, with its ID, its snooze and the words typed there, also when it is worded differently. A point it leaves out SHALL close. What a `NEEDS YOU` message asked SHALL NOT be replaced by a report.

#### Scenario: A report every hour
- **WHEN** an agent writes the same four questions every hour for a day, each time in slightly other words
- **THEN** at every hour there is one card with four points

#### Scenario: One question is dropped
- **WHEN** one of the four no longer stands in the next report
- **THEN** the card has three points

#### Scenario: Nothing is left
- **WHEN** the next report says `Needs operator: none`
- **THEN** the card closes

#### Scenario: A question back
- **WHEN** the person asks a question back, and the agent answers it and says `Needs operator: none`
- **THEN** the card stays open with its points

#### Scenario: The question becomes a NEEDS YOU
- **WHEN** a later message asks a point of the report again under `NEEDS YOU`
- **THEN** the same card shows it, and the other points close

#### Scenario: A snoozed card
- **WHEN** the person snoozed the card and the next report asks the same in other words
- **THEN** it stays snoozed
- **AND** it opens when a report asks something new

### Requirement: What The Person Dealt With Does Not Come Back With The Next Report
A report or a wish SHALL leave out a point that an older open card of its thread asks. It SHALL leave out a point the person answered while the agent has not read the answer. It SHALL leave out a point the person marked done or hid for as long as every report names it. When the agent has read the answer and asks again, or dropped the point and asks it later, the point SHALL show.

#### Scenario: One of four answered
- **WHEN** the person answers one of four points on the card, and the report of a run from before that answer names all four
- **THEN** the card shows three points to answer
- **AND** once the agent has read the answer and leaves the point out, the card has three points

#### Scenario: Marked done
- **WHEN** the person marks the card done and the next report asks the same in other words
- **THEN** no card opens

#### Scenario: One new question after that
- **WHEN** the report after that asks one more thing
- **THEN** a card opens with that one point

#### Scenario: Another thing in nearly the same words
- **WHEN** the person marked "Approve the production deploy." done, and the next report asks "Approve the production deploy rollback."
- **THEN** a card opens with it

#### Scenario: Dropped and asked again
- **WHEN** a report leaves out a point that was marked done, and a later one asks it again
- **THEN** a card opens with it

### Requirement: The List Below The Line Is Read
When nothing stands behind `Needs operator:`, or a text that ends with a colon and has a list below, the lines below SHALL be its points, numbered, with bullets or as plain lines. `Default:` SHALL be read the same way. A default SHALL belong to the point with its number, else to the one in its place, and a single default SHALL count for every point.

#### Scenario: Two numbered lists
- **WHEN** an agent writes `Needs operator:` with two numbered lines below it and `Default:` with two numbered lines below that
- **THEN** the card has two points, each with its own default

#### Scenario: Text below the list
- **WHEN** an agent writes its questions and their defaults, and then a paragraph that explains more
- **THEN** the paragraph is no question of its own

#### Scenario: A day as the default
- **WHEN** the default says `24. December`
- **THEN** the card says that day

#### Scenario: One default for all
- **WHEN** two points stand below the line and one default follows
- **THEN** both points have that default

#### Scenario: The update
- **WHEN** a card for such a message was answered before the version that reads the list
- **THEN** it stays closed, and an open one gets its points without a second card
