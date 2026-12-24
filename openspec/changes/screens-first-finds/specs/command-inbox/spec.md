## ADDED Requirements

### Requirement: Tidying That Cannot Run Says What It Waits For
A part of tidying that needs a plan SHALL NOT run while no plan can serve it, and SHALL leave no record of a run then. Settings SHALL show on its row what it waits for in place of a result: the pick of a plan, tidying to be switched on, one of the person's plans to be able to serve, or the end of a pause. The row SHALL then show no state, no last run and no button to run it, and SHALL keep its switch. A run of all parts SHALL leave it out and SHALL say what the others did. What an earlier version stored of runs that did nothing for one of these reasons SHALL NOT be shown.

#### Scenario: No plan is picked
- **WHEN** no plan is picked and tidying runs, by hand or on its schedule
- **THEN** the row of "Summarize who waits" says "Pick a plan to get summaries." and shows neither "Done" nor a last run
- **AND** "Recent runs" lists the other three parts only

#### Scenario: A plan is picked
- **WHEN** the person picks a plan
- **THEN** the row says "Not run yet" with its button, and after a run what that run did

#### Scenario: Tidying is off
- **WHEN** a plan is picked and tidying is switched off
- **THEN** the row says "Turn tidying on to get summaries."

#### Scenario: Pressed in an old window
- **WHEN** a window from before still offers "Run now" on that part and the person presses it
- **THEN** the answer says what the part waits for, and does not say that it is running already or done

### Requirement: Recent Activity In The Person's Words
Recent activity SHALL begin each entry with what the person did, in the words of the buttons they pressed, followed by the title of what it was about. A title SHALL have two lines before it is cut. An entry SHALL give its time once as how long ago and once as day and hour, SHALL give a time it speaks of on the clock of the person's browser, and SHALL NOT show a name that only the code uses. It SHALL name a plan and a model as the plan list names them. What an earlier version stored of cards that were closed, hidden, snoozed or opened again, one or several at once, SHALL be shown in the same words. An entry about a card or a conversation that Dusk still holds SHALL open it.

#### Scenario: Closed, opened again and hidden
- **WHEN** a person marks a card as done, reopens it, and hides another one
- **THEN** the entries begin with "Hidden", "Reopened" and "Done", and none says `marked_done_in_inbox` or `hidden_by_operator`

#### Scenario: Taken back
- **WHEN** a person marks a card as done and presses "Undo"
- **THEN** the entry says "Back in Open" and the title of the card, and opens that card

#### Scenario: A long title
- **WHEN** the title of a card is longer than one line
- **THEN** the entry still shows what happened to the card, and the title goes on in a second line

#### Scenario: Snoozed
- **WHEN** a person snoozes a card until tomorrow at nine
- **THEN** the entry says "Snoozed" and until when, on the clock of their browser

#### Scenario: Another model for a thread
- **WHEN** the person picks another model in a reply box
- **THEN** the entry says "Model set for" and the title of the thread, and below it the plan, the model and its effort by the names in the list

#### Scenario: An entry leads to its card
- **WHEN** the person presses the entry of a card they closed an hour ago
- **THEN** Recent activity closes and that card opens

### Requirement: The Keyboard's Place Shows
Every control that the keyboard can reach SHALL show a ring while the keyboard is on it, except where the control marks that by itself in another way. A press with the mouse SHALL show none, except on a field to type in, where it shows that the next key goes there.

#### Scenario: Through the side bar by Tab
- **WHEN** the person moves through the side bar with Tab
- **THEN** each entry shows a ring as the keyboard comes to it

#### Scenario: On the chosen row
- **WHEN** the keyboard comes to the row that is chosen in the side bar, in the inbox or in Comms
- **THEN** its ring shows above the colour that marks the row as chosen
