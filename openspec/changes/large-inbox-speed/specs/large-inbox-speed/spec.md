## ADDED Requirements

### Requirement: Quiet When Nobody Looks
With 5,000 threads on a paired T3 and no page open, the server SHALL use under 1% of one core on average and SHALL do no work that only a page needs. Alerts, sends and closing of cards SHALL happen as they did before.

#### Scenario: No page open
- **WHEN** no page is connected and T3 writes nothing an ask depends on
- **THEN** the server builds no full state, and rewrites no stored row that did not change

#### Scenario: An ask arrives with no page open
- **WHEN** a thread asks for the person while no page is connected
- **THEN** the card is stored and its alert is sent as before

#### Scenario: A tool that checks by its own clock
- **WHEN** the 30-second sync runs, and the watch bridge said how its checks are less than five minutes ago
- **THEN** no program starts to ask it again, and Health says how old its line is. A person who presses Sync gets a new one. A bridge that said it does not run, or did not answer, is asked again by the next sync

### Requirement: Read Only What T3 Changed
On a host with a reader for T3's history, the server SHALL start it only after T3 wrote to its files, and SHALL read of a thread it knows only what T3 recorded as changed since, or more of the thread when a card needs what lies further back. It SHALL ask the questions that do not wait for each other in one start. Cards, drafts and threads SHALL be the same as after reading everything. It SHALL keep nothing from a read that failed, and what it kept SHALL file no card while the reader is known to fail. It SHALL read everything again when T3 changed its own tables, for another database file, reader or T3 profile, on a T3 that numbers no changes, when a person presses Sync, and at least once an hour.

#### Scenario: T3 writes nothing
- **WHEN** the 30-second sync runs, and T3's files are as they were at the last read that worked, which began two seconds or more after T3 wrote to them
- **THEN** it starts no reader, for an hour at most, except two small reads of the last 24 hours once in five minutes and the list of threads once in an hour. A device paired with itself also checks the reader once in five minutes

#### Scenario: T3 writes while Dusk reads
- **WHEN** T3 wrote less than two seconds before a read, or between two reads of one pass
- **THEN** the next 30-second sync reads what the first read may have missed

#### Scenario: One thread changes
- **WHEN** a message, run or step of one thread changes in T3
- **THEN** the next read takes that message, run or step along with the list of threads, in one start of the reader, and the card of the thread is as a new server would make it

#### Scenario: T3 does not name all that changed
- **WHEN** T3 trimmed its log past the last read, recorded a kind of change that Dusk does not know, or has more or fewer messages in a thread than its log accounts for
- **THEN** the same pass reads the messages of that thread again, as many as a new server would, and those of no other thread

#### Scenario: The reader masks IDs
- **WHEN** IDs in T3 look like keys to the reader, which then prints the same words for each of them
- **THEN** each step still counts for its own message, and a thread with such a message is read whole after every change

#### Scenario: Several questions at once
- **WHEN** a sync, the quick watch or an open conversation has several questions for T3's history at one moment
- **THEN** one start of the reader answers them, each as if it was asked alone, as long as they fit in what the reader prints and in one argument

#### Scenario: A start for several questions fails
- **WHEN** the reader cannot answer several questions in one start
- **THEN** it is asked each one alone in the same pass, and what can be read is read

#### Scenario: A busy computer leaves the reader no time
- **WHEN** a start for several questions runs out of time
- **THEN** the same questions go out in two starts, one after the other, and never in a start for each of them at once
- **AND** later questions like these go in two starts until both together are quick again, and in one start from then on

#### Scenario: A busy computer leaves the reader no time at all
- **WHEN** a second start of the same moment runs out of time too
- **THEN** no more is asked in that pass, every open card, draft, thread and agent at work stays as it is, and the next pass asks in smaller parts
- **AND** no alarm is raised, and the page says how old it is once that takes minutes

#### Scenario: Questions that never end
- **WHEN** some questions run out of time even in a start of their own
- **THEN** every later pass asks the others first and gets their answers, and asks those again one by one after them
- **AND** after five passes in a row without a result the next one shows what it got, and what it lacks counts as a read that failed

#### Scenario: An open conversation while T3 can be heard
- **WHEN** a page shows a conversation of this computer, and T3 says over the paired link that it wrote for other threads, or that the agent of this one used a tool
- **THEN** no reader starts for that page, and what the agent says next shows no later than before

#### Scenario: An open conversation while T3 cannot be heard
- **WHEN** the paired link is away, or T3 writes for two seconds without a word on it
- **THEN** the conversation is read from T3's history each time the page asks after T3 wrote, as on a computer without that link

#### Scenario: An open conversation could not be read whole
- **WHEN** the reader fails, or cannot say whether an agent works, or the paired link does not hold the thread of a closed card
- **THEN** nobody gets that answer a second time, and the page asks again as soon as T3 writes anything

#### Scenario: Agents only work
- **WHEN** a page is open, and T3 says over the paired link only how its agents get on
- **THEN** the reader looks every ten seconds for what may have changed, and pages with an open conversation hear of T3's writes as before

#### Scenario: Something a card may rest on
- **WHEN** T3 says over the paired link that an agent asks, answers, drafts or is done, that a person wrote, that a run failed, that a pull request of a thread was merged, that an agent with an open card said anything or began or ended a run, or something that Dusk cannot read
- **THEN** the reader looks a quarter of a second later, or 2.5 seconds after its last look when that is later, and the card shows, changes or closes no later than before
- **AND** after something that Dusk cannot read, one start of the reader says whether anything changed

#### Scenario: T3 cannot be heard
- **WHEN** the paired link is away, or T3 writes for two seconds without a word on it, or does not tell of a thread at work, or has not answered yet what an agent said last, or an ask waits for the reader, or the reader failed or was replaced
- **THEN** the reader looks every 2.5 seconds after T3 wrote, as on a computer without that link

#### Scenario: T3 leaves something out
- **WHEN** T3 goes on telling of its threads over the paired link, and does not say that it stored an ask
- **THEN** the card shows no later than ten seconds after the reader last looked

#### Scenario: Agents hand work on
- **WHEN** something changes only in threads that T3 keeps for what agents hand on
- **THEN** one start of the reader finds that nothing in the inbox can have changed

#### Scenario: T3 updates itself
- **WHEN** T3 comes back with newer tables
- **THEN** the next read takes the messages of every thread, and a T3 whose numbers went away is read without them in the same pass, with no alert about the reader

#### Scenario: The reader is checked
- **WHEN** a sync read T3 through the reader in the last five minutes, no read failed since, and no ask waits for it
- **THEN** the 15-second check of this device starts no reader of its own, and looks at the cards of paired machines as before

#### Scenario: The reader fails while T3 writes nothing
- **WHEN** the reader of a device paired with itself fails, and T3 wrote nothing since the last read
- **THEN** the first read that fails, five minutes later at most, makes the next check look, and the paired link keeps the cards until the reader reads again

#### Scenario: A send
- **WHEN** a person answers a card or sends a draft
- **THEN** the thread is read from T3 at that moment, whatever is kept

#### Scenario: The list of threads takes seconds
- **WHEN** a busy computer needs seconds to read the list of T3's threads
- **THEN** the sync goes by that list, and no other reader starts to ask which of its threads are open. One that is settled meanwhile is found by the next look

#### Scenario: A sync waits for something else
- **WHEN** a sync waited two seconds or more for another tool after it read T3
- **THEN** T3 is asked again which threads are open, and a card whose thread was settled meanwhile is closed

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
- **WHEN** a phone wakes within a few hours and its page connects again
- **THEN** the page gets what changed since the state it has and nothing twice, however many updates were sent to it while it slept, and shows the same as after a reload

#### Scenario: A slow network
- **WHEN** the state of a page that opens needs many seconds to arrive
- **THEN** the page waits for it and does not load it a second time over its live connection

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

### Requirement: An Open Conversation Goes On
A page SHALL show every new message of an open conversation, however long the conversation and whatever the IDs T3 gave its messages. When a read of it fails, the page SHALL keep what it shows and read again by itself, a moment later and then at longer distances of 30 seconds at most. It SHALL say so only when the second try fails too, and SHALL take that back once a read works. When the server refuses the conversation, the page SHALL say so at once and SHALL read it again only when something in it changes or the person asks.

#### Scenario: A long conversation
- **WHEN** an agent writes in an open conversation of many messages, and T3's IDs hold `%3A` and run to hundreds of characters
- **THEN** the new message shows, and older ones load when the person asks for them

#### Scenario: A computer that slept
- **WHEN** a read fails because the computer slept meanwhile, and the next one works
- **THEN** the page shows what is new and says nothing of the failure

#### Scenario: A person does not want to wait
- **WHEN** the page says that a conversation could not be read, and the person presses "Retry"
- **THEN** the button shows at once that it reads, and the line goes or stays as that read ends

### Requirement: An Answer Reaches An Older Question
An answer to an open question SHALL go out also when its agent wrote up to 3,000 messages since, whatever the IDs T3 gave them, as long as nothing in the thread answered, replaced or ended the question.

#### Scenario: An agent that went on
- **WHEN** a person answers a question after which its agent wrote more than 120 messages, and T3's IDs hold `%3A` and run to hundreds of characters
- **THEN** the answer reaches the agent

#### Scenario: Somebody else is faster
- **WHEN** a person answers an older question in T3 or closes its thread there, or the agent ends its work or takes the question back, while Dusk still looks for the question
- **THEN** no answer goes out from Dusk, and the person is told that nothing was sent

#### Scenario: The agent goes on meanwhile
- **WHEN** the agent writes more, or one of its helpers reports, while Dusk still looks for an older question
- **THEN** the answer goes out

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
