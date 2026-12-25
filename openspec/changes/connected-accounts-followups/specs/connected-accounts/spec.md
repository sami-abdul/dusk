## ADDED Requirements

### Requirement: Each Connected Account Is Read On Its Own
The server SHALL read each connected account on its own, with its own time limit and never with two reads at once, and SHALL show an account's items as soon as that account has answered. An account that is slow, refuses or fails SHALL NOT hold up another account, T3's asks or an alert.

#### Scenario: One slow account
- **WHEN** eight accounts are connected, three answer slowly and one refuses the sign-in
- **THEN** the items of the other four show at once, the slow ones show when they answer, and only the refused one is reported

#### Scenario: No window open
- **WHEN** no window is open, a tracker takes ten seconds to answer and a T3 thread asks something
- **THEN** the ask is filed and its alert goes out before the tracker has answered

#### Scenario: A read runs past its time limit
- **WHEN** a read is still running after its time limit
- **THEN** the account is not asked again until that read has ended

#### Scenario: A tool was just connected
- **WHEN** the person connects a tool
- **THEN** its items show within seconds and not at the next round

#### Scenario: A tracker item is changed while its tracker is slow
- **WHEN** the person closes or moves a Linear or Plane item and that tracker takes a minute to answer the next read
- **THEN** the change shows at once

#### Scenario: One account's answer cannot be stored
- **WHEN** an account sends something the database cannot hold
- **THEN** that account counts as failed and keeps its cards, and every other account and T3's asks are shown

#### Scenario: The first card of a day
- **WHEN** a new day starts and a tracker has not answered since
- **THEN** no card for that day is made from its stored items until it has answered or failed

### Requirement: A Service's Waiting Time Is Kept
When a service asks to be left alone for a while, or says when a limit that is used up starts again, the server SHALL NOT read that account before that time is over, also after a restart. It SHALL wait an hour at most, and a minute when the service does not say for how long. What was read before SHALL stay, the work of a new day SHALL show from it, and the tool's own row SHALL say why nothing new comes. Only a press of the person that is about this tool SHALL ask the service during that time. Another account that is connected there, or whose key the person puts into the settings file, SHALL be read at once. A limit SHALL be an alert only once it has lasted two hours, however long each wait was. A computer that loses its network while one tool waits SHALL raise no alert about another one.

The timer SHALL leave Plane alone after a read that took many requests, for ten minutes at most and not into a new day, so that its reads stay well below the 60 requests that Plane takes in a minute. A limit that Plane reaches in the middle of a read SHALL be waited out, so a large workspace comes whole. Workstreams reads for itself while a page asks for it, and keeps waits of its own.

#### Scenario: A limit that says when it starts again
- **WHEN** GitHub refuses a read because its limit is used up, names the time it starts again, and the server restarts in between
- **THEN** GitHub is not read before that time and is read as soon as it is over, and its row says until then that it asks to be read less often

#### Scenario: The person wants to know
- **WHEN** the person presses for a check of a tool that has asked for a wait
- **THEN** it is asked at once, and when its limit is still used up the tool stays connected and no alert says that its key is refused

#### Scenario: A limit that is reached again and again
- **WHEN** a service answers each read for two hours with its limit
- **THEN** there is one alert after those two hours, and none before

#### Scenario: A large Plane workspace
- **WHEN** a Plane workspace has so many projects that one read takes more requests than Plane takes in a minute
- **THEN** the read goes on after each wait and brings all of them, and the next one starts later

#### Scenario: A sign-in runs out during a read
- **WHEN** a sign-in that the server can renew runs out while its account is read
- **THEN** it is renewed and the person is not asked to sign in again

#### Scenario: Too many requests on a later page
- **WHEN** the second page of a read answers 429 with a waiting time
- **THEN** the items of the first page show, no card closes, and the next request goes out after the waiting time

### Requirement: A Bad Item Never Fails A Read
The server SHALL check every item on its own. An item it cannot use SHALL be skipped and counted in Health, what was stored for it before SHALL stay, and every other item of the read SHALL be shown.

#### Scenario: Linear issue without its last change
- **WHEN** one Linear issue comes without `updatedAt`
- **THEN** the sync succeeds, the other issues show, and Health says how many items could not be read

#### Scenario: Odd values in any tracker or message list
- **WHEN** an item is empty, or a field has another type than documented
- **THEN** only that item is skipped

#### Scenario: Linear says it could not read one issue
- **WHEN** Linear sends its list and beside it an error about one issue
- **THEN** that issue counts as not read, and the others show

#### Scenario: A mail without a text
- **WHEN** a question waits and a mail without a text follows it in the same conversation
- **THEN** the card of the question stays, unless the person answered in between

#### Scenario: A mail whose answer has nowhere to go
- **WHEN** a mail names an address for the answer that is no address
- **THEN** it counts as not read, and no answer to its sender is offered instead

### Requirement: An Incomplete Read Is Never Taken As Complete
A read that stopped early or could not name one of its items SHALL show everything it did read, SHALL close no card of what it could not read, and SHALL be shown as incomplete in Health and in the tool's own row. Cards in a part that cannot be read SHALL stay for as long as that lasts, also right after the key was replaced. While reads keep coming back with items without a name, or with a list longer than the server reads, the cards of missing items SHALL stay for the first 15 minutes of that and no longer, and a card SHALL close at once when the read says that its item is finished. A GitHub, GitLab or Jira list that is only longer than that is no fault, and its row SHALL say how many wait at least. A read that brought something SHALL raise no alert, as there is nothing the person could press. An account whose reads fail as a whole SHALL raise one once that has lasted 15 minutes. Both times SHALL go on over a restart, and SHALL start again for another account or after a gap of 15 minutes in which nobody read.

#### Scenario: First read is incomplete
- **WHEN** the first read of Linear misses items
- **THEN** the items that came show, and Health and the row of Linear say what could not be read

#### Scenario: A later page fails
- **WHEN** the second page of a list fails, on this read and on the next ones
- **THEN** the items of the first page show, and the cards of the others stay until their page is read

#### Scenario: One Plane project fails
- **WHEN** Plane answers for one project and fails for another
- **THEN** the items of the first show, those of the other stay as they were, and the row of Plane names the project it could not read

#### Scenario: A Plane project of others
- **WHEN** Plane lists a public project the person is not in and refuses what is in it
- **THEN** the project is left out without a word, and the person is not asked to sign in again

#### Scenario: A Plane project of the person refuses
- **WHEN** Plane says the person is in a project and refuses what is in it, or refuses it for every project
- **THEN** its items stay as they were, and the row of Plane says what could not be read

#### Scenario: No network
- **WHEN** several accounts are connected and none of them answers for 15 minutes
- **THEN** no alert is raised, as the computer has no network

#### Scenario: Restart in between
- **WHEN** an account has failed for ten minutes and the server restarts
- **THEN** its alert comes five minutes later, not fifteen

### Requirement: Workstreams Shows What A Tracker Could Give
Workstreams SHALL show every item that Linear or Plane could give, whatever else of that read failed. An open item that cannot be used SHALL be left out, and the page SHALL say how many there are. What only gives names to what is shown, such as labels, the people of a task and modules that no workspace goes by, SHALL cost no item when it is missing. An item SHALL NOT show in another workspace because the server could not learn where it belongs, and one that may be missing in a workspace for that reason SHALL be counted. When a part of a list did not come, the last whole list SHALL stand in for it for 15 minutes. For as long after a restart, the found list SHALL keep what it knew before beside what came. After that, or when there is none, what came SHALL show. The page SHALL say in both cases that the tracker could not be read. When the key is refused, the tracker asks for a pause or none of the person's projects can be read, the last list SHALL stay.

#### Scenario: A Plane project of others in Workstreams
- **WHEN** Plane lists a public project the person is not in
- **THEN** the person's own projects show, nothing in the other one is asked for, and the page does not say that Plane could not be read

#### Scenario: One Plane project fails in Workstreams
- **WHEN** Plane answers for every project but one, and there is no list from before
- **THEN** the items of the others show, and the page says that Plane could not be read just now

#### Scenario: One odd Linear issue in Workstreams
- **WHEN** Linear sends one open issue without its state, or without both its team and its project
- **THEN** every other issue shows, and the page says that one open task could not be read

#### Scenario: A guest in Plane
- **WHEN** Plane does not show the members to the person
- **THEN** every item shows, and one that somebody has is not shown as nobody's

#### Scenario: A long list stops in its middle
- **WHEN** the third page of the issues in Linear fails, and there is no list from before
- **THEN** the issues of the first two pages show, and the page says that Linear could not be read just now

#### Scenario: Half a list after a restart
- **WHEN** the server starts again and Linear sends the first page of the issues and not the next one
- **THEN** the found list has what came, and all else in it stays as it was before the restart until Linear sends the rest, for 15 minutes at most

#### Scenario: A key of an older Plane ends
- **WHEN** Plane refuses every project after the first one, does not say who is in them, and then refuses the list of projects too
- **THEN** the last whole list stays, and the page says that Plane could not be read just now

#### Scenario: An archived module in Plane
- **WHEN** a work item is in a module that Plane does not list any more
- **THEN** it shows under its project, as it does in the Inbox

#### Scenario: A tracker stops answering
- **WHEN** Linear or Plane stops answering in the middle of a read
- **THEN** the read asks for nothing more after three requests without an answer, and what came before shows

### Requirement: Each Tool Of Workstreams Is Read On Its Own
Workstreams SHALL read Linear, Plane and GitHub each on its own, and never one of them twice at once. Whoever asks for the work of the tools SHALL wait five seconds at most and get what is there by then. The very first list after a start may still wait up to a minute for linked machines. A tool that takes longer at its first read, or after a press on Check now, SHALL be named on the page until it has been read, and what is new there SHALL then show without another press. A tool that fails SHALL cost the others neither a row nor a request, and when it has nothing to show it SHALL be asked again within a minute. When one account is connected, changed or taken away, what the other tools brought SHALL stay.

A tool that asks for a wait and has work to show SHALL be left alone for that long, but for an hour at most, also when another tool is connected meanwhile. After a read that took many requests, the server SHALL leave Linear and Plane alone for up to ten minutes, so that its reads stay well within what each of them allows. A press on Check now SHALL ask at once in both cases.

Of Linear, the 1,000 issues that changed last SHALL be read and, when there are more, every open one up to 5,000. When there are more than that, what came SHALL show, and the page SHALL say that Linear could not be read whole. An issue that Linear calls a duplicate SHALL count as finished, in Workstreams and in the Inbox.

#### Scenario: One slow tool in Workstreams
- **WHEN** Linear answers at once and the first read of Plane takes two minutes
- **THEN** the work of Linear waits five seconds at most for Plane, the page says that Plane is still being read, and the work of Plane comes by itself

#### Scenario: A press while a tool is slow
- **WHEN** the person presses Check now, Linear answers at once and Plane takes a minute
- **THEN** what is new in Linear shows after five seconds at most, the page keeps the work of Plane from before and says that Plane is still being read, and what is new in Plane comes by itself

#### Scenario: One tool fails in Workstreams
- **WHEN** the first read of Plane fails and Linear answers
- **THEN** Plane is asked again within a minute, and Linear is not

#### Scenario: Another Plane account
- **WHEN** the person connects another Plane account
- **THEN** the work of the old one goes at once, and the work of Linear stays while the new one is read

#### Scenario: A long history in Linear
- **WHEN** Linear holds 6,000 issues, and 120 of them are open and have not changed for years
- **THEN** all 120 show, and the page does not say that Linear could not be read

#### Scenario: A large Plane workspace in Workstreams
- **WHEN** a read of Plane took 100 requests
- **THEN** the server reads it again after five minutes, or at once when the person presses Check now

#### Scenario: A duplicate in Linear
- **WHEN** an issue is closed in Linear as a duplicate of another
- **THEN** Workstreams counts it as finished, and the Inbox does not list it

### Requirement: Every Slack Conversation Gets Its Turn
The Slack reader SHALL ask for one thread at most once per reading window, SHALL keep room for a mention in a channel however busy the direct chats are, SHALL go on after a failed or limited history read where it stopped, and SHALL read group direct messages when the sign-in allows it.

#### Scenario: Busy direct chats
- **WHEN** four direct chats have new replies on every visit and someone mentions the person in a channel thread
- **THEN** the mention shows within the next two visits

#### Scenario: Group direct message
- **WHEN** a group direct message waits for an answer and the sign-in may read group messages
- **THEN** it shows like a direct message

#### Scenario: Sign-in without group messages
- **WHEN** the sign-in may not read group messages
- **THEN** direct messages and channels are read as before

### Requirement: A Closed Card Stays Closed
A card of a connected account that the person closed SHALL stay closed while the same item is still open at the service, however long that lasts, also after a disconnect, after another site or account was connected in between, and when the item has no link. It SHALL open again when an account lists the item that had missed it in a whole read since, as that is a new ask. A card that was open or snoozed when its account was disconnected or changed SHALL come back as it was. A card the person hid SHALL stay hidden. A closed or hidden card SHALL be deleted once its item was not listed for 30 days. Items that differ only in the letter case of their GitLab path SHALL keep separate cards.

#### Scenario: Another site and back
- **WHEN** the person closes a Jira or GitLab card, connects another site and then the first one again
- **THEN** the card stays closed

#### Scenario: Another person's account and back
- **WHEN** the person closes a GitHub card, connects another GitHub account and then the first one again
- **THEN** the card stays closed

#### Scenario: Two accounts that were asked the same
- **WHEN** the person closes a GitHub card, connects another GitHub account that lists the item too, that account loses it, and the first one is connected again
- **THEN** the card stays closed

#### Scenario: Closed long ago
- **WHEN** the person closed a card more than 30 days ago, its item is still listed, and the account is disconnected and connected again
- **THEN** the card stays closed

#### Scenario: Asked again
- **WHEN** a closed card's item is gone for the same account and later waits for the person again
- **THEN** the card opens again

#### Scenario: Asked again after another way in
- **WHEN** a closed card's item is gone, the person connects the same account with a key in place of a sign-in, and the item then waits for them again
- **THEN** the card opens again

#### Scenario: Snoozed over a disconnect
- **WHEN** the person snoozed a card until tomorrow, disconnects the account and connects it again today
- **THEN** the card is snoozed until tomorrow

#### Scenario: GitLab to-do without a link
- **WHEN** a closed card of a GitLab to-do without a link is read again after an upgrade
- **THEN** it stays closed

### Requirement: A Change Goes Out With The Account That Read The Item
Every change to a tracker item SHALL go out only when the account now connected is the one the item was read with, whichever screen it starts from.

#### Scenario: Account changed since the read
- **WHEN** the item was read with one account and another one is connected when the person closes it
- **THEN** nothing is sent and the person is told why

### Requirement: Due Alerts Are Checked Together
The server SHALL check all due alerts for this device's T3 with one read, and SHALL try an alert again on the next pass when its check or its read failed.

#### Scenario: Many due alerts
- **WHEN** ten alerts are due at once
- **THEN** one read checks them all

#### Scenario: The check fails once
- **WHEN** the check fails and the next pass can read T3
- **THEN** the alert goes out on that pass

### Requirement: Old Doubled Alerts Close After An Upgrade
An alert for an account that an older build filed twice SHALL close once the newer alert for the same account exists or the account reads well again.

#### Scenario: Old doubled Linear alert
- **WHEN** a database holds two alerts for one refused Linear sign-in
- **THEN** one of them is left after the first sync

### Requirement: Unreadable Saved Sign-Ins Are Explained
When the saved keys and sign-ins cannot be opened, setup and Settings SHALL say what is wrong and name both ways back, and Health and one card SHALL say which tools are not read and lead there. The server SHALL keep every tool in the list, and SHALL go on with everything that needs none of them. It SHALL NOT delete or replace the file without a press of the person.

#### Scenario: Key file missing
- **WHEN** the key that opens the saved keys and sign-ins is missing
- **THEN** setup and Settings name the missing file and the next step, Health and one card name the tools that are not read, and T3's asks keep coming

#### Scenario: Tools that need nothing from the file
- **WHEN** the file cannot be opened, Linear is connected with a key in it and GitHub through its own program
- **THEN** Linear is listed as not read now with its cards as they were, and GitHub is read as before

#### Scenario: A press that needs the file
- **WHEN** the person connects or disconnects a tool, or changes an item of one, while the file cannot be opened
- **THEN** nothing is sent or saved, and the answer says in plain words what is wrong and where to put it right

#### Scenario: The folder is put back
- **WHEN** the person puts the right files back while the server runs
- **THEN** the tools are read again without a restart and without a new sign-in, and the card closes by itself

#### Scenario: The folder is put back for a tool that needs it no more
- **WHEN** the files that are put back hold a key of a tool that the person has disconnected since, or connected without a saved key
- **THEN** that key is not used, and nothing asks for a new sign-in to it

#### Scenario: A new file
- **WHEN** the person presses for a new file
- **THEN** the old one stays in the same folder under another name, a new one is started, and each tool that lost its key asks for it in its own row

#### Scenario: A new file, with a tracker's key in its settings file
- **WHEN** the person presses for a new file and a tracker is read with the key in its own settings file
- **THEN** that tracker stays connected, and no card asks for a new sign-in to it

#### Scenario: The file opens again before the press arrives
- **WHEN** the press for a new file arrives after the old one can be opened again
- **THEN** nothing is moved

#### Scenario: One account cannot be read for another reason
- **WHEN** the server fails on one account before it has asked the service
- **THEN** only that account is reported, and its row does not go on saying that it is being read
