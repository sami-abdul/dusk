## ADDED Requirements

### Requirement: The next card in the list opens
When the open card leaves the list, the Inbox SHALL open the card that stood right below it in the order the person last saw, or the nearest one above when none is left below, and SHALL scroll the list until the open card's row is in view. A card that replaces the open one in the same thread SHALL open instead.

#### Scenario: Done in the middle of the list
- **WHEN** a person marks the third card of a list done
- **THEN** the card that was the fourth opens, its row is marked and in view, and the rows above it stay where they are

#### Scenario: Last card of the list
- **WHEN** a person snoozes the last card of a list
- **THEN** the card above it opens

#### Scenario: An answer far down the list
- **WHEN** a person has scrolled down, answers a card, and the card leaves once the answer has arrived
- **THEN** the next card opens and its row is in view

### Requirement: Every list keeps its place
Each tab SHALL keep its open card and its scroll position for each workspace while the person looks at another, and a reload of the page SHALL bring back the tab, the workspace and the open card. Reopening a card SHALL show the Open tab with that card open.

#### Scenario: To Closed and back
- **WHEN** a person has scrolled down in Open with a card open, looks at Closed, and returns to Open
- **THEN** the same card is open and the list stands where it stood, and Closed started at its top

#### Scenario: Reload
- **WHEN** a person reloads the page with the last card of Later open
- **THEN** Later shows with that card open and its row in view

#### Scenario: Reload after the card was closed elsewhere
- **WHEN** a person had a card open in Open, answers it on another device, and the page loads again
- **THEN** Open shows, and a phone shows the list

#### Scenario: Reopen
- **WHEN** a person presses Reopen on a closed card
- **THEN** the Open tab shows with that card open

### Requirement: Rows make room at once
A row that leaves SHALL NOT keep its space while it fades, and headings SHALL move together with the rows. Choosing a row SHALL NOT change the height of any row. Another tab, workspace, thread or filter SHALL show its list without moving rows.

#### Scenario: The last card under a heading leaves
- **WHEN** the only card under Urgent is marked done
- **THEN** the card and its heading fade, and the rows below take their place without a gap and without words over words

#### Scenario: Another workspace
- **WHEN** a person presses another workspace
- **THEN** the list of that workspace is there at once, with no gap where cards of the other one stood

### Requirement: A notice names the action, the card and the way back
After Done, Snooze, Hide, Reopen or a batch of these, a notice SHALL say what happened and to which card or how many cards, and SHALL offer Undo. A notice about a card SHALL name it in quotes, so its name does not read as the result: by its headline, or by its thread where the headline is a state such as "Run failed". Undo SHALL put each card back exactly as it was, with its earlier tab, snooze time and closing note. In the Inbox it SHALL open the card, unless the person is selecting cards or has a file waiting to be sent. Undo SHALL stay possible with a key after the notice is gone, one action after the other, the last one first. A card that changed in the meantime SHALL stay as it is, and the notice SHALL say so.

#### Scenario: Undo after Snooze
- **WHEN** a person snoozes a card and presses Undo in the notice
- **THEN** the card is back in Open and open on the screen

#### Scenario: Undo of Done on a snoozed card
- **WHEN** a person marks a card in Later done and presses Undo
- **THEN** the card is back in Later with the same return time

#### Scenario: Newer question after Reopen
- **WHEN** a person reopens a card, its agent asks something new there, and the person presses Undo
- **THEN** the card stays in Open with the new question, and the notice says that it has changed since

#### Scenario: Answer to a failed run
- **WHEN** a person answers a run that failed
- **THEN** the notice says that the reply was sent and names the thread, and "Run failed" does not stand below it

#### Scenario: Batch
- **WHEN** a person marks two selected cards done
- **THEN** the notice says "2 cards marked done" and offers Undo

### Requirement: Hide offers a rule
Hide SHALL hide the open card at once, by its button, by its key and on a phone, for a card of this computer and of a linked machine alike, and SHALL ask nothing first. The notice SHALL then offer a rule that hides later cards too and SHALL say which: those of the card's thread, or without a thread those from its sender. Where the settings file has several workspaces, a rule by the sender SHALL keep to the card's, and the notice SHALL name the group that the card stands in. It SHALL offer none for a sign-in or an alert about a tool, for several cards at once, or where such a rule holds already. Once the rule is saved, the notice SHALL say what becomes of later cards and how many open ones went to Closed with it, and Undo SHALL take back the card and the rule together.

#### Scenario: Hide with one key
- **WHEN** a person presses X
- **THEN** the card is hidden, there is no rule, and the notice offers "Always hide this thread"

#### Scenario: Later cards
- **WHEN** a person takes that offer on a card of a linked machine, and the agent asks something new in that thread
- **THEN** the new card is in Closed and sends no alert

#### Scenario: Undo after the rule
- **WHEN** a person then presses Undo or Z
- **THEN** the card is back in Open and the rule is gone

### Requirement: A rule reads as a sentence
Settings SHALL list each rule as a sentence that names the thread, the sender or the words it goes by and says what it does, and SHALL NOT show the name of a field or an ID. A person SHALL be able to switch a rule off, to delete it and take that back, and to add a rule that hides cards by their words. The notice after each SHALL say what became of the cards in Open.

#### Scenario: A priority that holds for later cards
- **WHEN** a person gives a card of the thread "Nightly digest" high priority and opens Settings
- **THEN** it says "Cards from the thread “Nightly digest” get high priority."

#### Scenario: A thread of a hidden group
- **WHEN** a thread that has a rule is long gone and a person hides the group it stood in
- **THEN** Settings and Recent activity leave that rule out

#### Scenario: A task that starts a new thread each night
- **WHEN** a person adds a rule with words that stand in the cards of all these threads
- **THEN** the open ones and later ones go to Closed

### Requirement: Notices leave the work in view
A notice SHALL NOT draw or bend the page as it arrives. On a computer it SHALL NOT cover the list, the open card's actions or the reply field.

#### Scenario: Notice on a computer
- **WHEN** a notice arrives while the list and a card are on the screen
- **THEN** it stands in the sidebar above the sidebar's buttons, and every row, action and field of the Inbox can be pressed

### Requirement: A failed action is told in plain words
When Done, Snooze, Hide, Priority, Reopen or Undo fails, the notice SHALL say that the card was not changed, why in plain words, and SHALL offer to try again when trying again can help. It SHALL NOT show the browser's or the server's own error text for a lost connection.

#### Scenario: No connection
- **WHEN** a person marks a card done while the browser is offline
- **THEN** the notice says that the card was not marked done and that the device is offline, and offers Try again

#### Scenario: Somebody was faster
- **WHEN** a person marks a card done that was answered in T3 a moment before
- **THEN** the notice says that the card has just changed, offers no Try again, and the page shows the card as it is now

### Requirement: Listed keys work everywhere in the Inbox
Next and previous card, the tabs, the list filter, Done, Snooze, Priority, Hide, Open in T3, Undo and the list of keys SHALL each have a key, and each SHALL work in every tab where the action makes sense, in Select mode, with a filter on, and right after an answer. A key SHALL be held back only while a person types, or for a moment after a field they were typing in has gone. A key that is held down SHALL act on one card only. An action right after a new priority SHALL wait until that has gone through. A card that comes over the connection to T3 SHALL have the same keys for its actions and its reply as any other card, and the list of keys SHALL leave out what does nothing on the open card.

#### Scenario: After an answer from the keyboard
- **WHEN** a person sends an answer with Enter and the card leaves
- **THEN** J, K, E, the digits and ? work without a click or Esc

#### Scenario: Card of a linked machine
- **WHEN** a person presses P, X, E or R on a card that comes over the connection to T3
- **THEN** the priorities open, the card is hidden, it is marked done, or the caret stands in its reply

#### Scenario: List of keys on an alert
- **WHEN** a person presses ? while an alert is open
- **THEN** the list offers no priority, no Hide, no decisions and no reply

#### Scenario: The field goes while the person types
- **WHEN** a card leaves while a person is typing in its reply field
- **THEN** the letters that follow do nothing, and keys work again after a short pause

#### Scenario: A reply right after a menu
- **WHEN** a person presses P, Esc and R and types at once
- **THEN** the caret stays in the reply while the menu fades out, and all they type is in it

#### Scenario: Done right after a new priority
- **WHEN** a person chooses a priority and presses E before the server has answered
- **THEN** the card has the new priority and is marked done

#### Scenario: Held key
- **WHEN** a person holds E down
- **THEN** the open card is marked done, and the next one opens and stays

#### Scenario: Select mode
- **WHEN** a person presses J, Space and E in Select mode
- **THEN** the next row takes the focus, is ticked, and the ticked cards are marked done

### Requirement: The list filter says what is true
A filter without a hit SHALL say so once, with the words that were typed, SHALL offer the other tabs that do have a hit, and SHALL NOT look as if everything were done. Esc SHALL clear the filter. The open card SHALL stay open while a person types in the filter.

#### Scenario: Hit in another tab
- **WHEN** a person types a word that only a snoozed card contains
- **THEN** the list says that no open card matches, and a button shows the one in Later

### Requirement: Search finds the cards of every tab
Search SHALL find open cards, snoozed cards and the closed cards that the Closed tab lists, SHALL say where each one is, and SHALL open it in its tab. When it finds nothing it SHALL say that older closed cards are not searched. Pressing Enter on any result SHALL visibly do something.

#### Scenario: Snoozed card
- **WHEN** a person searches for a word in a snoozed card and presses Enter on it
- **THEN** the Later tab shows with that card open

#### Scenario: Many open cards match
- **WHEN** a person types a word that thirty open cards and one closed card contain
- **THEN** the closed card is in the list too

#### Scenario: Thread with an answered card
- **WHEN** a person presses Enter on a thread whose only card is closed
- **THEN** the Closed tab shows with that card open

#### Scenario: Thread of a machine that is away
- **WHEN** a person searches for a thread whose machine cannot be reached
- **THEN** its line says "Out of reach" and not that its agent runs

#### Scenario: Thread without a card
- **WHEN** a person presses Enter on a thread that has no card
- **THEN** Dusk opens the thread in T3 and says so, or says that the thread has no link

### Requirement: A row says what sets its card apart
A row SHALL name the thread and, apart from it, the machine when that is another one than the computer Dusk runs on. It SHALL show a deadline only when the card has one, and "Urgent" only where the heading above does not say it. In Later a row SHALL say when the card returns, and its deadline only when that passes before the return. In Closed a row SHALL show how long ago the card was closed instead of how long ago it was asked, and how it was closed unless the person simply marked it done. Later SHALL have the card that returns first at its top, and Closed the one closed last. The open card SHALL say the same in full, and SHALL say when its thread has a newer question with a way to go to it.

#### Scenario: Another machine
- **WHEN** a person has linked a laptop to the computer Dusk runs on, and a thread on each of them waits
- **THEN** the row of the one says the name of its thread and "Laptop" as two things, and the row of the other says only the name of its thread

#### Scenario: Later
- **WHEN** a person snoozes a card until tomorrow at 09:00 that was due yesterday
- **THEN** its row in Later says that it is back tomorrow at 09:00, and no longer that it is overdue

#### Scenario: Deadline before the return
- **WHEN** a person snoozes a card until tomorrow that is due today at 17:00
- **THEN** its row in Later says both

#### Scenario: Closed
- **WHEN** a person opens a card in Closed that they marked done at 14:30
- **THEN** its row shows the time since 14:30 and no deadline, and the card says that they marked it done and when

#### Scenario: Closed by an answer in T3
- **WHEN** a card closes because its question was answered in T3
- **THEN** its row in Closed says "Answered in T3"

#### Scenario: Many hidden cards
- **WHEN** a person marks a card done and then makes a rule, while more cards are hidden than Closed lists
- **THEN** the card they marked done stands at the top of Closed

#### Scenario: Newer question
- **WHEN** the thread of the open card gets a newer question
- **THEN** the open card says so, and a press opens the card of the newer question
