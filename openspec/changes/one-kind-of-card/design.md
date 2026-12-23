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

1. **One store.** Each ask a link reports becomes a row in `cards`, with the thread key `@machine/thread`. All routes, lists, alerts and pages read that row.
2. **Two readers, one builder.** The builder leaves the history reader's file and words the asks of both.
3. **Each table keeps what it knows.** `environment_asks` still decides from T3's messages whether an ask is open. Those rules are reviewed and stay. The row in `cards` keeps what the person did. News goes one way, from the ask to the row: opened, reworded, closed. A row the person finished, hid or snoozed is never opened by it, unless the thread asks something new.
4. **One reply path, two ways out.** The card routes ask one object for a thread's messages, its state, and to send. It picks the link or this computer's own functions by the thread key. The message ID sent to T3 comes from the card and the browser's request ID, so a second try is the same message to T3. T3 drops the copy.
5. **This computer.** When the history reader works, its row is the only one, as today, since it also knows pull requests, lanes and several open asks in one thread. Without it, the link's row is the card, with the same buttons. What the person did on the link's row moves to the reader's row if the reader comes back.

Rejected: a second table for what a person did to a linked ask. Every route, list, alert and rule would need a second version, which is the fault we have now. Rejected for now: the history reader's rule of several open asks per thread for linked threads. A linked thread shows the latest one, as today.

## When a person updates

- Each open linked ask gets its row once, with the ID its card had, so an alert that is already on a phone still opens it.
- An ask that alerted before the update is marked as alerted, so it does not alert again.
- Asks that closed before the update get no row, so Closed is not flooded.
- Rows of this computer do not change. An open old page can still send through the old route, which shares the guard against a second send.
- A row is filed once per ask. When Closed drops it after 30 days it does not come back.

## What a link cannot do

| | What the card says and offers |
| --- | --- |
| Machine asleep or off | that the machine cannot be reached and since when. Typed text stays. Done, Snooze and Hide work. Nothing is sent later on its own |
| Link that may only read | that this link may read but not answer, and a button to Connections. The rest works |
| T3 too old to be asked for the words | that the question is in T3, with a button that opens the thread there |
| Model, lane and file choices | shown only where they work |

## Risks

- The history reader's passes over `cards` must not judge a linked row. Each place that would is listed in the tasks, with a test.
- The clock of another machine may be behind. Whether an ask is new is decided by its ID and T3's order, never by comparing its time with this computer's.
