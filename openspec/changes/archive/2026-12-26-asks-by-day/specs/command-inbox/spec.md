## ADDED Requirements

### Requirement: Open Asks Grouped By When The Person Is Needed
Needs you SHALL group open cards by when the person is needed in the viewer's own clock and time zone, in order from top to bottom: `Overdue`, `Today`, `Tomorrow`, one heading per later day within the next two weeks (`Tue 29 Dec`), one heading per month from the third week onward (`January`, with year when needed to avoid ambiguity), and `No date` last. Each heading SHALL display its card count, and empty headings SHALL NOT be rendered. Within each heading, cards SHALL sort by time of day first (timed cards before date-only cards on the same day, and dated cards before undated cards in `Today`), then by priority, then oldest ask first.

#### Scenario: Time zone changes the local clock and can change the day
- **WHEN** an open ask is needed at `10:00` in `Asia/Karachi` and viewed in `Europe/Istanbul`
- **THEN** its clock time renders as `08:00` in the viewer's zone
- **AND** an ask at `01:00` in `Asia/Karachi` viewed in `Europe/Istanbul` falls under the previous calendar day (`23:00`)

#### Scenario: Two weeks ahead groups by day, and the third week onward groups by month
- **WHEN** open asks fall on today, tomorrow, five days from now, and twenty days from now
- **THEN** they appear under `Today`, `Tomorrow`, the formatted weekday-and-date heading (such as `Tue 29 Dec`), and the month heading (such as `January`)

#### Scenario: Undated work that holds something up stands under Today, while non-blocking undated work stands under No date
- **WHEN** undated open cards include a stopped agent waiting for an answer, a stopped agent that asks for a review or a merge, a failed run, a broken connector alert, a pull request review that no thread asks for, and an offer card
- **THEN** both stopped agents, the failed run, and the broken connector alert appear under `Today`
- **AND** the pull request review and offer card appear under `No date`, and so does a review that an agent asks for while it goes on with its work

#### Scenario: A multi-item card follows its earliest unanswered item
- **WHEN** a card has two open items, one needed tomorrow and one needed next week
- **THEN** the card appears under `Tomorrow` and each item shows its own day
- **AND** once the first item is answered, the card moves down to next week's heading

#### Scenario: An open item without a day keeps its card under Today
- **WHEN** a card has three open items and only one of them has a day, next Tuesday, because the person moved it there or the agent named it
- **THEN** the card appears under `Today` without a day on its row, counts at Needs you, and that item shows its own day
- **AND** once the other two are answered, the card moves down to `Tue 29 Dec` and counts no more
- **AND** an overdue item still puts the card under `Overdue`, and an item that only offers more work does not hold it under `Today`

#### Scenario: A failed run that goes on by itself waits for nobody
- **WHEN** a run stopped at a usage limit and T3 has its agent go on once the limit is over
- **THEN** its card stands under `No date`, and under `Today` when the agent did not go on

#### Scenario: A day without a clock time never shows a fabricated clock
- **WHEN** an item has `needed.at === null` or a date-only deadline without a clock time
- **THEN** its chip and summary show only the day and never display `00:00` or `18:00`
- **AND** a date-only item due on today's calendar day stands under `Today`, not `Overdue`

#### Scenario: A "from" date ready now stands under Today, not Overdue
- **WHEN** an item has `needed.is === 'from'` whose day or moment has already arrived
- **THEN** it stands under `Today` rather than `Overdue`

### Requirement: Calm Summary When Nothing Needs The Person Today
When the unfiltered open tab of Needs you has open cards but none are `Overdue` or `Today`, the queue SHALL display a calm line above the first future heading stating when the person is next needed: `"Nothing needs you today. Next: <day>, <time>, <title>."` (omitting the time for a date-only ask), or `"Nothing needs you today."` when all open cards stand under `No date`.

#### Scenario: Only future dated cards remain
- **WHEN** the open queue contains no `Overdue` or `Today` cards and the earliest card is needed on `Tue 29 Dec` at `08:00`
- **THEN** the list shows `"Nothing needs you today. Next: Tue 29 Dec, 08:00, <title>."` above the first heading

#### Scenario: Only undated No date cards remain
- **WHEN** the open queue contains only cards in `No date`
- **THEN** the list shows `"Nothing needs you today."` above the `No date` heading

### Requirement: Midnight Rollover Without Moving Under The Hand
A page left open across local midnight SHALL advance its clock at midnight (and on returning to visibility or focus) so `Tomorrow` cards move up to `Today` and the Needs you badge count updates automatically. While somebody is at work inside the Needs you queue with a pointer, a finger or the keyboard, the queue SHALL hold its current sort and grouping order steady. It SHALL apply the midnight update once they leave the queue, or once nothing in it has moved for two minutes.

#### Scenario: Midnight passes while the page is idle
- **WHEN** a page stays open past local midnight with a card needed on the new day
- **THEN** the card moves under `Today` and the Needs you badge count includes it without a manual reload

#### Scenario: Midnight passes while hovering or focusing inside the queue
- **WHEN** local midnight passes while the pointer or keyboard focus is at work inside the queue
- **THEN** rows do not jump until the pointer and focus leave the queue

#### Scenario: A pointer or a focus is left on the queue over night
- **WHEN** the person opened a card from the queue in the evening and left the page as it was
- **THEN** the cards of the new day stand under `Today` in the morning, although the row still has the focus

## MODIFIED Requirements

### Requirement: Trustworthy Workspace-Scoped Left-Rail Notification Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active workspace filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in the workspace that fall under `Overdue` or `Today` in the viewer's clock and time zone (excluding future-day and `No date` cards); `Workstreams` counts `needs_you` and `failed` streams in workspace; `Comms` counts strictly inbound `needs_reply` items in workspace, meaning a client or team member is waiting for the operator's response, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty connectors and signed-out subscriptions only.

#### Scenario: Switching workspace filters updates Needs you, Workstreams, and Comms badges accurately
- **WHEN** the operator switches the workspace filter from `All` to a single workspace
- **THEN** the `Needs you`, `Workstreams`, and `Comms` rail badges update to match the exact actionable counts for that workspace while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Future-day and No date cards do not inflate the Needs you badge
- **WHEN** a workspace has one card needed today, one card needed next Tuesday, and one undated offer under `No date`
- **THEN** the `Needs you` rail badge and tab title show `1`
- **AND** once Tuesday arrives at local midnight, the `Needs you` badge count increases to include Tuesday's card

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a workspace holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that workspace is hidden
