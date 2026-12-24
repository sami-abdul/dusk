## ADDED Requirements

### Requirement: Tidying Has Its Own Step
Setup SHALL ask for the plan that runs tidying on its own step, right after the connect step. The step SHALL show the sentence "Dusk sorts your work and clears asks that no longer need you. Pick the plan that runs this." with the product's name, and one card per plan with its logo, its name, the model and effort that would run, and the room left in words and as a bar. With two or more plans listed, the first plan in the order tidying tries them SHALL be marked Recommended while it can run and its room is known. The plan tidying runs on now SHALL be marked as in use. The model and effort SHALL be changed behind "Change model" on the picked card.

#### Scenario: Nothing picked in advance
- **WHEN** the step opens in a run of setup in which no plan was agreed to, a replay of a finished setup included
- **THEN** no card is picked and the main button is off and says to pick a plan first

#### Scenario: Plan picked
- **WHEN** the person picks the card of the plan "Studio Max"
- **THEN** the main button turns on and reads "Tidy with Studio Max", and pressing it moves on

#### Scenario: No way past without picking
- **WHEN** plans are listed, none is picked, and the person presses Enter, holds Enter or presses a later step's dash
- **THEN** the step stays and nothing is recorded

#### Scenario: Double-click on the button before it
- **WHEN** the person double-clicks the connect step's button, presses Enter twice there or holds it down
- **THEN** setup stops on the tidying step with nothing picked

#### Scenario: Back after agreeing
- **WHEN** the person agreed to a plan, goes on and comes back, by Back, a dash or a reload
- **THEN** that plan is picked, and picking another one needs the button again before any later step opens

### Requirement: Plans That Cannot Run Are Not Picked By Accident
A plan that is out of room, signed out or failing SHALL be listed with that reason. A plan that is turned off in T3 SHALL have no card, as in T3's own lists, unless tidying runs on it: then it SHALL have one with that reason. A click on the card of a plan that cannot run, the arrow keys and Enter SHALL NOT pick it. The card's own "Pick it anyway" button SHALL, and the card SHALL then say what happens until the plan can run: tidying uses another of the person's plans, or waits when none of them can run.

#### Scenario: Out of room
- **WHEN** a plan is out of room and the person clicks its card
- **THEN** nothing is picked, and the card says it is out of room

#### Scenario: The only plan is out of room
- **WHEN** the only plan is out of room and the person presses "Pick it anyway" and then the main button
- **THEN** the card says tidying waits until it has room, the plan is recorded as the person's pick, and tidying starts once it has room

#### Scenario: Turned off in T3
- **WHEN** the person's only Claude plan is turned off in T3 and tidying does not run on it
- **THEN** no card is shown for it, and the step says that none of the plans can tidy yet, and in a row that this one is turned off in T3 and can be turned on there

#### Scenario: Another plan can run
- **WHEN** the person picks a signed-out plan with "Pick it anyway" while another plan can run
- **THEN** the card says that tidying uses another of their plans until they sign in to it

### Requirement: No Plan Is Not A Dead End
When T3 has no plan that can run tidying, the step SHALL say so and where to add one. When T3 is not connected or does not answer, the step SHALL say that instead, and never that there is no plan. In each case it SHALL offer "Check again" and "Pick a plan later". "Pick a plan later" SHALL move on and record no plan, and Dusk SHALL ask in Needs You once a plan appears. It SHALL NOT show while a plan is listed. When the plans cannot be read and the person agreed to one before, the button SHALL read "Continue" instead and keep that plan. "Check again" SHALL read T3 again rather than reuse an answer from before the press. So SHALL a read that finds a plan in T3's settings which that answer does not name. A list that T3 did not just send itself SHALL say above its cards that it may be out of date, and why, and SHALL NOT count against a plan agreed to before that is missing from it: "Continue" keeps that plan. While T3 does not answer, the plans it named last SHALL stay listed, without the usage that has reset since. When Dusk cannot read the list again at all, the cards read before SHALL stay under a line that says so, and the list SHALL be read again as the step next opens. Where tidying already runs on a plan, the step SHALL say that it stays, not that Dusk will ask for one, and while nothing could be read yet it SHALL say that Dusk asks if tidying has no plan.

#### Scenario: No plan in T3
- **WHEN** T3 has no plan that tidying can use and the person presses "Pick a plan later"
- **THEN** setup moves on, records no plan, and Needs You asks once a plan appears in T3

#### Scenario: T3 not connected
- **WHEN** the T3 on this computer is not connected and its files name no plan
- **THEN** the step says to connect T3 first, and "Pick a plan later" moves on

#### Scenario: Plan agreed to, list not readable
- **WHEN** the person agreed to a plan, comes back to the step, and T3 does not answer
- **THEN** the step says the plans could not be read and that the plan picked before stays, and "Continue" moves on with it

#### Scenario: Turned off in Connections
- **WHEN** the T3 on this computer is turned off in Connections, or no longer takes Dusk's access
- **THEN** the step says it is not connected, not that it did not answer

#### Scenario: Agreed plan missing from an older list
- **WHEN** the person agreed to T3's own Codex plan and comes back to the step while T3 is offline and its files name only another plan
- **THEN** the other plan's card is shown under a line that says the list may be out of date, and "Continue" keeps Codex

#### Scenario: Check again without an answer
- **WHEN** the person presses "Check again" and T3 does not answer, seconds or an hour after its last answer
- **THEN** the cards read before stay, under a line that says T3 did not answer and the list may be out of date

#### Scenario: The list cannot be read again
- **WHEN** the person presses "Check again" and Dusk itself does not answer
- **THEN** the cards and the pick stay, under a line that says the list could not be read again

#### Scenario: Setup again while a plan is in use
- **WHEN** tidying runs on a plan, the person goes through setup again, and the plans cannot be read
- **THEN** the step says that tidying stays on the plan it uses now

#### Scenario: Signed in meanwhile
- **WHEN** the person signs in to a plan in T3 and presses "Check again" within a minute
- **THEN** the card no longer says the plan is signed out

#### Scenario: Plan added meanwhile
- **WHEN** the person adds a plan in T3 and reloads the page within a minute, without "Check again"
- **THEN** its card has the model, sign-in state and room that T3 reports

### Requirement: Earlier Setups Fit The New Steps
A setup in progress that a build with five screens saved past the import step SHALL resume on the tidying step, once, with its other choices kept and without the plan that build had picked for the person. A finished or skipped setup SHALL stay finished or skipped and SHALL NOT open again on its own. A new run of a finished setup SHALL start without the earlier agreement to a plan, and the plan in use SHALL stay in force until the person agrees to one.

#### Scenario: Left on the tools screen
- **WHEN** a build with five screens saved a setup on its fourth screen, the tools screen, and this build starts
- **THEN** setup opens on the tidying step with the quiet hours and alerts the person chose, and no plan is picked

#### Scenario: Finished before
- **WHEN** setup was finished on an earlier build and this build starts
- **THEN** the inbox opens, not setup

### Requirement: Two Windows Keep One Plan
A plan and the agreement to it SHALL be saved and merged as one. When another window's plan was saved first and this window agreed to a different one, the saved plan SHALL stay, and this window SHALL open the tidying step with that plan picked and say that it was picked in another window, also when its own list does not have that plan yet. When the other window went on without a plan, this window SHALL open the tidying step with its own plan still picked and say so. While setup finishes, such a change SHALL stop it before anything is recorded.

#### Scenario: Two windows, two plans
- **WHEN** one window agreed to plan A and saved it, and a second window opened before that agrees to plan B
- **THEN** plan A stays recorded, and the second window returns to the tidying step, shows plan A as picked in another window, and records plan B only when the person presses its button again

#### Scenario: Another plan arrives while setup finishes
- **WHEN** the person agreed to plan A here and finishes setup, and a save on its way meets plan B from another window
- **THEN** setup is not finished, no plan of either window is put to use, and the tidying step opens and names plan B

#### Scenario: Plan this window has not read yet
- **WHEN** another window agreed to a plan that was added in T3 after this window read its list
- **THEN** this window's tidying step says that another plan was picked in another window and that "Check again" shows it

#### Scenario: The other window had no plan
- **WHEN** this window agreed to plan A and another window pressed "Pick a plan later"
- **THEN** this window returns to the tidying step with plan A picked, and one press records it again

### Requirement: Import Names Each Machine
The import step SHALL list each machine, also when there is only one, with its name and how many threads came from it, or that it is still sending them, offline, turned off or needs connecting again. For machines that are away and brought no threads, one line SHALL say what brings them in. While a machine is still sending or is offline, the step SHALL read again by itself for up to a minute, so that its line changes once its threads are here. When setup stops waiting for a machine that is still sending, its line SHALL say that its threads are not here yet, and the step SHALL say that the person can go on and that they come in by themselves. A read that setup starts by itself and that fails SHALL take nothing off the step, and the wait SHALL go on.

#### Scenario: Second machine still sending
- **WHEN** two machines are connected and the second has not sent its threads yet
- **THEN** the step shows the first with its number of threads and the second as still sending them

#### Scenario: Second machine takes longer than setup waits
- **WHEN** the second machine has still sent nothing after a minute
- **THEN** its line says that its threads are not here yet, the first machine keeps its number, and the step says that the person can go on

#### Scenario: Connection drops while the threads come
- **WHEN** the second machine goes offline before its threads are here and is back within a minute
- **THEN** its line says that it is offline and then how many threads came from it, with nothing pressed

#### Scenario: No thread at all after a minute
- **WHEN** no machine has sent a thread after a minute
- **THEN** the step says so and offers to scan again, and each machine keeps its line with the reason

#### Scenario: One machine
- **WHEN** only this device is connected and its threads are read
- **THEN** the step shows this device by its name with its number of threads

#### Scenario: The only machine is turned off
- **WHEN** the only machine in Connections is turned off there
- **THEN** the step shows its name as turned off and says where to turn it on

#### Scenario: A machine that must be connected again
- **WHEN** a second machine no longer takes its pairing and sent no threads
- **THEN** its line says that it needs connecting again, and a line below says where to connect it again

### Requirement: Import Asks For Nothing
The import step SHALL show how many threads the person started in T3 and SHALL ask for no choice about them. It SHALL NOT sort them into workspaces to rename, merge or split, since nothing used such a choice after setup. A setup that an earlier build saved with such choices SHALL open and finish with its other choices kept, and a window that an earlier build left open SHALL still save its other choices.

#### Scenario: Threads of several projects
- **WHEN** the person's threads belong to three projects on two machines
- **THEN** the step shows how many there are and one line for each machine, and nothing to rename or merge

#### Scenario: Setup saved by an earlier build
- **WHEN** a setup saved by an earlier build holds renamed and merged workspaces
- **THEN** setup opens with the quiet hours and alerts the person chose, and finishing it saves them

#### Scenario: Window left open across an update
- **WHEN** a window that an earlier build served saves new quiet hours together with a renamed workspace
- **THEN** the quiet hours are saved and the workspace is dropped
- **AND** that window takes the answer, so it saves its next choice, reads the threads again and finishes setup

### Requirement: Import Says Which Asks Are Easy To Miss
When open asks have newer messages after them, the import step SHALL say how many, that this makes them easy to miss, and that Dusk brings them back. It SHALL show no such number when there are none and when nobody could count them. When the number covers only the most recent threads, one line SHALL say so, and no such line SHALL stand without the number. Setup SHALL NOT call such an ask buried.

#### Scenario: Three asks
- **WHEN** an agent went on after three asks that the person has not answered
- **THEN** the step says that 3 asks are easy to miss, because newer messages came after them

#### Scenario: Nobody could count
- **WHEN** the threads come from the machines' live lists, which hold no messages
- **THEN** the step shows the number of threads and says nothing about asks that are easy to miss

### Requirement: A Setup Card Ends With Its Content
A part of setup that scrolls SHALL end with the last thing a person can see in it. Text that only a screen reader reads SHALL scroll with the part it stands in, and SHALL NOT make anything around that part scroll.

#### Scenario: Text for screen readers at the end of a long card
- **WHEN** setup shows two columns, only the middle of a step's card scrolls, text for screen readers stands at its end, and the person turns the wheel over the card's title
- **THEN** nothing moves, and over the middle of the card the wheel scrolls up to its last line

## RENAMED Requirements

- FROM: `### Requirement: Plain Words on Screens One and Three`
- TO: `### Requirement: Plain Words on the First and the Import Screen`

## MODIFIED Requirements

### Requirement: Plain Words on the First and the Import Screen
Screen 1 SHALL explain under its title that Dusk reads the operator's T3 threads and pulls out every ask that needs them, which waits until they answer. The import screen SHALL say what to do on that screen and nothing about tidying, and SHALL NOT show a read-only pill. It SHALL say in one line how many threads it leaves out and why, with the threads agents started described as such. Once a read has ended and no thread came in, its title SHALL say that there is nothing to import yet, and its button SHALL go on without the word Import. A sample SHALL be marked as one.

#### Scenario: First screen
- **WHEN** the sample inbox opens
- **THEN** the copy says what Dusk does with T3 threads and how many sample threads need the operator, without the old "nothing here gets sent" line

#### Scenario: Left-out threads
- **WHEN** the scan leaves out threads that agents started
- **THEN** one line under the numbers says how many agents started, without a hover and without the word subagents

#### Scenario: Import screen
- **WHEN** the scan finishes on the import screen
- **THEN** the text says what Dusk does with the threads and to press Import, and no plan is named on the screen

#### Scenario: No T3 connected
- **WHEN** the person went on without connecting a T3
- **THEN** the title says there is nothing to import yet, the text says to connect T3 on step 2, the numbers are marked as a sample, and the button reads Continue

#### Scenario: Replay without T3
- **WHEN** the person replays setup from Settings while no T3 is connected
- **THEN** the text says to connect T3 in Settings, Connections, since step 2 of a replay connects nothing

#### Scenario: A read that fails
- **WHEN** the step shows 15 threads, and the person presses Scan again while Dusk does not answer
- **THEN** the title says that the threads could not be read, not that there is nothing to import, the card says why and offers to scan again, and the button reads Continue

#### Scenario: Scan again with the keyboard
- **WHEN** the person reaches Scan again with the keyboard and presses it
- **THEN** the button stays in its place while the scan runs, and does nothing until it ends

#### Scenario: T3 without open threads
- **WHEN** T3 is connected and has no threads yet, or every thread there is settled, was started by an agent or is one that the settings skip
- **THEN** the title says there is nothing to import yet, and the text says that T3 has no open threads to import and that Dusk picks up new ones by itself
- **AND** nothing on the step says that the person has no open threads, since the skipped ones may be open

### Requirement: Every Subscription With Its Logo
The tidying step SHALL list every subscription that can run tidying, with no fold, each with its provider's own logo when Dusk has one, and SHALL NOT pick one for the person.

#### Scenario: Five subscriptions
- **WHEN** T3 has five subscriptions that can run tidying
- **THEN** all five are listed, the one with the most room is marked Recommended, and none is picked
