## Context

Measured on two real T3 versions, `0.1.17-nightly.20261217` and `0.1.18-nightly.20261223`:

- The same `commandId` twice, at once, later or after a restart of T3, gives one message and one run. The same `messageId` under a new `commandId` gives one message and a second run, so the agent reads it twice.
- A command T3 refused can be sent again under the same ID. A command it took answers the same for other words, so an edited text needs a new ID.
- A read of a thread returns only its newest messages, 38 to 52 in these tests. Behind them, out of order, come a few older ones, among them what the run they are from began with, and all that still waits for its run. The design of `real-t3-rig` says which. The run list holds the runs of the messages in the read and names the message that started each. A live stream begins with the whole thread.
- T3's list of threads gives the time a person last wrote to each one, and not the words.
- `t3 thread send` takes no ID. What it sends is stored as written by an agent, never as by a person.

Dusk makes a new command ID for every attempt, so a second attempt is a second message.

## Goals / Non-Goals

**Goals:**
- Fifty cards in a row with asks that move, a slow T3, a reload, two windows and a phone: no text lost, nothing sent twice, nothing sent to another ask.
- Less code than today.

**Non-Goals:**
- Sharing unsent text between a phone and a computer. Each browser keeps its own. Both see what T3 has.
- Exactly-once over the `t3` command, which only a device without a connection to its own T3 uses. There a person decides, as today.
- What a draft check refuses or asks. That stays as it is.

## Decisions

- **The browser holds the text until T3 has it, and repeats the same request.** The ID covers the whole way, so neither the connection to Dusk nor the one to T3 needs its own bookkeeping. Rejected: a queue on the server, because the browser would still need the same loop for the way to the server.
- **IDs come from the card, the request and the words.** The command ID and the message ID in T3 are made from the card's ID, the request's ID and the text, so a restarted server finds the same ones and a changed text is another message. The message ID is stored before the send.
- **A repeat looks before it sends.** The server reads the thread first. If the message is there, by ID, in the messages or the runs, the answer is success. Otherwise the ask is checked as on a first try. A read without the message does not prove that it never comes, because a slow T3 may still write it. So a refusal after an unanswered try still says that it may have arrived.
- **A reply keeps the way it went.** Its record says whether it went over T3's connection, under our ID, or through the `t3` command. A later try looks for it and repeats it over the connection alone. Only the person, after a look in the thread, may send it another way. One through the command is left to the person, because T3 gives that message an ID of its own. A connection that may only read is no way for a reply.
- **A reply waits a minute for a dropped connection.** Only a reply that never went out goes through the `t3` command after that. Rejected: the command at once, because a slow T3 then makes it unclear whether the reply arrived. Rejected: never the command, because a T3 whose interface changed would then block every answer. Answers to other machines never use the command, since it reaches this device's T3 only.
- **Every card is answered through the same three routes.** The card names the machine it came from. A card that a link keeps is answered over that link alone and under our ID, also on this computer, because only the link knows its ask. The route for one machine goes. Rejected: keeping it beside them, because each rule would then live twice.
- **The machine's own T3 says whether the ask still waits.** Dusk reads the thread there right before the send. An ask older than the messages T3 returns still waits when the last message the agent was sent, which T3 always returns, came before it. When another agent sent that one, the time in T3's list says whether a person wrote since. Rejected: T3's whole history over HTTP, because these two already say it.
- **An ask counts from when the agent finished it.** As a run ends, T3 gives the last messages of some agents the time of that end, and an answer from the middle of the run then looks older than its ask. An agent writes one message after the other, so it had finished each when it began the next. That is also the time T3 gave the message before. Rejected: from when the ask was begun, because what a person sent while the agent was still writing would close it unanswered. Rejected: the first time Dusk saw, because most threads are first seen long after their runs.
- **A failure that T3 reports counts from the end of its run.** When a run fails, T3 holds what waited for it, so what a person wrote in the middle of that run may never have reached the agent. Such a message does not close the card, and the run that waits with it is no sign that the thread went on. The person's next message starts both. Rejected: from when the agent wrote its own report, because the failure would then show no card at all.
- **An answer goes out for the words the person read.** The read right before the send shows the message with the ask. If it says something else by then, the answer waits, and that same read brings the card up to date, because T3's list may never tell of a message that was changed in place. Dusk can know of the change before a page does, so each answer also names the text its page showed, by its hash. Rejected: the items alone, because the agent can change what stands above them.
- **An answer that does not say what it is for needs its ask in sight.** After a long run nothing shows whether the agent has asked something else since. Own words quote their ask, or name it themselves, so they still go out. They do so once the agent wrote something after the ask or began another run, because T3 can leave the ask out while the agent only uses tools and says nothing. An approval, a default and words without a quote do not, because the agent would take them for whatever it waits for now. Rejected: refusing all of them, because a person could then not answer after a long run. Rejected: an approval with a quote, because a yes to a stale proposal can do harm that words cannot.
- **A message that leaves its ask open says so in its record, before it goes out.** To T3 a question back, or an answer to one of three items, is a person's message, so the link would take it for the answer and close the card. T3's list has only the time of a person's last message, so that time counts only when it cannot be one of these. Rejected: going by the words, as the history reader does, because the list has none.
- **A default and a confirmed draft of a card have one ID per ask.** Two windows that send the same thing send it once, on every machine. A default that went out through the `t3` command without an answer is refused, because T3 gives that message an ID of its own, until the person says that they looked and it is not there. Claiming it and writing it down is one step, so a crash between the two cannot block it.
- **The same words from a second window are one message while the agent has not answered the first.** That holds for cards of linked machines alone, where a question back or one choice of several has an ID per window. Dusk looks at the last message it sent on that same ask, whatever the agent wrote below it, because one that waits behind a run is followed by news of that run. An earlier one does not count: who says "Red" and then "Blue" again means "Blue". The quote of the ask does not count, since the second window may need one that the first did not. Rejected: for every message to a thread, because a person can mean "next" twice, and "Yes" to the next ask is another answer.
- **A refused message leaves the page last.** First what was typed in it is back in the box, each answer with the number of its question, and then the message goes. Until then a reload finds it where it was. A choice goes with its ask, so a refused one is made again.
- **A crash says what a lost answer says:** the message may have arrived, and the same request can be sent again. The next try looks for it first.
- **Undo names what its press did, and no ask.** The agent may ask the same again while the card is away, and Undo then brings the card back with the ask that waits now. A card that is open already needs nothing. Rejected: naming the ask, because Undo then fails for a card that only came back with a newer one.
- **Every failure says two things:** whether the message may have arrived, and whether the browser should repeat by itself. It repeats while T3 or Dusk cannot be reached or gave no answer. It stops when the ask moved, the card closed, T3 refused, or only the person can bring the machine back.
- **`localStorage`, one key per card's box and one per message.** Windows learn of changes from `storage` events. One window sends at a time, by a lock where the browser has one. Two senders are harmless, since the ID is the same. Rejected: `sessionStorage`, which loses text with the tab and lets two windows differ.
- **Lines are worked out, not stored.** The box keeps the ask its text was typed for. If the card's ask is another one, the line "The ask changed" shows. So no action can drop it or show the wrong one.
- **Messages of one card go one after the other.** One goes only when the one before it arrived. If one stops, those behind it wait for it.
- **Choices belong to their ask, words to the person.** On a newer ask the choices go, and an answer typed into a question moves to the box with the number its question had. Text whose place the person gave to another choice goes with that choice.
- **The pane never leaves under a person who is typing.** While the open card holds unsent text it stays on screen when it closes.

## Risks / Trade-offs

- Text stays on the computer's disk, in the browser, until it is sent or deleted. Secret values are not part of this and stay in memory.
- A message can go out long after Send, when T3 comes back. The server sends it only while its ask is still open.
- A message sent over the `t3` command that gets no answer may still arrive twice if the person sends it again without looking. The line says to look first.
