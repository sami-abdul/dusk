## Where the two paths part today

| | This computer, through the history reader | Any machine, through a paired link |
| --- | --- | --- |
| Kept in | `cards` | `environment_asks`. Its cards are made new for each page load |
| Worded by | the closing-block builder: choices, default, deadline, kind, priority, draft | the raw text and the first line of the ask |
| What a person did | in the row: done, snoozed, hidden, priority, answers so far | nowhere, except that a reply closes the ask |
| Alerts, Closed, search, Undo, Select | read `cards` | a second alert list, and nothing for the rest |
| Shown by | `CardDetail` | `EnvironmentCard`, a text box |
| Answered by | `/api/cards/:id/reply`, `/decide`, `/take-default` with receipts and fresh checks | `/api/environments/:id/reply` |

They part at the store. Everything after it follows from that.

## How they become one

1. **One store.** Each ask a link reports becomes a row in `cards`. All routes, lists, alerts and pages read that row.
2. **Two readers, one builder.** The builder is `server/src/collectors/closing-card.ts`. It words the asks of both.
3. **Each table keeps what it knows.** `environment_asks` still decides from T3's messages whether an ask is open. Those rules are reviewed and stay. The row in `cards` keeps what the person did. News goes one way, from the ask to the row: opened, reworded, closed.
4. **One reply path, two ways out.** The card routes ask one object for a thread's messages, its state, and to send. It picks the link or this computer's own functions by the thread. The message ID sent to T3 comes from the card and the browser's request ID, so a second try is the same message to T3, and T3 drops the copy.

Rejected: a second table for what a person did to a linked ask. Every route, list, alert and rule would need a second version, which is the fault we have now. Rejected: the history reader's rule of that time for linked threads, several open asks for each thread. A linked thread shows the latest one, and since `asks-under-running-and-done` a thread of this computer does too.

## The conversation of a linked card

Every card opens in the same view. The two routes that give a page the messages of a thread look at its name. `@machine/thread` is read over that machine's link. A thread of this computer is read over its link too while the history reader fails, from the first read that fails.

- The newest messages come in one read. T3 also offers a longer list that leaves messages out. Dusk asks for the one without holes. What was said before comes in T3's own parts, as far back as the person goes. The newest messages wait eight seconds at most for the ones before them. When a part does not come, they show without it, and the page can ask again.
- T3 lists a message that waits for its turn with the newest ones, however long ago it was written. It says nothing about what was said since, so Dusk keeps it apart from the messages without holes and shows it where it was written. Once the agent begins with it, it stands there, as in T3.
- Both ways give the same lines: the same ones left out, such as a message that was taken back, in the same order, with the same cut for a very long one and its whole text on request.
- A message that waited stands where the agent began with it. T3 says when in the run of that message. The history reader keeps its written order, times, cuts and cursors for everything that judges and pages; each waited message carries when the agent began with it, a page brings along the held messages that began inside it, and the web app sorts by that time and drops doubles by ID. When a run is not readable, the message stands where it was written.
- Both ways hide the tokens and keys in a message. Over a link Dusk knows them by the form their service gives them. A web address keeps what it carries, since it leads nowhere without, except for a password or a token before its host. That counts for the text and the title of a card as well.
- A very long message comes cut, and whole when the page asks for it. T3 is asked each time, so the whole text has the words of now. The card of a very long question has its start, its end and a hash of all its words. The agent can change what is between them, so the page shows the whole text only when it has that hash, a review starts over when the hash changes, and an answer names it.
- The last eight conversations of a machine are kept in memory, never on disk, so that going back does not start over. T3 is asked for the newest messages at most once a second, however many pages look.
- A conversation is read back over four million letters at most, which is far more than a person reads. Then the card says so and names T3. A part has to begin before the one after it, by T3's own numbers. When a machine gives nothing older, the reading back stops, and the card says that the earlier messages did not come.
- T3 says when a thread changes, and a page that shows it reads again. So it does after news that Dusk cannot read, and after a whole list, since either may be about that thread.
- While the machine cannot be reached, the card keeps what it has, says so and reads on once the machine is back. A look that fails is tried again before an open card says it, about three seconds later, so a connection that comes right back moves nothing. What the history reader brings is up to date without the link, so its cards never say it.

A path that an agent of another machine names stays a path, with the name of the machine that has the file. On this computer the same path can be another file. The agents of this computer's own T3 name files that are here, so those show, with or without the history reader.

Rejected: a copy of the conversation in Dusk's database, because it would put the words of every thread on the disk a second time.

## Same ask or new ask

- A row found by the message it came from is the same ask. What the person did stays: done, snoozed, hidden, priority. It opens again only when the thread had closed it, never when the person had.
- Compare plain questions within their own group of turns. A report can remind the person about a waiting question without changing its card. A row matched by its words in another message of the same group is a question asked again. It stays one card. It opens as a new ask when the person had finished the earlier one, and stays as it is while it is open, snoozed or hidden. Except for reminders of moved or reopened questions, it names the message that is open now, so a hidden card that a person opens again takes an answer.
- Clocks of two machines are never compared to decide this.
- An answered card counts as finished since its answer went out, by this computer's clock, and for a repeated try since the first one. The agent may read the answer and ask again before Dusk has written it down. A repeat of an open list before the agent reads the reply keeps the answers and dates by point, even in a different order. Only a new point alerts.
- A failed run without words is named by the run, so a later failure is a new card. A later run that fails in the same words as an open card is news too: that card gets the new time and alerts again. A snoozed or hidden one stays as the person left it. So does one that they opened again although a rule hides it: it stays open, with its time and without an alert.
- One turn is one card. A run that failed and still ended with an ask gives the ask, and that card says that the run stopped and why.
- An ask that lists nothing is headed by the first words above its closing lines, or else by how its agent ended, such as "The run stopped". The name of its thread is no part of it, since a person can change that. The history reader finds the card of such an ask by its message.
- A report that says FAILED asks like any other closing block, by the history reader's rule, also when T3 says that its run ended well. It waits for the end of its run, since T3 may still call that run failed. Then the report is that failure's card, and it closes when a later run goes well.

## Why a run failed

T3 says it twice: the thread itself has an entry right before its run ends, and T3's list has it in the row of the thread a moment later. Dusk takes both, so the card and its alert have the reason from the first moment. A run that stops at once can be over, or say why, before Dusk follows its thread, so the entries that T3 lists then count as well.

- The words are the ones of `card-words-and-actions`: "The run stopped" with the reason. The list shows the first line of it, and the card all of it, up to 4,000 characters, after what was said last. T3 says these words and not the agent, so they stand under its name. An error is no Markdown, so it shows with each of its signs and lines.
- Nothing else that was said in the thread takes the place of the reason. For a run that stopped at once that was the task, which then stood there twice. When T3 gives no reason, the card says so. An older T3 that never gives one is not blamed for it.
- An entry counts when it is about the run itself, and once that run has failed. A single step, such as a question whose answer got lost, can go wrong before or after it without being why.
- A reason belongs to one run, and is gone once T3 tries that run again. T3 calls the entry of the earlier try cancelled, so one that it calls failed is always of the latest. A row that T3 sent before the run ended does not bring back the earlier reason.
- An older T3 whose list never says why says it in the thread alone. The stored card keeps that reason after a restart, as long as the run has the same end.
- When the agent ended with a report or a question, those words stay the card's, and the reason stands below them.
- On this computer the history reader files that report or question, and it does not know the reason. The link says it on the reader's card while it is open. A run without a word of its agent is no ask that the reader could find, so the link files its card, after the time that every ask waits for the reader.
- A plan that is used up names the time its limit ends. When T3 has the agent go on by itself then, nobody has to do anything, so that card has a normal priority and says "Goes on by itself" in place of "Needs you". When the agent has not gone on two minutes after that time, the card needs the person after all.
- A run that stopped without an ask leaves the person with "and now?". The box says it: "A reply starts the agent again". It does not while the limit that stopped the run still holds, since that would stop the agent again.

Rejected: showing the class or the code that T3 gives with a reason, because "provider_error" tells a person nothing that the reason does not.

## This computer, with and without the history reader

The reader can be absent, fail for an hour and come back. Both readers name a thread of this computer by its plain T3 ID, and a row is found by the message it came from before it is found by its words. The words alone are not enough: the link may not have the message before, and a deadline such as "today" depends on the time a reader takes for the message. The row keeps its ID, and with it Done, Snooze, Hide and priority. The page keeps a half-typed reply under that ID, in one place for both readers' cards.

- While the reader works, it keeps the rows of this computer. It also knows pull requests, lanes and several open asks in one thread.
- Once it has failed for ten seconds, the link keeps them all, so a person can answer them over the link. A single failed check moves nothing, since it is often only a busy moment.
- An ask that alerted by one way does not alert again by the other.
- An ask that the link closed by inference opens again, without an alert, when the reader still lists it.
- A newer run that failed in the same words, and that the reader has not brought yet, is not tied to the reader's card. It is still news when the link takes that card over.

Threads of other machines are named `@machine/thread`, as today.

## One machine, two routes, removed and paired again

Rows are named by the machine and not by the route, so two routes give one card. Removing a machine takes its cards off the list, and Closed says that the machine was removed. Pairing it again opens the ones that are still asked and that the person had not finished.

## When a person updates

- Each open linked ask gets its row once, with the ID its card had, so an alert that is already on a phone still opens it.
- An ask that alerted before the update is marked as alerted, so it does not alert again.
- Asks that closed before the update get no row, so Closed is not flooded.
- Rows of this computer do not change. The old route for one machine is gone, so a page from before the update that is still open gets an error for a reply to a linked card until it is reloaded.
- A row is filed once per ask. When Closed drops it after 30 days it does not come back.

## When an answer leaves over a link

The card says one of three things: sent, not sent, or not known yet. "Not known yet" is what a link that broke in the middle gives. It offers the same answer again under the same message ID, so T3 never holds it twice. A card has one answer on its way at a time, whichever way it goes. An answer is checked against the ask it was typed for. An ask that is older than the messages T3 still lists is checked by asking T3 for the thread itself, so it can be answered too.

## What T3 itself asks

A question that an agent asks with T3's own form is a request in T3, not a message. It has its own ID, its questions, and a state: open, answered, run out or taken back. T3 gives its words with the thread that Dusk already watches, so reading them costs nothing more.

- **One set of rules.** What counts as a complete answer, and what T3 gets for it, is one pure function in `packages/shared`. It follows T3's own page: a pick sends the choice's value, or its label when it has none, several picks go as a list, an own answer takes the place of the picks. The page uses it for its button, and the server for the command.
- **The page sends places, not values.** It says which choices of the list were picked, and the person's own words. The server finds T3's values in what T3 asks at that moment. So a token that the card hides cannot spoil an answer, and the page cannot make up a value.
- **Asked again right before it leaves.** The card carries T3's ID of the request and a hash over all that is shown and sent. The server reads the request from T3 again and sends only when it still waits and the hash is the same.
- **One answer for each request.** It is written down with the ask before it leaves, under the name that T3 gets for it. While nobody knows whether it arrived, every page shows it and offers that one again. T3 takes one name once. A refusal by T3 removes the note, so the person can answer again. A T3 that stops while it takes an answer gives no reason, and may have taken it. The server then reads the request again, and when it cannot, the note stays. So does a request that waits with other words by now, since the answer to the earlier words then did not count. T3 says yes to a name that it took before as well, and does nothing then. After a second try the server therefore reads the request once more and closes the card only when it no longer waits. When it still waits, T3 asks the same again, and the next press goes out under a new name.
- **What a person typed goes once T3 is done.** That holds too when the person closed the card before, and when the thread was archived or is gone. The note keeps only a hash of the answer, which is enough to tell later who gave it. A card shows a hidden token as a mark. When an own answer still holds such a mark, nothing is sent and the card says so, because the agent would get the mark as text.
- **T3 says how it ended.** T3 keeps the answers it got. When they are the ones that were written down, the card was answered here, otherwise in T3. The history reader hides tokens in them, so there the two are compared but for what is hidden. Without them the card says only that T3 no longer asks.
- **Done is only what a person did.** A card says "Done" when somebody answered or marked it as done. Every other end says "Closed" and why. Otherwise a person reads "Done" for a command that never ran, because T3 restarted while it waited for the approval.
- **A card waits for its words.** T3's list names a request a moment before its words are there. The card and its alert wait some seconds for them. When they do not come, or are of a kind Dusk does not know, the card says that the agent asks something in T3 and opens it.
- **Nothing leaves by itself.** A question that could not be answered keeps what was chosen, on that page. No default, no deadline and no tidying ever answers it.
- **This computer.** When it is paired with itself, the same way is used, also for the cards of the history reader. Without the link the same form goes through T3's own tool for agents, `t3_pending_request`. T3 does not let that tool answer for every thread, for example one with full access. Then nothing is sent, and the card says to answer in T3 or to connect this computer, or to allow answers when it is connected only to read. A T3 that is off or slow, or lets this computer in no more, is not that case, and the card says so. When T3 took the answer and still lists the question, the card stays open, says that T3 took it, and offers that one again until T3 is done.
- **One way in.** The server takes the answer to a question only from its form. A page that was open before an update sends a text instead. That goes nowhere, and the page says to load it again.

Rejected: a message to the thread where T3's tool takes no answer, because a message does not say which question it is for, and a second try could send it twice. Rejected: sending the values from the page, because the card hides tokens, and a hidden one would go to the agent. Rejected: the queue that keeps a reply until the machine is back, because a question can be answered by somebody else or run out in the meantime, and the person should see that first.

### An approval

An agent waits for leave to run a command, read a file, change files or reach something. T3 has the request in the same place as a question, and it is answered with the same command. What is different is what a wrong press costs.

- **The words are read when a person looks.** They are not in the store, the list, the title or the alert. The card has T3's ID, the kind and a hash of the words. The page asks the server for the words when the card is open, and the server asks T3. It asks again whenever something about the card changes, and when the person presses "Try again".
- **All of it or no answer.** T3 cuts some of these texts at 400 letters and does not say so. An approval that may be cut, one that says something Dusk does not know, and one longer than 60,000 letters can be read and answered in T3 alone. Everything else stands on the card to its end, without a part that opens or scrolls by itself.
- **Letter by letter.** The words are no Markdown. Each text of the agent has a frame that nothing else on a card has. Lines of code have numbers when there is more than one. A letter that does not show, or that turns the reading direction, has a mark with its number. A letter of another alphabet has one only inside a word that has Latin letters too, so a name in another language stays easy to read.
- **Whose folder it is.** The folder on the card is the one the agent's session works in. A command can run in another one. T3 then writes that below the command, in the same frame, so the line for the folder says that it is the agent's.
- **T3's own choices, of three.** T3 names five answers. Dusk gives three of them: leave once, leave for the rest of the session, and no. Leave for good stays with T3, since a person should see there what they gave. What an agent calls its choice, and what it warns of, stands beside it as the agent's words. An agent that has another name for its plain yes may not mean one time, so the button then says "Allow" and not "Allow once".
- **Read before pressed.** A press counts once the first word was in sight and the buttons were for a second. That is longer than the second press of a double click, and the next card opens where the answered one was. The buttons can be reached with the keyboard all the same, which brings them into sight. When the words change, the count starts again, and a line leads back to the start when that is out of sight.
- **A hash over everything.** The page sends the hash of all it showed: the words, the folder, the choices and what the agent calls them, and in its second half the time at which T3 asked. The server reads the approval from T3 again right before the answer leaves, and sends only when it is the same. The two halves tell apart whether the agent changed its words or asks the same again. T3 has the state of a request and its words in two places, and an agent goes on under the same ID. So the server reads the state first and the words after it, and takes no words that belong to a step which is over.
- **A reason goes with a no alone.** Only some agents take one. While it stands there the other buttons take no press, so nobody allows something with a note that never arrives.
- **Several steps under one ID.** One agent asks for leave step by step and keeps the ID. T3 then opens the request again, with a later time and mostly with other words. Over a link either of the two makes it a new step, whatever became of the card of the one before: the later time by the rule of the change `question-behind-a-form`, and other words by their hash. The card then opens and alerts again. The history reader has no such time, only when T3 last wrote the entry, and T3 also writes the same step again. So there a step in the same words counts as new only when it began after somebody answered the one before.
- **Nothing else gives it.** The card has no default and no deadline. The routes for a reply, a decision and a default refuse it. Marking many cards done only takes them off the list. No key gives it, and an alert has no buttons.
- **Who can press.** A program that runs as the person on this computer can open Dusk, and so it can press here too. T3's own command already lets such a program into T3, so this gives it nothing new.
- **T3 on this computer away.** The history reader still says what the agent wants, and hides tokens in it. The card shows that and offers no answer, since only T3 can say the words that an answer is for. As the reader hides tokens, its hash of the same words can be another one than the link's. So a closed card opens again for other words only when the same of the two read both.

Rejected: the words on the card in the store, with a mark, because a command can hold a password and a copy of it outlives the approval. Rejected: a second question "Are you sure?" for each press, because people learn to press it away, while the second before the first press costs nothing to somebody who reads. Rejected: a list of commands that count as harmless, because Dusk cannot know that.

### A sign-in, a key or a password

T3 has another card for these. It is an entry of the thread and no request: the list names only its ID, and the entry has the label, the reason, the link and the fields. A question whether another machine may be connected looks the same in the list and is shown the same way.

- **The words stay in memory.** The reason can hold a link or a code that signs somebody in. The server keeps them only with the connection they came over, and adds them to the open card when a page asks for the cards. The store, the list and the alert have the ID, the kind and the label without links and codes. After a restart the card is there at once with its line, and has the words again when the machine is.
- **Asked for by its ID.** Nothing promises that the newest part of a thread still holds an entry that waits. So the server asks T3 for that one entry, once for each connection. A thread read again without it never closes the card.
- **T3 says how it ended.** The state of the entry is the same for one that was declined and one that nobody answered. Its own field tells them apart, so the card does too. T3 stops asking after ten minutes unless the agent gave more time, at most an hour. It also stops when somebody writes to the agent meanwhile and when the agent is stopped, and says the same of all three. So the card says only that T3 stopped asking.
- **A link says where it leads.** The button has the host of the page as its words, and each link in the reason has its host beside it, with `http://` before it where the page is not encrypted. A link with a user name or a password before its host is no link here. Signs that turn the reading direction come out of all these words. A link and its host stand in one element that is read from left to right, so they always stay together.
- **Words are only words.** The reason has paragraphs, lists, tables and links, as in T3. A mark that the agent did not close stays there as it was written, since the address of a link can stand behind it. A web page or a file in it shows as text, and a picture as a link. So nothing in that card loads by itself.

What a person gives for it goes to T3 alone:

- **One way out.** The page hands it to the server in one request, and the server hands it to the T3 that asked, over the link, with T3's own call for it, `secrets.answerRequest`. That call needs the same right as a reply. T3 has no command and no tool for agents that takes it. So a card without such a link has no field, and says what to connect or to allow.
- **Asked again right before.** The card carries T3's ID of the entry and a hash over all that it shows and asks for. The server reads the entry again and sends only when T3 still waits and the hash is the same. That hash is in memory with the words, and never stored.
- **Nobody here keeps it.** Its text is in the field alone: not in the state of the page, not in its markup, not in a draft. The route has error sentences of its own, because a fault in reading a request can quote it, and so can what T3 says of an answer it cannot read. A machine that is away gets nothing later, since that would mean keeping it.
- **Empty from the press on.** The fields are empty from that moment on, and after five minutes out of sight. The text comes back into them only when T3 did not get it for certain, still waits for it, and the person is still there, so that a long key need not be fetched again.
- **Saved is what T3 says.** The card closes when T3 said yes, when its entry says that it was saved or declined, or when T3 knows of no such entry any more. When the link breaks after the answer left, the card says that nobody knows yet. T3 takes only the first answer, so the person can give it again.
- **Away is said at once.** The fields take a key only while the T3 that asked is there, also the one on this computer. Else a person fetches one and has nowhere to put it.
- **Who can read it.** T3 keeps an answer in one of two ways: in a private file that the agent can read, or so that the agent never sees it. The card says which one. An entry that names another way has no field here.
- **Others on the network.** Over plain http somebody on the same network can read along. The card says so before anything is typed, unless the page is on this computer or comes over Tailscale.
- **A press for the card before.** The next card opens where the answered one was. "Decline" therefore takes no press in the first moment, and "Save securely" needs text first.

Rejected: a read of T3 for each card that is opened, because the words come with the thread anyway and the card would be empty at first. Rejected: the words in the database behind a mark, because a copy of a link that signs somebody in then outlives the sign-in. Rejected: hidden fields that are marked as a password, because a browser fills in the one it keeps for this address, and as a new password, because a phone then offers to make one up.

## What a link cannot do

| | What the card says and offers |
| --- | --- |
| Machine asleep or off | that the machine cannot be reached and since when. Typed text stays. Done, Snooze and Hide work. An answer that could not leave stays under the card as not sent. It goes out when the machine is back and the same ask is still open, and can be changed or removed until then |
| Link that may only read | that this link may read but not answer, and a button to Connections. The rest works |
| T3 too old to be asked for the words | that the question is in T3, with a button that opens the thread there |
| Model, lane and file choices | shown only where they work |

## Risks

- The history reader's passes over `cards` must not judge a linked row. Each place that would is listed in the tasks, with a test.
- The cards are looked at every fifteen seconds. That is one query for all of them, so a full inbox costs no more reads than an empty one.
- The clock of another machine may be behind. Whether an ask is new is decided by its ID and T3's order, never by comparing its time with this computer's.
