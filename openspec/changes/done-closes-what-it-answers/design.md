## Rules

**A question closes with its answer.** An answer on a card closes that card when it goes out, and words typed in T3 close the question they name. So by the time the agent says DONE, the questions it answers are closed already, and a DONE has nothing left to say about the others. A count of answers that still wait for their DONE was the first idea. One DONE for two answers leaves such a count one off for good, and then it closes the wrong question.

**What a DONE still settles.**

- Everything, when all it answers is a typed question about how things stand, such as "What's left?". The agent was asked for the whole and named nothing.
- A question of its own run after which nobody wrote. The agent asked, went on in the same turn and finished.
- A question whose default was due, or a failure that asked for nothing, when no person's message led to this DONE. The agent took the default, or tried again.
- A question under which the person typed something in T3 that names none of several open questions. The talk is at the newest question then, so the words count as its answer once the agent is done with them.

**What a DONE answers.** T3 names a run on every message, of a person, of an agent and of T3 itself. A DONE answers the messages of its own run. Measured on both versions of T3 on this host: a message that waits in the queue stands before the DONE it has nothing to do with, and still carries another run than that DONE. One that restarts a turn carries the run of the message before it, and one DONE answers both. Where T3 names no run, a DONE answers what was written since the last closing lines.

**After a DONE the talk is over.** What the person types next in T3 is a new task as often as an answer. So a question that a DONE left open closes only by words that name it, or on its card. When the agent only answered a question back, the talk goes on.

**The thread is read with its cards.** A question that was closed on its card would otherwise stand in the way of a yes typed in T3 for good, because the reading counts two open questions where the person sees one. So the reading is told which questions closed or opened on their cards, and when, and takes these in with the messages by time. Cards beyond the limit of ten per thread are judged by the same reading.

**Nothing comes back with the update.** The time of the first start with this rule is kept in the store, also for a new inbox. What an agent wrote before is read by the old rule, by which a DONE closes the thread. Without that, old questions would come back in a wave, and with every first install.

**How far back a sync reads.** A sync reads 60 messages of a thread, and more when they hold no DONE. A DONE no longer proves that nothing older waits. It still ends the reading when the last sync began after the oldest of these messages: what is older was read then. When more than 60 messages came while Dusk was off, the sync reads on.

**A card opened again.** The card keeps the time it was opened by hand, and each step that closes a card asks for something newer. An answer, a DONE or a settled thread has a time of its own. A step that only puts away has none, so it leaves such a card alone: a rule, a merged pull request, a duplicate, the limit per thread, a source that reads differently. The reading of the thread opens the question again at that time, so an answer typed later still closes it. The time goes when the card is answered or asked anew. A health alert, a tracker card, an item of a linked service and a request of T3 follow their source, as before.

**Linked machines.** Dusk keeps the asks of a linked machine itself, and one question at a time per thread. A later closing block that asks for nothing closes that question only in the cases above. A card that is opened again opens its ask again. What T3 showed until then says nothing any more, only a message of a person or a new question after that.

## What stays

- One question at a time per thread on a linked machine. A second question takes the card of the first one away, and any words a person types in T3 count as the answer, also a question back. T3's list says that a person wrote before it shows the message. Without the history reader this holds for the threads of this computer as well. More than one would need another way to store linked asks.
- Words typed in T3 that name no question and were not typed under the newest one. They close nothing, and the card stays until it is answered or marked done.
- An agent that lists all its open questions again in each closing block. When the list gets shorter, the older one can stay beside the newer one until it is marked done.
- A draft that came without a question. It leaves Comms with the next DONE of the thread, as before.
- A default without a time. It never counts as due.
- A question whose default was due closes when the agent goes on by itself and says DONE, also when it did not take the default.
- A question more than 500 messages back when Dusk was off for all of them. A sync reads no further back.
- The clocks of two machines. The first start is noted by this computer's clock, and a linked machine's messages have their own. A clock that is minutes off moves the start by minutes.
