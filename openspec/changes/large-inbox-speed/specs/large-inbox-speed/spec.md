## ADDED Requirements

### Requirement: Quiet When Nobody Looks
With 5,000 threads on a paired T3 and no page open, the server SHALL use under 1% of one core on average and SHALL do no work that only a page needs. Alerts, sends and closing of cards SHALL happen as they did before.

#### Scenario: No page open
- **WHEN** no page is connected and T3 writes nothing an ask depends on
- **THEN** the server builds no full state, and rewrites no stored row that did not change

#### Scenario: An ask arrives with no page open
- **WHEN** a thread asks for the person while no page is connected
- **THEN** the card is stored and its alert is sent as before

### Requirement: Bounded Memory
The server SHALL stay under 300 MB of memory after a day of use with 5,000 threads, whatever the pages do.

#### Scenario: A page that stops reading
- **WHEN** a connected page stops reading its updates, as a sleeping phone does
- **THEN** the server keeps at most one waiting update for it, and drops the page when it does not come back

### Requirement: Send Only What Changed
A connected page SHALL get the full state once and after that only the parts that changed. An answer to a press SHALL hold what changed since the state the page has. A page that was away SHALL get what changed since the state it has, or the full state when the server does not know that one any more.

#### Scenario: One card changes
- **WHEN** one card of a large inbox changes
- **THEN** every connected page gets that card and not the others, and shows the same as after a reload

#### Scenario: A missed update
- **WHEN** a page finds that an update does not follow the one it has
- **THEN** it asks for the full state and goes on from there

#### Scenario: A page comes back
- **WHEN** a phone wakes after a few minutes and its page connects again
- **THEN** the page gets what changed meanwhile, and shows the same as after a reload

#### Scenario: Dusk started again
- **WHEN** a page connects to a server that never gave it the state it names
- **THEN** it gets the full state

#### Scenario: An older page after an update of Dusk
- **WHEN** a page loaded before Dusk was updated connects to the new server
- **THEN** it still gets the full state in the form it knows

### Requirement: Quick On The Screen
With 5,000 threads and hundreds of open cards, the first screen SHALL be usable within one second on a laptop, every press SHALL be answered on the screen within 100 ms, and typing SHALL redraw only the reply box.

#### Scenario: Typing a reply while T3 is busy
- **WHEN** a person types in the reply box while updates arrive
- **THEN** each letter shows at once and no typed letter is lost

#### Scenario: A long list
- **WHEN** the inbox holds hundreds of cards
- **THEN** the page draws the rows on the screen and a few around them, and the keyboard, search and a screen reader reach every row

### Requirement: Limits On What Is Kept
Rows, logs, media and backups that Dusk writes SHALL have a limit by age or number and SHALL be cleaned without a person asking. Open cards, unsent drafts, settings and what tells Dusk's own messages apart SHALL NOT be cleaned.

#### Scenario: A month of use
- **WHEN** Dusk ran for a month
- **THEN** what is past its limit is gone, and the file on disk does not grow without end

### Requirement: Guard Against Slowing Down
The tests SHALL fail when a sync or an update of a large made-up inbox does much more work than today, and SHALL give the same answer on a busy computer.

#### Scenario: Work repeated for each card
- **WHEN** a change makes a sync read the same rows once for every card
- **THEN** the test fails and says which count grew
