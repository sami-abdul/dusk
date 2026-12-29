## MODIFIED Requirements

### Requirement: The Agreement Says What Sorting Sends
Wherever a plan is picked or offered, the sentence beside the button SHALL also say what sorting the person's work sends to it: the titles of threads, tasks and pull requests, the names of groups, workstreams, projects and repositories, the account, team or initiative behind them, how much is open in each, and the context that the person adds. An agreement SHALL keep that this was said. Nothing SHALL go to a plan for sorting without such an agreement to that very plan, under the T3 profile on disk, and nothing while tidying is off or paused. No other plan SHALL sort when that one cannot run, and the sentence SHALL NOT say that one does. An agreement made in setup SHALL count from the moment the person presses the button, not only once setup is finished, and SHALL end when the person changes the plan, there or in Settings, goes on without one or skips setup. In a window that goes on after another one skipped or finished setup, it SHALL count once that window finishes. A skip that does not reach Dusk SHALL be sent again as soon as Dusk is back.

An agreement from an earlier build, which did not say it, SHALL go on for tidying and SHALL NOT count for sorting. Settings SHALL then show the button beside the sentence for the plan in use, so that one press lets it sort too.

#### Scenario: Agreed in setup
- **WHEN** the person presses "Tidy with Studio Max" in setup and goes on to their tools
- **THEN** Studio Max may sort their work from then on, while setup is still open, and after it
- **AND** Dusk starts to sort at once, so that the list is there when the person comes to it

#### Scenario: Agreed before an update
- **WHEN** a person picked "Studio Max" in an earlier build and updates Dusk
- **THEN** tidying goes on with it, no title and no name goes out for sorting, and Settings offers "Let Studio Max sort your work too"

#### Scenario: Another plan picked in an old window
- **WHEN** the person let "Studio Max" sort, and a window that an earlier build left open saves "Dana Plus" as the plan
- **THEN** Dana Plus tidies, and nothing goes to it for sorting until the person agrees to that

#### Scenario: Another plan picked in Settings while setup is open
- **WHEN** the person presses "Tidy with Studio Max" in setup, leaves setup open and picks "Dana Plus" in Settings on another screen
- **THEN** Dana Plus tidies and may sort from then on, and Studio Max may not
- **AND** setup says that Dana Plus was picked in another window, and finishing it keeps that plan

#### Scenario: Tidying turned off
- **WHEN** the person turns tidying off in Settings
- **THEN** no plan sorts their work until they turn it on again

#### Scenario: Setup skipped after the button
- **WHEN** the person presses "Tidy with Studio Max" and then skips the rest of setup
- **THEN** no plan is recorded, and none may sort their work
- **AND** another window with setup that is finished afterwards does not bring Studio Max back

## ADDED Requirements

### Requirement: Every Plan Can Be Read And Picked On A Small Screen
On the plan step of setup, a person SHALL be able to read each plan whole and pick it, in any window from 280 pixels wide. On a phone with room for both, the sentence and its button SHALL stay at the bottom of the screen, and a picked plan SHALL stand whole above them, however many lines the sentence takes. On a small phone, or one held sideways, they SHALL come after the last plan instead. The sentence and its button SHALL fit on screen together in both.

#### Scenario: The last plan on a phone
- **WHEN** the person presses the last of four plans on a phone 360 pixels wide and 740 pixels high
- **THEN** all of that plan stands above the sentence, with its own button
- **AND** opening its lists of models and efforts keeps all of it there

#### Scenario: A small phone
- **WHEN** setup asks for the plan on a phone 320 pixels wide and 568 pixels high
- **THEN** the first plan is on screen at once, and the sentence with its button comes after the last one

#### Scenario: A phone held sideways
- **WHEN** setup asks for the plan in a browser on a phone held sideways, with 800 by 290 pixels for the page
- **THEN** the person can scroll to every plan and read all of it, and then to the sentence with its button, both on screen at once
