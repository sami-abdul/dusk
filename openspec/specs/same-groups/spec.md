# same-groups Specification

## Purpose
Which group a card, a conversation, a thread and a task stand in, how they follow a change, and how the groups are named, chosen and hidden on every screen.

## Requirements

### Requirement: One List Decides The Group
Every card, draft, thread, task and T3 project SHALL stand in the group that the list of workstreams gives it: the group of the workstream that its thread is in, or else the one whose whole name its title begins with, or else the one that its T3 project, repository or tracker project stands in, when that is exactly one. This SHALL hold for the threads of this computer and of every linked one. What the list does not know SHALL stand where the settings file files it. A repository or project that the settings file names itself SHALL stay where the file puts it, and a title SHALL take no thread over the border of a group that the file keeps apart. No other rule SHALL decide a group, so the Inbox, Comms, Settings and the Workstreams page never disagree. No group SHALL stand for a machine.

#### Scenario: A thread of a linked machine
- **WHEN** a thread on the linked machine "Studio" belongs to a workstream in the group "Acme"
- **THEN** its card stands in "Acme", as it would from this computer

#### Scenario: A thread in no workstream
- **WHEN** a thread is in no workstream and its repository stands in the group "Acme" and in no other
- **THEN** its card stands in "Acme"

#### Scenario: A title that begins with a group
- **WHEN** the settled thread "Acme: Services HQ" is in no workstream, and there are the groups "Acme" and "Acme: Services"
- **THEN** its card stands in "Acme: Services", and stays there when the person renames the group

#### Scenario: A repository in two groups
- **WHEN** the repository of such a thread stands in two groups
- **THEN** the card stands where the settings file files its title

#### Scenario: Two machines with the same project
- **WHEN** two machines each have a thread in the same repository
- **THEN** both cards stand in the same group

#### Scenario: A card that counts due tasks
- **WHEN** tasks of the groups "Acme" and "Northwind" are due in the same tracker
- **THEN** each of the groups has a card of its own with its own tasks, and with "Northwind" hidden no card counts or names a task of it

#### Scenario: A due task that is done
- **WHEN** a closed card counts a task of the hidden group "Northwind" that has since left the tracker
- **THEN** the card still leaves that task out

### Requirement: Cards Follow A Change
When the list changes, everything stored SHALL be filed again once, and open pages SHALL show it with the next event, without a restart. Filing again SHALL NOT open, close, reorder or alert anything, and SHALL NOT mark a card as changed or new. A card that comes out of a hidden group this way SHALL NOT alert for what it asked more than a minute before. While the list cannot say where a thread belongs, such as before its machine has sent anything, the thread and what it brought SHALL keep the group that the list gave them. The same SHALL hold for the first start after an update.

#### Scenario: The person moves a workstream
- **WHEN** the person moves the workstream "Patient app" from "Acme" to "Northwind"
- **THEN** its open and closed cards, the counts and the filter show "Northwind" with the next event, in the order they had

#### Scenario: The person dismisses a workstream
- **WHEN** the person dismisses the workstream "Patient app"
- **THEN** its cards stay in the group they were in, new asks of its threads go on coming there, and no card is opened, closed or alerted by it. Those of a duplicate stand in the group of the workstream it went into

#### Scenario: Out of a hidden group
- **WHEN** a workstream with an open ask goes from a hidden group to one that is shown
- **THEN** the ask is in the Inbox and no alert is sent for it

#### Scenario: A restart while a machine is away
- **WHEN** Dusk starts and the machine "Studio" does not answer
- **THEN** the cards of "Studio" stand in the groups they had

### Requirement: Before Anything Was Found
As long as the list has found nothing, everything SHALL stand as before, on a new install under Work and Personal. Once the list no longer has such a group, what stood there and has no other group SHALL stay under All and SHALL name no group.

#### Scenario: The first finding on a new install
- **WHEN** a new install with a thread, a chat and a card finds its first groups, and none of them is Work
- **THEN** Work leaves the menu, the card stands in the group of its thread, and the chat is still under All

### Requirement: The Same Groups On Every Screen
The menu, the phone, Settings, Command-K, Comms, the connectors and the form for a new thread SHALL call them groups and SHALL show the names and the order of the Workstreams page. All SHALL come first in the filter. The chosen group SHALL be in sight on a phone, also with more groups than fit beside each other and after a reload. It SHALL stay in sight when other groups come or go, but a row that a finger has moved SHALL stay where it is until another group is chosen. With fewer than two groups to show there SHALL be no filter, and everything SHALL be shown. The form for a new thread SHALL name the group of each project of every machine, and SHALL leave out those of a hidden group. No screen SHALL say workspace or context for a group.

#### Scenario: A renamed group
- **WHEN** the person renames the group "Acme" to "Acme Health"
- **THEN** every screen says "Acme Health", and a chosen filter on it stays

#### Scenario: More groups than a phone is wide
- **WHEN** the person taps a group that stands half outside the screen, and later opens Dusk again
- **THEN** both times the row stands so that the chosen group can be read in full

#### Scenario: One group
- **WHEN** one group is left to show
- **THEN** the menu and the phone show no filter, and the Inbox shows every card

### Requirement: A Filter Never Leads To An Empty Inbox
A chosen filter whose group went into another group SHALL follow it there. When the group is gone without that, or is hidden, the filter SHALL go back to All. This SHALL also hold after a reload. When the person hides the chosen group on the Workstreams page, and takes that back there or the server refuses it, the filter SHALL be on it again as soon as it shows. It SHALL stay on All when they went to another group or page before that, or press anything while the answer is on its way. The card that is open SHALL stay open when it goes to another group, SHALL then name that group, and SHALL give way once the person goes on. Text typed for a card, a conversation or a new thread SHALL stay.

#### Scenario: The chosen group is merged
- **WHEN** the filter is on "Acme site" and all that is in it goes to "Acme"
- **THEN** the filter is on "Acme"

#### Scenario: The open card goes to another group
- **WHEN** the filter is on "Acme", and the thread of the open card goes to "Northwind"
- **THEN** the card leaves the list and stays open with what was typed, and names "Northwind"

#### Scenario: The chosen group is hidden
- **WHEN** another window hides the group that the filter is on
- **THEN** the filter is on All, and the text typed under that filter is still there

#### Scenario: Hiding the chosen group is taken back
- **WHEN** the filter is on "Acme", and the person hides "Acme" on the Workstreams page and presses Undo
- **THEN** the filter is on "Acme" again

### Requirement: Hidden By Group
The switches in Settings SHALL list the groups of the page. A hidden group SHALL leave the lists, the counts, the activity, the live events and Comms, SHALL send no alert, and SHALL be read by no tidying plan, while its work goes on. Something without a group SHALL always be shown. A context that was hidden before the update SHALL stay hidden. An alert about the host, such as a broken connector, SHALL stay in the Inbox whatever is hidden.

#### Scenario: A new ask in a hidden group
- **WHEN** a thread in a hidden group asks something new
- **THEN** the card is stored, no alert is sent, and the card is there once the group is shown

#### Scenario: Done with a card of due tasks
- **WHEN** a card shows a due task of "Acme", another due task is in the hidden group "Northwind", and the person marks the card done
- **THEN** the card stays done whatever happens to the task of "Northwind", and that task comes up once "Northwind" is shown

#### Scenario: Hidden before the update
- **WHEN** a context of the settings file was hidden and Dusk is updated
- **THEN** the group with its name is hidden, and its cards are in no list

### Requirement: Groups In Comms
A draft that an agent wrote SHALL stand in the group of its thread. A chat, a mail and a call SHALL stand where the person sends the messages of that account, or else where the settings file files them. A person SHALL stay one row over all channels, and SHALL stand under each group that one of their conversations stands in.

#### Scenario: A chat and a draft
- **WHEN** Dana Reyes has a chat in no group, and a thread in "Northwind" wrote a draft to them
- **THEN** Dana is one row under All, and stands under "Northwind" too

### Requirement: What The Person Taught And Typed Stays
A taught rule, typed text, the history of what was sent and a conversation that was closed SHALL hold as before when groups change. A rule SHALL reach the same cards as before. A rule that hides cards SHALL stand in the group of the card it was made from, and Settings SHALL list it for as long as that group is shown, also while the rule is off.

#### Scenario: A rule and a moved workstream
- **WHEN** the person hid cards like this one, and the workstream then goes to another group
- **THEN** the same cards are hidden as before

#### Scenario: A rule in a shown group
- **WHEN** the settings file files a card under a hidden group, its workstream is in a shown one, and the person hides cards like it
- **THEN** Settings lists the rule, and the person can switch it off or delete it there
