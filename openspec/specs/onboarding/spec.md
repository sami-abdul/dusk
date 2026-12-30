# onboarding Specification

## Purpose
How a new person gets from opening Dusk to a working inbox: the screens of the setup, what each one offers and saves, and that nothing changes until the person agrees.

## Requirements

### Requirement: Connect Tools During Setup
Setup's tools screen SHALL list every service that can be connected on this install except Gmail, and on a Mac a WhatsApp row whose Connect opens the same panel as in Settings, each with its real logo, and each with its own action that finishes the connection on that screen. The screen SHALL ask once before it looks for tools on this computer, and then SHALL say which it found. The user MAY connect any number of services, or none, and continue. Setup SHALL NOT record services to connect later. Settings, Connectors SHALL show what is connected and how. This requirement supersedes "Connectors Screen on the Connector Registry".

#### Scenario: Connect during setup
- **WHEN** the user connects Linear on the tools screen and continues
- **THEN** Linear is connected before setup ends, and Settings, Connectors shows it as connected

#### Scenario: Continue without connecting
- **WHEN** the user continues without connecting anything
- **THEN** setup moves on and nothing is marked for later

#### Scenario: Continue while the scan runs
- **WHEN** the user continues before the scan or a first read has ended
- **THEN** setup moves on at once

#### Scenario: Continue without the scan
- **WHEN** the user never lets Dusk look for tools
- **THEN** every tool can still be connected from its row, and setup moves on

#### Scenario: Replay of setup
- **WHEN** the user replays setup from Settings and presses a tool's button
- **THEN** nothing is connected or disconnected, and the row says where to do it

#### Scenario: Preferences saved by an earlier build
- **WHEN** stored setup preferences still hold connector picks
- **THEN** they load without them, and nothing else in them changes

### Requirement: Every Subscription With Its Logo
The tidying step SHALL list every subscription that can run tidying, with no fold, each with its provider's own logo when Dusk has one, and SHALL NOT pick one for the person.

#### Scenario: Five subscriptions
- **WHEN** T3 has five subscriptions that can run tidying
- **THEN** setup lists all five and picks none. It marks the first plan in tidying order Recommended only if it has a fixed price and shows how much room it has

### Requirement: The Scan Names Every Machine
The scan's answer SHALL list this device when its T3 was read and every machine in Connections, each with its name, the number of its threads in the scan and its state: read, still sending, offline, signed out or turned off. The numbers SHALL add up to the scan's total. The sample SHALL list no machine. A scan taken while a machine was still sending SHALL NOT be reused, and a kept scan SHALL NOT be reused after a machine changed its state. The answer SHALL NOT say of a machine that is signed out or turned off that its threads are on the way.

#### Scenario: Two machines
- **WHEN** this device has 12 threads and a second machine sent 5
- **THEN** the answer lists both by name with 12 and 5, both as read, and the total is 17

#### Scenario: Machine still sending
- **WHEN** a second machine is connected and its thread list has not arrived
- **THEN** it is listed with no threads as still sending, and the next read brings its threads once they are here

#### Scenario: Machine goes offline after its list
- **WHEN** a machine sent its list and then went offline
- **THEN** it is listed as offline with the threads it sent

#### Scenario: Pairing no longer accepted
- **WHEN** the person ended the pairing in that machine's T3
- **THEN** it is listed as signed out, not as offline

#### Scenario: State that changes during a scan
- **WHEN** a machine goes offline while a scan runs and is back right after it
- **THEN** the next read scans again and lists it as read

#### Scenario: Machine turned off
- **WHEN** a machine is turned off in Connections, also the device the server runs on
- **THEN** it is listed as turned off with no threads, and none of its threads count

#### Scenario: One of two routes no longer accepted
- **WHEN** a machine refuses the pairing on one route while the server still tries another
- **THEN** it is listed as still sending, and as signed out only once no other route is left to try

### Requirement: Tidying Has Its Own Step
Setup SHALL ask for the plan that runs tidying on its own step, right after the connect step. The step SHALL show the sentence "Dusk sorts your work and clears asks that no longer need you. Pick the plan that runs this." with the product's name, and one card per plan with its logo, its name, the model and effort that would run, and the room left in words and as a bar. With two or more plans listed, the first fixed-price plan in the order tidying tries them SHALL be marked Recommended while it can run and its room is known. A plan that may charge by use SHALL never be recommended. The plan tidying runs on now SHALL be marked as in use. The model and effort SHALL be changed behind "Change model" on the picked card.

#### Scenario: Nothing picked in advance
- **WHEN** the step opens in a run of setup in which no plan was agreed to, a replay of a finished setup included
- **THEN** no card is picked and the main button is off and says to pick a plan first

#### Scenario: Plan picked
- **WHEN** the person picks the card of the plan "Studio Max"
- **THEN** the main button turns on and reads "Tidy with Studio Max", and pressing it moves on

#### Scenario: Go on without a plan
- **WHEN** plans are listed, setup knows of no current plan and the main button does not say "Continue"
- **THEN** the foot SHALL also offer "Go on without a plan" with "You can pick one later in Settings." Tab reaches it and Enter or Space moves on once, clearing any draft pick and agreement
- **AND** the answer counts for later steps, a reload, another window and completion

#### Scenario: A plan runs already
- **WHEN** the latest successful scan lists plans and confirms tidying has one in use
- **THEN** the second button says "Keep the plan in use" with "Tidying goes on as it does now." It clears the draft pick and agreement without recording a refusal or changing the plan in use

#### Scenario: Another window saves a draft
- **WHEN** another window agrees to a plan without finishing setup
- **THEN** setup SHALL read the plans again before offering either quiet answer. If none is in use it SHALL offer "Go on without a plan"

#### Scenario: A refusal conflicts with keeping a plan
- **WHEN** the person chose "Keep the plan in use" and a later step receives a refusal saved in another window
- **THEN** setup SHALL return to the tidying step for a fresh answer before finishing

#### Scenario: No second button
- **WHEN** setup reads the list, the read fails or setup offers "Continue" or "Pick a plan later"
- **THEN** the second button is absent. After a failed read, "Check again" remains available

#### Scenario: No way past without answering
- **WHEN** plans are listed, nothing has been answered, and the person presses Enter outside a control, holds Enter or presses a later step's dash
- **THEN** the step stays and nothing is recorded

#### Scenario: Double-click on the button before it
- **WHEN** the person double-clicks the connect step's button, presses Enter twice there or holds it down
- **THEN** setup stops on the tidying step with nothing picked

#### Scenario: Back after agreeing
- **WHEN** the person agreed to a plan, goes on and comes back, by Back, a dash or a reload
- **THEN** that plan is picked, and picking another one needs the button again before any later step opens

### Requirement: Plans That Cannot Run Are Not Picked By Accident
A plan that is out of room, signed out or failing SHALL be listed with that reason. A plan that is turned off in T3 SHALL have no card, as in T3's own lists, unless tidying runs on it: then it SHALL have one with that reason. A click on the card of a plan that cannot run, the arrow keys and Enter SHALL NOT pick it. The card's own "Pick it anyway" button SHALL, and the card SHALL then say what happens until the plan can run: tidying uses another fixed-price plan that can run, or waits if none can.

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
- **WHEN** the person picks a signed-out plan with "Pick it anyway" while another fixed-price plan can run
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
A setup in progress that a build with five screens saved past the import step SHALL resume on the tidying step, once, with its other choices kept and without the plan that build had picked for the person. A finished or skipped setup SHALL stay finished or skipped and SHALL NOT open again on its own. A new run of a finished setup SHALL start without the earlier agreement to a plan, and the plan in use SHALL stay in force until the person finishes setup with another plan or an explicit choice to go without one.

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

### Requirement: Choices Of An Earlier Import Are Dropped
Builds before this one let the person rename, merge and split what setup read from T3, and nothing used such a choice after setup. A setup that an earlier build saved with such choices SHALL open and finish with its other choices kept, and a window that an earlier build left open SHALL still save its other choices.

#### Scenario: Setup saved by an earlier build
- **WHEN** a setup saved by an earlier build holds renamed and merged workspaces
- **THEN** setup opens with the quiet hours and alerts the person chose, and finishing it saves them

#### Scenario: Window left open across an update
- **WHEN** a window that an earlier build served saves new quiet hours together with a renamed workspace
- **THEN** the quiet hours are saved and the workspace is dropped
- **AND** that window takes the answer, so it saves its next choice, reads the threads again and finishes setup

### Requirement: A Setup Card Ends With Its Content
A part of setup that scrolls SHALL end with the last thing a person can see in it. Text that only a screen reader reads SHALL scroll with the part it stands in, and SHALL NOT make anything around that part scroll.

#### Scenario: Text for screen readers at the end of a long card
- **WHEN** setup shows two columns, only the middle of a step's card scrolls, text for screen readers stands at its end, and the person turns the wheel over the card's title
- **THEN** nothing moves, and over the middle of the card the wheel scrolls up to its last line

### Requirement: Plain Words on the First Screen
Screen 1 SHALL explain under its title that Dusk reads the operator's T3 threads and pulls out every ask that needs them, which waits until they answer. A sample SHALL be marked as one.

#### Scenario: First screen
- **WHEN** the sample inbox opens
- **THEN** the copy says what Dusk does with T3 threads and how many sample threads need the operator, without the old "nothing here gets sent" line

### Requirement: The Last Screen Offers Only What Exists
The last screen of setup SHALL say how Dusk gets on a phone in a way that works today: scan the code that opens this Dusk in the phone's browser, or open its address there, put it on the Home Screen, and turn on alerts. It SHALL NOT name an app or a store, and SHALL NOT show a code that nothing opens. Opened on a phone, it SHALL show no code to scan with that phone. The picture of an alert SHALL show what a real alert shows. The reminder in the side bar SHALL open the same steps.

#### Scenario: Dusk has an address a phone can open
- **WHEN** `phone-access` finds an address of this Dusk that a phone can open
- **THEN** the screen shows the code, that address to copy, and the steps for an iPhone and for Android

#### Scenario: Address from Tailscale
- **WHEN** the address belongs to a tailnet
- **THEN** the first step says that Tailscale must be on there

#### Scenario: Dusk is reachable on its own computer only
- **WHEN** there is no such address, as on a new install
- **THEN** the screen says what is missing, with the command that sets it up, and shows no code

#### Scenario: Address without https
- **WHEN** the address of this Dusk is a plain http address
- **THEN** the screen says that alerts reach a phone only over https

### Requirement: Check Again Shows That It Looked
When the person presses "Check again" for the tidying plans, setup and Settings SHALL say beside it that T3 is being checked, for long enough to be seen also when the answer comes at once. Then they SHALL say when they last looked. What stood on the screen SHALL stay there meanwhile, but setup SHALL take no agreement to a plan until the new list is there. Where no plan can be picked, the line SHALL also say what came of it, and it SHALL stand above the button, so that nothing covers it on a phone. The time SHALL go on counting while the screen is open.

#### Scenario: Nothing new
- **WHEN** the step says "None of your plans can tidy yet", and the person presses "Check again" and T3 answers the same at once
- **THEN** the line beside the button says "Checking T3…" for a moment, then "Last checked just now" and that no plan can tidy yet

#### Scenario: A plan was added
- **WHEN** the person signs in to Claude in T3 and presses "Check again"
- **THEN** the card of the plan takes the place of that text as soon as T3 has answered

#### Scenario: T3 does not answer
- **WHEN** the person presses "Check again" and T3 does not answer
- **THEN** the screen says that the plans could not be read, and the line says "Last checked just now"

### Requirement: The Sample Card Is Like A Real One
The card in setup's sample inbox SHALL be built as a card of the person's own inbox is: a head with its title and where it comes from, the agent's message marked as the one that needs an answer, and the place for the reply. Where it offers to approve defaults, it SHALL show each question with its default. It SHALL use words that a person who never used Dusk understands, and SHALL say wherever something seems to be sent or saved that this is a sample. The words beside the card SHALL stay as they are.

#### Scenario: Approving the defaults
- **WHEN** the person opens the first sample card
- **THEN** it lists two questions of the agent, each with its safe default, above the button that approves both

#### Scenario: Teaching a rule
- **WHEN** the person writes why a card did not need them and presses "Remember and hide"
- **THEN** the card says what their own inbox would do from then on, and that this was a sample and no rule was saved

### Requirement: The Last Screen Turns Alerts On
The last screen of setup SHALL say whether this browser gets alerts, and SHALL turn them on with one press, as Settings does. While this browser stands at "Off" and no other one gets alerts, nothing on the screen SHALL read as if alerts were on: it SHALL say that the kinds of alert and the quiet hours count once alerts are on. Where notifications cannot reach this browser, the screen SHALL say why and what to do beside the choice. Setup SHALL finish with alerts off when the person does not turn them on.

#### Scenario: Nothing pressed
- **WHEN** a person reaches the last screen in a browser that never asked them about notifications
- **THEN** the screen says that alerts are off in this browser, beside the choice that turns them on
- **AND** when they finish setup without a press on it, Settings says the same

#### Scenario: One press
- **WHEN** the person presses "Notifications" and allows them in the browser's own question
- **THEN** the screen says that alerts are on in this browser, and a test alert comes by itself
- **AND** the kinds of alert and the quiet hours no longer wait for alerts to be turned on

#### Scenario: A phone has alerts already
- **WHEN** another browser of the person's gets alerts and this one does not
- **THEN** the kinds of alert and the quiet hours are shown as in force, and the screen still says that alerts are off in this browser

#### Scenario: The browser cannot
- **WHEN** setup is open in a private window that refuses, over plain http, or in Safari on an iPhone
- **THEN** the screen says what stands in the way of notifications and what to do, and offers no button that cannot work

#### Scenario: Escape while the browser asks
- **WHEN** the person presses Escape while the browser's question is open
- **THEN** setup stays open with every choice

#### Scenario: Replay
- **WHEN** a person replays setup from Settings
- **THEN** the last screen says whether alerts are on in this browser and that the person chooses it in Settings, and changes nothing

### Requirement: Setup Opens in a Page That Was Open Before
When Dusk was started over while a page shows it, that page SHALL open setup by itself once Dusk answers again, as it does after a reload. When a Dusk that is set up only starts again, the page SHALL stay where it was. Setup that the person closed in a page SHALL stay closed there, and setup that is run again on another device SHALL NOT open in the page.

#### Scenario: Dusk is started over
- **WHEN** a page shows an Inbox that is set up, and the person starts Dusk over
- **THEN** the page opens the first screen of setup without a reload, and never says that the person is caught up

#### Scenario: Dusk only starts again
- **WHEN** Dusk is updated or starts again while a page is open
- **THEN** no setup opens

#### Scenario: Setup is run again on another device
- **WHEN** somebody runs setup again from Settings on one device while a page is open on another, and the live connection of that page breaks and comes back
- **THEN** the page on the other device stays where it was

### Requirement: The Last Screen Has The Same Choice
The last screen of setup SHALL offer "Off", "Notifications" and "Notifications with sound" with "Play it", with the words and the behaviour of Settings. The choice SHALL stand at "Off" until the person presses another one. A press SHALL count at once, before setup is finished. A replay from Settings SHALL show the choice and change nothing.

#### Scenario: Notifications with sound in setup
- **WHEN** a person presses "Notifications with sound" on the last screen and allows notifications in the browser's own question
- **THEN** the sound plays once with the press, a silent test alert comes by itself, and the screen says that alerts are on in this browser

#### Scenario: Nothing pressed
- **WHEN** a person finishes setup without a press on the choice
- **THEN** no browser asked them anything, and Settings says "Off"

### Requirement: Without T3 Setup Asks For No Plan
While no T3 is set up on the computer that Dusk runs on, setup SHALL leave out the screen that asks for the plan, because every plan is one of that T3. The count of steps, the marks of the steps, the main buttons, Back, the back gesture and the place on which setup continues SHALL go by the screens that are left. No screen SHALL say then that this device is not connected, and Dusk SHALL NOT look for plans. A connected computer elsewhere changes none of that.

#### Scenario: Going on without T3
- **WHEN** somebody without T3 goes on from the connect screen
- **THEN** the screen for the tools opens as step 3 of 5
- **AND** no screen after it warns that this device is not connected

#### Scenario: Back
- **WHEN** they go back from the screen for the tools, with its button, the back gesture or a mark
- **THEN** the connect screen opens
- **AND** the mark of a screen they have seen after it opens that screen, without asking for T3 again

#### Scenario: Another computer is connected
- **WHEN** a computer elsewhere is connected and no T3 is on this one
- **THEN** setup leaves out the screen for the plan all the same

#### Scenario: T3 comes while setup is open
- **WHEN** T3 is set up on this computer while the connect screen is open
- **THEN** the screen for the plan comes next, and the count says six steps
- **AND** on a later screen the person stays where they are, and the count and the marks have the screen for the plan again

#### Scenario: Setup was left on the screen for the plan
- **WHEN** a setup continues that was left there, and no T3 is on this computer
- **THEN** the connect screen opens

#### Scenario: T3 is there and closed
- **WHEN** T3 is set up on this computer and does not run
- **THEN** setup asks for the plan, and the screens after the connect screen say that this device is not connected

#### Scenario: T3 was connected and is gone
- **WHEN** a setup continues on a computer whose T3 was connected before and is not there any more
- **THEN** it has the screen for the plan and the same warning, because something that was there is missing

### Requirement: The Workstreams Step Without T3
While no T3 is set up on this computer, the Workstreams step SHALL NOT speak of a plan that is missing and SHALL NOT offer to pick one. When there is no work yet it SHALL name only the tools that can bring some, and no thread to start in T3. What it counts is the person's own work alone.

#### Scenario: Work from a tool
- **WHEN** the person connected Linear and has no T3
- **THEN** the step shows the work from there, and no sentence on a plan

#### Scenario: Nothing yet
- **WHEN** nothing is connected
- **THEN** the step says that work comes up once GitHub, Linear or Plane is connected

### Requirement: Six-Screen First Run
On a new install Dusk SHALL show six screens in this order: sample inbox, connect T3, the plan for tidying, connectors, the operator's workstreams, then alerts and phone. Without T3 on this computer it SHALL leave out the screen for the plan, as "Without T3 Setup Asks For No Plan" says. The operator SHALL be able to go back, skip setup and finish later. Progress SHALL be stored on the server, so it survives a reload and a server restart and a phone sees the same state as a desktop. Choices SHALL stay a draft until the last screen commits them, except what counts at once: a machine or a tool that is connected, the choice for alerts in this browser, and what the operator changes in the list of workstreams. A write from a window holding an older version SHALL be refused.

#### Scenario: Interrupted setup
- **WHEN** the operator reloads the page on the third screen
- **THEN** onboarding opens on the third screen with the earlier choices kept

#### Scenario: Skipping setup
- **WHEN** the operator skips setup or presses Escape
- **THEN** the draft is not committed. Dusk drops the draft plan and agreement but remembers an explicit choice to go without a plan for reminders

#### Scenario: Existing install
- **WHEN** an install that already has synced cards upgrades
- **THEN** onboarding does not open by itself, and the operator can start it from Settings

#### Scenario: Replay from Settings
- **WHEN** the operator runs setup again from Settings
- **THEN** it starts on the first screen and saves nothing it is shown

### Requirement: Safe Sample Inbox
The first screen SHALL present invented cards that the operator can approve, answer by voice and hide. The voice answer SHALL be a rehearsal that records no audio. Nothing done there SHALL be sent, saved to the real inbox or passed to T3, and the screen SHALL make no request to the server.

#### Scenario: Approving a sample card
- **WHEN** the operator approves a sample card
- **THEN** the card shows what would happen next, and no message, thread change or stored card results

#### Scenario: Voice answer on any host
- **WHEN** the operator holds Space on the voice card, on a host with or without dictation
- **THEN** a sample transcript is queued, and no audio is recorded, uploaded or transcribed

### Requirement: Connect Screen on Live Machines
The connect screen SHALL list this device, every machine in Settings, Connections and every machine T3 links to. In a first run it SHALL connect them, and take a pairing link or code for another, through the same service as Settings. A replay SHALL read the live machines but SHALL NOT pair or change anything, and SHALL show sample machines only when no other machine is known.

#### Scenario: Connecting during setup
- **WHEN** the operator connects a machine on the connect screen
- **THEN** the screen says when it is connected or why it is not, and Settings, Connections shows the same

#### Scenario: Machine left out
- **WHEN** the operator goes on without a machine that is connected already or not
- **THEN** the machine stays as it was

#### Scenario: Pairing in a replay
- **WHEN** the operator opens the connect screen during a replay
- **THEN** nothing on it pairs or changes a machine

### Requirement: Setup Only Reads T3
Reading T3 for setup SHALL NOT change anything in T3, and the scan SHALL refuse any statement that could write. Background cleanup SHALL run the fixed rules without requiring a plan or another API key. After the person picks a plan, only a fixed-price plan can stand in for it. Room left SHALL affect the order among eligible plans.

#### Scenario: Operator leaves before the end
- **WHEN** the operator closes setup on the screen with their workstreams
- **THEN** the cards in the real inbox are unchanged and T3 has received nothing

### Requirement: Quiet Alerts and Phone Pairing
The last screen SHALL suggest alerts for asks that block an agent and for urgent failures, and SHALL leave routine agent turns muted. Whether this browser gets any is a choice of its own, as "The Last Screen Turns Alerts On" says. The committed choices SHALL decide which Tier-1 pushes are sent. Quiet hours SHALL be set in the operator's own time zone. The screen SHALL show how Dusk gets on a phone, with the code that `phone-access` describes.

#### Scenario: Default alerts
- **WHEN** the operator accepts the suggested alerts and turns alerts on
- **THEN** an ask that blocks an agent notifies the phone, and an ordinary completed turn does not

#### Scenario: A phone signs in during setup
- **WHEN** a phone signs in with the code while setup is open
- **THEN** the setup draft's version stays as it was, so the next choice saves
