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

Rejected: a second table for what a person did to a linked ask. Every route, list, alert and rule would need a second version, which is the fault we have now. Rejected for now: the history reader's rule of several open asks per thread for linked threads. A linked thread shows the latest one, as today.

## Same ask or new ask

- A row found by the message it came from is the same ask. What the person did stays: done, snoozed, hidden, priority. It opens again only when the thread had closed it, never when the person had.
- A row found by its words, with another message, is a question asked again. It stays one card. It opens as a new ask when the person had finished the earlier one, and stays as it is while it is open, snoozed or hidden. It always names the message that is open now, so a hidden card that a person opens again takes an answer.
- Clocks of two machines are never compared to decide this.
- An answered card counts as finished since its answer went out, by this computer's clock, and for a repeated try since the first one. The agent may ask the same again before Dusk has written the answer down.
- A failed run without words is named by the run, so a later failure is a new card. A later run that fails in the same words as an open card is news too: that card gets the new time and alerts again. A snoozed or hidden one stays as the person left it.
- One turn is one card. A run that failed and still ended with an ask gives the ask, and that card says that the run failed.
- A report that says FAILED asks like any other closing block, by the history reader's rule, also when T3 says that its run ended well. It waits for the end of its run, since T3 may still call that run failed. Then the report is that failure's card, and it closes when a later run goes well.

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
- **One answer for each request.** It is written down with the ask before it leaves, under the name that T3 gets for it. While nobody knows whether it arrived, every page shows it and offers that one again. T3 takes one name once. A refusal by T3 removes the note, so the person can answer again.
- **T3 says how it ended.** T3 keeps the answers it got. When they are the ones that were written down, the card was answered here, otherwise in T3. Without them the card says only that T3 no longer asks.
- **A card waits for its words.** T3's list names a request a moment before its words are there. The card and its alert wait some seconds for them. When they do not come, or are of a kind Dusk does not know, the card says that the agent asks something in T3 and opens it.
- **Nothing leaves by itself.** A question that could not be answered keeps what was chosen, on that page. No default, no deadline and no tidying ever answers it.
- **This computer.** When it is paired with itself, the same way is used, also for the cards of the history reader. Without the link the same form goes through the `t3` command.

Rejected: sending the values from the page, because the card hides tokens, and a hidden one would go to the agent. Rejected: the queue that keeps a reply until the machine is back, because a question can be answered by somebody else or run out in the meantime, and the person should see that first.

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
