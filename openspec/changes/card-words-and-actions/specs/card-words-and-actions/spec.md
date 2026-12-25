## ADDED Requirements

### Requirement: Every Card Follows One Table
The web app SHALL take the name of a card's kind, who asks, the name of its link and the actions it offers from one table by kind of card. A card SHALL offer an action only when that action does what it says for that card. A card no agent can read an answer for SHALL have no answer rows, and a reply box only when what is typed there starts an agent.

#### Scenario: Open question
- **WHEN** an agent asks a question without a default, or with a bare "Default: none" or "Default: nothing"
- **THEN** the card offers "Answer" and "Not now", and no button to approve, take or override a default

#### Scenario: The agent waits
- **WHEN** an agent asks "Merge pull request 214?" with "Default: wait" or "Default: none, because main is red"
- **THEN** the card shows that default and offers "Approve default" first, then "Approve", "Answer" and "Not now"
- **AND** "Approve default" tells the agent that its default is fine, in the agent's own words, and to ask again only when something changes, and the question counts as answered

#### Scenario: Several questions, some with a default to wait
- **WHEN** a card holds five questions with a default, and three of them say to wait
- **THEN** each of the five offers "Approve default", and one button approves all five

#### Scenario: A default that reaches somebody or cannot be taken back
- **WHEN** the default of a question sends something to a person, spends money, gives an access or deletes something, at once or later by itself
- **THEN** the question offers "Approve default" as well, it is not among those that one button approves together, and the words that go out stand on the card before they are sent with a second press

#### Scenario: The agent changed its default
- **WHEN** the person approves "Default: wait", and the agent has asked the same with another default meanwhile
- **THEN** nothing goes out, and the card shows the new default

#### Scenario: A sign-in whose default is to wait
- **WHEN** an agent asks for a sign-in with "Default: wait" and the person approves the default
- **THEN** the agent reads that its default is fine, and nothing says that the sign-in was done

#### Scenario: One question with a default
- **WHEN** a card holds one question whose default can be undone
- **THEN** one button takes the default, and it sends at once

#### Scenario: Sign-in an agent needs
- **WHEN** an agent asks the person to sign in somewhere or do a task outside Dusk
- **THEN** the card offers "Done", "Answer" and "Not now", and nothing to approve
- **AND** with a default it offers "Approve default", "Done", "Something else" and "Not now"
- **AND** when the agent asked for one word to say after it, such as reply "filed", "Done" sends that word along

#### Scenario: Item from GitHub
- **WHEN** a card comes from a linked GitHub account
- **THEN** its link reads "Open on GitHub", it names the person who asks, and it has no answer rows

### Requirement: A Machine That Does Not Answer Is Named
While the server cannot reach the machine of an open card, the card SHALL say so by the name of that machine, since when it is out of reach, and what happens to an answer given now. It SHALL NOT use words that could mean that the question is too old to answer. The list SHALL say it only once the machine has been away for more than a minute, because a T3 that updates itself is gone for a moment. A machine that has to be connected again SHALL lead to where that is done.

#### Scenario: A computer that sleeps
- **WHEN** Studio has been out of reach since 14:05 and the person opens a card of an agent there
- **THEN** the card says that Studio has been out of reach since 14:05, and that an answer waits here and goes out by itself once it is back
- **AND** its row in the list says "Out of reach" beside the name of the machine

#### Scenario: T3 starts again
- **WHEN** T3 on Studio is gone for ten seconds
- **THEN** no row in the list changes

#### Scenario: A machine that refused the server
- **WHEN** T3 on Studio no longer lets the server in
- **THEN** the card says that Studio has to be connected again before it takes an answer, with a link to Connections
- **AND** its row in the list says "Connect again" and not "Out of reach", because Studio is there and only the person can let the server in

#### Scenario: A draft on a computer that sleeps
- **WHEN** Studio is out of reach and the person opens a draft of an agent there for somebody else
- **THEN** the card says to confirm a sent draft once Studio is back, because that press does not wait, and that what the person writes to the agent waits here and goes out by itself

### Requirement: A Thread Opens Where The Person Can Read It
A button that opens a thread in T3 SHALL lead to that thread on the device it is pressed on, or SHALL NOT be there. On the computer that runs the server it SHALL open T3's app when that is installed, and else T3's own page there. Beside the app the card SHALL offer the page of a machine that the T3 on this computer does not link to. On another computer it SHALL open T3's own page when T3 answers at the address that computer came to, or at another one on the same network, and else T3's page on the web. On a phone or a tablet it SHALL lead to T3's page on the web, from which T3's app takes the thread, and the card SHALL offer T3's own page beside it when T3 answers at such an address. The page of the T3 on this computer SHALL be used for the threads of a machine it links to and reaches, and the page of that machine for all others. A person SHALL be able to choose T3's page on the web for a machine. A page SHALL open in a tab of its own. Where nothing would open the thread, the card SHALL say which computer it is on.

#### Scenario: T3 in the browser
- **WHEN** T3 runs without its app, answers at `http://127.0.0.1:3773`, and the person presses "Open in T3" on that computer
- **THEN** the thread opens at that address in a new tab, and the tab with the card stays as it is

#### Scenario: T3's app
- **WHEN** T3's app is installed on the computer and the person presses "Open in T3" there
- **THEN** the thread opens in the app

#### Scenario: A thread of a linked machine
- **WHEN** the T3 on this computer links to Studio and the person opens a thread of Studio
- **THEN** the page of the T3 on this computer shows it, and nobody has to sign in to Studio to read it

#### Scenario: A thread of a machine that only the server is connected to
- **WHEN** T3's app is installed, and the person opens a thread of Studio, to which the T3 on this computer does not link
- **THEN** the card has two buttons: "Open in T3's app", and "Open T3 in the browser", which leads to Studio's own page

#### Scenario: On another computer
- **WHEN** the person opens a thread on a computer that came over Tailscale, and T3 answers at an address there
- **THEN** the thread opens at that address, and never at `127.0.0.1`

#### Scenario: On a phone
- **WHEN** the person opens the actions of a card on a phone that came over Tailscale, and T3 answers at an address there
- **THEN** "Open in T3's app" leads to T3's page on the web, from which the app takes the thread, and "Open T3 in the browser" leads to that address
- **AND** when T3 answers only on its own computer, there is one button, "Open in T3", and it leads to T3's page on the web

#### Scenario: T3 is closed
- **WHEN** the T3 on this computer has not answered for a minute and nothing else would open the thread
- **THEN** the card has no button "Open in T3" and says "In T3 on this computer"

#### Scenario: T3 is open and the server is not connected to it
- **WHEN** the T3 on this computer answers, but refuses the server's session, was never paired with it or was disconnected by the person
- **THEN** the card has the button, and it leads to T3's own page

### Requirement: Nothing Is Claimed That Did Not Happen
A notice or a closed card SHALL say "sent" only when a message went to an agent, and SHALL NOT call a card answered or completed because the person moved it away. Done on a card an agent waits on SHALL say that the agent was not told.

#### Scenario: Done on a question
- **WHEN** the person presses Done on a question of an agent
- **THEN** the card moves to Closed, nothing is sent, and the notice says that the agent was not told

### Requirement: Deadlines Come From The Agent
A deadline SHALL come from the agent's default or from its ask. When both say when, the earlier one SHALL count, and an answer needed now SHALL come first. A time that is part of what the agent asks about SHALL NOT become a deadline: a question about the time itself, about the past or about a wish SHALL give none, and in any other question only a time after "by", "before", "due" or "no later than" SHALL count, and only when the default names none. A default that agrees to the step in the question SHALL take the time named there. Options to choose from SHALL give no deadline. Every other sentence of the ask SHALL keep its time, unless it only tells when something else begins or comes back. A numbered question that names no time SHALL take a deadline the closing lines state for all answers.

#### Scenario: Now inside a question
- **WHEN** an agent asks "Round the tax once on the order total, or on every line as the shop does now?" with the default "once on the order total, at 22:05"
- **THEN** the card is due at 22:05 and does not say "Now"

#### Scenario: A weekly time inside a question
- **WHEN** an agent asks "Send this report to the team every Monday at 09:00?" with the default "yes, starting next Monday"
- **THEN** the card has no deadline

#### Scenario: A time to check
- **WHEN** an agent asks "Can you confirm whether the cafe closes by 18:00 on Friday?"
- **THEN** the card has no deadline

#### Scenario: The person is asked to act at a time
- **WHEN** an agent asks "Can you approve this today?" or writes "Rotate the key now."
- **THEN** the first card is due today, and the second says "Now"

#### Scenario: A stated deadline
- **WHEN** an agent asks "Can you approve the budget by 18:00?" or "Decision needed by 18:00: ship A or B?"
- **THEN** the card is due at 18:00

#### Scenario: The default agrees
- **WHEN** an agent asks "Deploy at 22:00?" with the default "yes"
- **THEN** the card is due at 22:00, and has no deadline when the default is "wait"

#### Scenario: Numbered questions
- **WHEN** an agent writes two numbered questions and closes with "Needs operator: decisions 1 and 2 above by 22:00"
- **THEN** both questions are due at 22:00

#### Scenario: Both lines name a time
- **WHEN** an agent writes "Which plan? Please answer by 22:00." and its default is "the small one, at 21:00"
- **THEN** the card is due at 21:00, and at 22:00 when the default says 23:00

#### Scenario: The ask names the day
- **WHEN** an agent asks "Deploy the new build on Friday?" with the default "deploy it at 10:00"
- **THEN** the card is due on Friday at 10:00

### Requirement: Times Without A Zone Are The Person's Own
A time without a zone SHALL be read in the zone the person saved with their quiet hours, or in the server's own zone when none is saved, by the clock that zone has at the moment of the deadline. A time with a zone SHALL keep it, whether an agent writes an offset, the name of a place or a short name. A short name that means the person's own zone where they live SHALL mean that one. A span of time SHALL count from its start, or until its end when it had begun by the time the agent asked. What is written after its end, such as the half of the day, the zone and the day in "1-3 pm ET on Friday", SHALL hold for the start too. When the person saves another zone, the open cards SHALL follow it.

The time of a message in a chat log or a mail SHALL be read the same way: as it says when it gives its offset, and on the person's clock when it names no zone. A mail that names only a day SHALL stay on that day. A clock Dusk writes in front of a mail SHALL be the person's own. When their zone moves the time of a message, it SHALL stay the same message: one that was archived or settled SHALL NOT come back, none SHALL count as new, and an older copy of a chat SHALL NOT take the place of a newer one. Logs of more than seven days ago are not read again and keep the times they have.

#### Scenario: A person in Berlin
- **WHEN** the server runs in Berlin and an agent writes "by 18:00"
- **THEN** the card is due at 18:00 in Berlin

#### Scenario: The clocks change before the deadline
- **WHEN** an agent writes "by Monday 18:00" on the Friday before the clocks change in Berlin
- **THEN** the card is due at 18:00 on the new clock

#### Scenario: A time with a zone
- **WHEN** an agent writes "at 18:00 UTC+8", "at 18:00 (UTC)" or "at 5pm ET"
- **THEN** the card is due at that moment, wherever the person lives

#### Scenario: A span of time
- **WHEN** an agent writes "today, 09:00-11:00"
- **THEN** the card is due at 09:00 in the person's zone, and "-11:00" is not read as a zone
- **AND** it is due at 11:00 when the agent asked at 10:00

#### Scenario: The person saves another zone
- **WHEN** the person finishes setup in a browser on New York time while Dusk runs on a computer on UTC
- **THEN** an open card that says "by 18:00" is due at 18:00 in New York from the next read on

#### Scenario: A chat log without a zone
- **WHEN** a line of a chat log says "2026-12-17 18:30" and the person lives in Berlin while Dusk runs on a computer on UTC
- **THEN** Comms shows the message at 18:30 in Berlin

#### Scenario: An archived chat after the person saved their zone
- **WHEN** the person archives that chat and then saves another zone
- **THEN** the message moves to its new time and the chat stays archived

### Requirement: The Reason To Wait Is Kept
When an agent's default is to wait, the card SHALL show it in the agent's own words, with the reason it gave.

#### Scenario: Wait, because
- **WHEN** an agent's default line reads "wait, because the old prices stay in search results for days"
- **THEN** the question shows that default as the agent wrote it, with the reason

### Requirement: Alerts Stay Until Their Cause Is Gone
An alert about a plan, an account, a machine or a reader SHALL say what stopped, since when and what that means for the person. When the repair is made in Dusk, one button SHALL lead to it, and else the card SHALL say where it is made. When looking again can find that it works, the alert SHALL offer Check again, which SHALL say what it found. An alert SHALL close when its cause is gone or was taken away, and only then, and the page SHALL say so when that happens while the person looks at it. It SHALL offer Snooze and SHALL NOT offer Done, Hide, Priority or an answer, and Dusk SHALL refuse Done, Hide and an answer from a page that still offers them. Its words SHALL NOT change while its cause stays the same, and Health SHALL use the same ones. A card that asks for a plan for tidying is about a choice and SHALL keep Done. So SHALL an alert that says only that nothing new came, because the person may no longer use what it is about.

#### Scenario: Plan signed out
- **WHEN** the Gemini plan is signed out
- **THEN** the card reads "Sign in to Gemini again", says since when, and stays until the plan works again

#### Scenario: Plan signed out on a linked machine
- **WHEN** a plan that was signed in on Laptop is signed out in T3 there for a minute
- **THEN** the card names the plan and Laptop, says where in T3 the person signs in, and closes once T3 calls the plan signed in or the person turned it off there

#### Scenario: A plan nobody ever used
- **WHEN** T3 lists a plan that was never signed in to
- **THEN** there is no alert about it

#### Scenario: Check again
- **WHEN** the person presses Check again and the plan is still signed out
- **THEN** the card says "No change yet" and when it was looked at
- **AND** it closes when the plan works

#### Scenario: A tool that refused
- **WHEN** GitHub no longer accepts the sign-in it was connected with
- **THEN** the card reads "Connect GitHub again", its button opens GitHub in Settings, and it closes once GitHub is connected again or removed

#### Scenario: A tool that does not answer
- **WHEN** GitHub has not answered for 15 minutes while other tools answer
- **THEN** the card reads "Nothing new from GitHub for a while", says since when, goes to the phone, and closes with the first answer

#### Scenario: A limit that was reached
- **WHEN** GitHub asks to wait because the limit for this hour is used up
- **THEN** there is an alert only if that lasts for two hours

#### Scenario: A computer without a network
- **WHEN** not one of three connected tools answers for an hour
- **THEN** no tool gets an alert

#### Scenario: Something the person no longer uses
- **WHEN** no WhatsApp message came for three days and the person presses Done
- **THEN** the card is closed, and comes back only after messages came again and stopped

#### Scenario: A program that was removed
- **WHEN** the program that said that the Gemini plan is signed out was removed from the computer
- **THEN** the card closes by itself once the computer was on for a day

#### Scenario: Several cards ticked
- **WHEN** the person selects cards to mark them done
- **THEN** alerts are not among the cards that can be ticked

#### Scenario: The bar over the app
- **WHEN** the Gemini plan is signed out
- **THEN** the bar over the app says "Sign in to Gemini again", as the card and Health do, and opens Health

#### Scenario: One project that refuses
- **WHEN** the key for Plane reads one project and is refused by another
- **THEN** there is no alert, Plane goes on being read, and Health says that not everything in it could be read

### Requirement: Tracker Changes Can Be Undone
Close and Tomorrow on a tracker item SHALL wait a few seconds with an Undo before they reach the tracker, and SHALL be sent when the person leaves the card or the page first. While the card is open its rows SHALL keep their places, and each changed row SHALL say what happened to it. A change the tracker refused SHALL say so and offer to try again.

#### Scenario: Undo a close
- **WHEN** the person presses Close on an item and then Undo within the wait
- **THEN** nothing reaches the tracker and the row is as it was

#### Scenario: A quick second press
- **WHEN** the person presses Tomorrow on one item and then Close on the next
- **THEN** no row has moved between the two presses, and each press acts on the item it was made on

### Requirement: Hiding Once Is The Normal Choice
Hide SHALL hide the one card. A rule that hides later cards SHALL be made only in a second step that names what it hides. The same SHALL hold for a priority that applies to later cards.

#### Scenario: Hide with one key
- **WHEN** the person presses X
- **THEN** that card is hidden, no rule exists, and the notice offers one for its thread

### Requirement: Rules Are Named And Can Be Overruled
A card hidden by a rule SHALL name the rule in words and SHALL offer to remove it. A card the person reopened SHALL stay open, whatever rules match it.

#### Scenario: Reopen a card a rule hid
- **WHEN** the person reopens a card that a rule hid and the next syncs run
- **THEN** the card stays open and the rule keeps hiding other cards

### Requirement: A Question Put Off Stays
A question answered with "Not now" SHALL stay open when the agent later says that it is done. It SHALL close when the person answers it, closes it or answers in T3, or when the agent asks something in its place.

#### Scenario: Third of three questions put off
- **WHEN** the person answers two questions, puts off the third, and the agent goes on and says DONE
- **THEN** the card stays open with the third question

### Requirement: A Closed Card Keeps Its Question
A closed card SHALL show what was asked and what the person answered.

#### Scenario: All answered
- **WHEN** the last question of a card is answered
- **THEN** Closed lists the card under its question, and the open card shows the question with the answer

### Requirement: A Changed Draft Is Reported With Its Words
When the person confirms that they sent a draft and had changed its text, the message to the agent SHALL carry the words that were sent.

#### Scenario: Edited before sending
- **WHEN** the person edits a draft, copies it, sends it and confirms
- **THEN** the agent reads the edited words

### Requirement: The One Who Asks Is Named
A message of an agent SHALL show the agent's name and logo. A card from an account SHALL show that account's name and logo. An agent's closing lines SHALL NOT show raw.

#### Scenario: Older message of an agent
- **WHEN** a conversation holds an older message that ends with "DONE", "Needs operator: none" and "Default: none"
- **THEN** the message shows without those lines
