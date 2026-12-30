## ADDED Requirements

### Requirement: The Plan Comes Before The Work
Setup SHALL show its screens in this order: the sample inbox, T3, the plan for tidying, the tools, the person's work, then alerts and phone. When setup shows the plan step, it SHALL wait for the person to confirm a pick, keep the current plan or go on without one, even when plans are available. Without T3 it SHALL skip that step. The plans SHALL be read as soon as this device's T3 is connected, or once the person goes on without it.

#### Scenario: First run
- **WHEN** the person connects their T3 and goes on
- **THEN** the next screen asks for the plan, and the tools and the work come after it

#### Scenario: A later screen without a plan
- **WHEN** plans are listed, the person has given no answer on that step and presses the marker of the tools, the work or the alerts
- **THEN** nothing opens and nothing is recorded

### Requirement: A Half Done Setup Continues On A Fitting Screen
A setup in progress SHALL open on the screen it was left on, also when a build with another order of screens saved it. One that was left on the screen of threads, which stood before the plan, SHALL open on the plan. A window that an earlier build left open SHALL still save its place and its choices, and setup SHALL open on the screen it saved.

#### Scenario: Left on the screen of threads
- **WHEN** an earlier build saved a setup on its third screen, the threads, and this build starts
- **THEN** setup opens on the plan, with nothing picked, and the choices made before are kept

#### Scenario: Left on the tools
- **WHEN** an earlier build saved a setup on the tools screen after the person agreed to a plan
- **THEN** setup opens on the tools screen, and that plan is still picked one screen back

#### Scenario: Left on the last screen
- **WHEN** an earlier build saved a setup on the alerts screen
- **THEN** setup opens on the alerts screen, and Back shows the person's work

#### Scenario: A window of an earlier build saves its place
- **WHEN** a window that an earlier build left open goes on to its fourth screen, the plan, and is then loaded again
- **THEN** setup opens on the plan, not past it

### Requirement: Setup Shows What The Person Works On
The step after the tools SHALL show the workstreams that Dusk found, each under its group, with how many threads, pull requests and tasks it has. A number that is zero and a group with nothing in it SHALL be left out. As long as a number of threads shows, one sentence SHALL say which threads count, which stay out, and why. No row SHALL stand for a machine or a single thread. What the person took out of the list SHALL stand folded at the end: dismissed workstreams, each with its reason, and hidden groups. They SHALL be able to bring each back there.

When Dusk has not looked for workstreams yet, or the step opens while new threads or projects wait for a look or after a look that did not work, Dusk SHALL look. A plan that gave no answer SHALL NOT be asked again only because the step opens. The step SHALL say how far it is: that Dusk is reading, or that the plan is sorting, by the plan's name. While the plan sorts, the list that Dusk sorted without it SHALL be on screen, with the note that names can still change. The step SHALL follow the list by itself. A machine whose threads have not arrived and a tool that could not be read SHALL be named, since their work may be old or missing from the list. The main button SHALL lead on at any time.

#### Scenario: The plan has sorted the work
- **WHEN** the person agreed to "Studio Max", connected their tools and goes on, and the plan has answered
- **THEN** the step shows the group "Northwind" with "Online shop" and "Subscriptions" under it, each with its numbers, and says that Studio Max sorted them

#### Scenario: Fewer threads than T3 has
- **WHEN** the two T3 of the person hold 313 and 312 threads, and the row of "Online shop" says "12 threads"
- **THEN** the step says that only the person's own open threads count, since they say what the person works on, and not settled ones or those that agents started

#### Scenario: The plan is still sorting
- **WHEN** the step opens while "Studio Max" sorts the work
- **THEN** the list sorted without a plan is there, the step says that Studio Max is sorting and that names can still change, and Continue leads on

#### Scenario: The first look
- **WHEN** the step opens and Dusk has not looked for workstreams yet
- **THEN** Dusk starts to look, the step says so, and the list comes without a press

#### Scenario: A machine is still sending
- **WHEN** "Studio" is linked and has not sent its threads yet
- **THEN** the step names Studio and says that its work may be old or missing until then

#### Scenario: Look again with the keyboard
- **WHEN** the person reaches "Look again" with the keyboard and presses it
- **THEN** the button stays in its place while Dusk looks, and does nothing until that is over

#### Scenario: Nothing to show
- **WHEN** Dusk has looked and there is no work in T3 or in the connected tools
- **THEN** the step says that there is nothing yet and that workstreams appear by themselves, and Continue leads on

#### Scenario: The first look does not work
- **WHEN** Dusk has not looked for workstreams yet, and the look that the step asks for fails
- **THEN** the step says that they could not be found, not that there are none, and offers to look again

#### Scenario: The list cannot be read
- **WHEN** Dusk does not answer as the step opens
- **THEN** the step says that the list could not be read, offers to try again, tries again by itself once Dusk answers, and Continue leads on

### Requirement: The Person Puts The List Right In Setup
On the step itself the person SHALL be able to rename a workstream or a group, move a workstream to another group or to a new one, merge it into another one, and write a context for a workstream or a group. They SHALL be able to dismiss a workstream as out of date, as a duplicate of another one, or as wrong, and to hide a group. Each change SHALL be saved at once and count on every screen. After a move, a merge, a dismissal or hiding a group the step SHALL say what happened and offer to undo it. A change that is refused SHALL say why, and the list SHALL then show what is saved. A refusal SHALL stay in sight beside what works after it, until the person does something else. A newer list SHALL NOT replace a name or a context while it is typed, nor the list under an open menu: it shows once that is done. What is typed SHALL be saved before setup goes to another step, also by the back gesture, and a change or an Undo that is on its way SHALL be waited for. When one of them does not work, setup SHALL stay and say why. A context that could not be saved and stands open SHALL be sent again as the person goes on, as it stands there by then. As long as one is not saved, setup SHALL stay once and name it, the next press SHALL lead on, and the text SHALL stand in its field when the person comes back. A context of a workstream that is no longer in the list SHALL hold nobody up.

Every change SHALL work by keyboard alone and by touch. A tap beside an open menu SHALL close it and do nothing else. The keyboard SHALL stay with the workstream that was changed. When that one left the list it SHALL stand on the next one, so that a person can go through a long list without looking for their place. A replay of setup SHALL show the list and SHALL NOT change it.

#### Scenario: A better name
- **WHEN** the person presses the name "Online shop", types "Web store" and presses Enter
- **THEN** the row says "Web store", the name is saved, setup stays on the step, and the name stands at every later look

#### Scenario: Two that are one
- **WHEN** the person merges "Billing" into "Mobile app"
- **THEN** "Billing" is gone, "Mobile app" has the numbers of both, the step says that Billing is part of Mobile app now, and Undo brings it back

#### Scenario: Several that are over
- **WHEN** the person dismisses "Old website" as out of date with the keyboard
- **THEN** the row is gone, the step says so with Undo, and the keyboard stands on the next workstream, where the same keys dismiss that one

#### Scenario: One that is there twice
- **WHEN** the person dismisses "Shop" as a duplicate and picks "Online shop"
- **THEN** everything of "Shop" is in "Online shop", and "Shop" stands at the end of the list with that reason

#### Scenario: One comes back
- **WHEN** the person unfolds what they took out of the list and brings "Old website" back
- **THEN** it stands in its group again

#### Scenario: What it is about
- **WHEN** the person picks "Add context" in the menu of "Online shop", writes two lines and goes on to the next step
- **THEN** both lines are saved with "Online shop", and Dusk reads them when it sorts

#### Scenario: Another window merged it away
- **WHEN** the person renames a workstream that another window merged into another one
- **THEN** the step says that it is no longer in the list, and shows the list as it is

#### Scenario: The plan answers while a name is typed
- **WHEN** the plan's list arrives while the person types a name
- **THEN** the field stays as it is, and the new list shows once the name is saved or left

#### Scenario: Back with a name half typed
- **WHEN** the person types a name and goes back with the gesture of their phone or the button of their browser
- **THEN** the name is saved and the tools open, and when the name is refused, the step stays and says why

#### Scenario: Continue pressed with a refused name
- **WHEN** the person types a name that is taken already and presses Continue without leaving the field first
- **THEN** setup stays on the step and says why the name was not saved, however fast that answer comes

#### Scenario: Continue with a context that was not saved
- **WHEN** the context of "Online shop" could not be saved, and the person presses Continue
- **THEN** Dusk sends it again and goes on once it is saved, or else stays, says why and goes on at the next press

#### Scenario: A context that was corrected
- **WHEN** the context of "Online shop" could not be saved, and the person changes its words and presses Continue
- **THEN** only the changed words are sent, and setup goes on once they are saved

#### Scenario: Another context after one that was not saved
- **WHEN** the context of "Billing" could not be saved, and the person writes one for "Online shop" and goes on
- **THEN** the one of "Online shop" is saved, setup stays once and says that the one of "Billing" is not, and its field stands open again

#### Scenario: A context of something that was dismissed
- **WHEN** the context of "Old website" could not be saved, and the person dismisses "Old website" and presses Continue
- **THEN** setup goes on

#### Scenario: Undo and Continue at once
- **WHEN** the person presses Undo and Continue right after it, and the change cannot be taken back any more
- **THEN** setup stays on the step and says so

#### Scenario: Undo while a name is typed
- **WHEN** the person moved "Online shop", types a new name for "Billing" and presses Undo
- **THEN** "Online shop" is back in its group, and the new name of "Billing" is saved

#### Scenario: Undo that does not work while a name is typed
- **WHEN** the person moved "Online shop", types a new name for "Billing" and presses Undo, and only the name can be saved
- **THEN** the step says both: that the move could not be taken back and why, and the new name of "Billing"

#### Scenario: A tap beside the menu
- **WHEN** the menu of "Online shop" is open on a phone, and the person taps its dots again, or Continue
- **THEN** the menu closes, nothing under the finger is pressed, and setup stays on the step

#### Scenario: A replay
- **WHEN** the person goes through setup as a preview
- **THEN** the list is there without names to press or menus, and the step says that nothing changes here

### Requirement: Setup Says Why No Plan Sorted The Work
Without a plan the step SHALL say "Without a plan, Dusk can only sort by T3 project. You can add one later in Settings." and SHALL have a button that goes back to the plan's step. It SHALL say so as soon as a list sorted without a plan is there, also when Dusk does not name the reason yet. When a plan is picked and it is gone from T3 or cannot run here, or the person has not agreed that it sorts their work, the step SHALL say that and have the same button. When tidying is off, or the plan is out of room or did not answer, the step SHALL say so, with what helps. When a plan sorted the list before and cannot sort it now, that list SHALL stay, and the step SHALL say why it is the one from before, not that the look did not work. The step SHALL go on saying so while Dusk looks again, and after looks that nobody asked for, until a plan has sorted the list. It SHALL NOT repeat a reason from before the person came to the step.

#### Scenario: No plan
- **WHEN** the person went on without a plan and comes to the step
- **THEN** the step shows the list by T3 project, says so in that sentence, and its button opens the plan's step

#### Scenario: The plan is gone
- **WHEN** the person agreed to "Studio Max", and T3 no longer has it as the work is sorted
- **THEN** the step says that the plan is no longer in T3 and to pick another one, not that there is none, and its button opens the plan's step

#### Scenario: Look again with a plan that is gone
- **WHEN** the step says that "Studio Max" is no longer in T3, and the person presses "Look again"
- **THEN** it goes on saying so while Dusk reads, and at no moment that there is no plan

#### Scenario: Look again with a plan that is out of room
- **WHEN** "Studio Max" sorted the list, is out of room now, and the person presses "Look again"
- **THEN** the list stays as Studio Max sorted it, and the step says that the plan is out of room and that this is the list from before

#### Scenario: A plan from an earlier build
- **WHEN** the person agreed to "Studio Max" in a build that did not say what sorting sends
- **THEN** the step says that Studio Max has no yes for sorting yet, and its button opens the plan's step

#### Scenario: The plan is out of room
- **WHEN** "Studio Max" is out of room as the work is sorted
- **THEN** the list is sorted without it, and the step says why and when it is tried again
