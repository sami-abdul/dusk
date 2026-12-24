## Rules

**A question closes with its answer.** An answer on a card closes that card when it goes out, and words typed in T3 close the question they name. So by the time the agent says DONE, the questions it answers are closed already, and a DONE has nothing left to say about the others. A count of answers that still wait for their DONE was the first idea. One DONE for two answers leaves such a count one off for good, and then it closes the wrong question.

**What a DONE still settles.**

- Everything, when all it answers is a typed question about how things stand, such as "What's left?". The agent was asked for the whole and named nothing.
- A question of its own run after which nobody wrote. The agent asked, went on in the same turn and finished.
- A question whose default was due, or a failure that asked for nothing, when no person's message led to this DONE. The agent took the default, or tried again.
- A question under which the person typed something in T3 that names none of several open questions. The talk is at the newest question then, so the words count as its answer once the agent is done with them.

**What a DONE answers.** T3 names a run on every message, of a person, of an agent and of T3 itself. A DONE answers the messages of its own run. Measured on both versions of T3 on this host: a message that waits in the queue stands before the DONE it has nothing to do with, and still carries another run than that DONE. One that restarts a turn carries the run of the message before it, and one DONE answers both. Where T3 names no run, a DONE answers what was written since the last closing lines.

**After a DONE the talk is over.** What the person types next in T3 is a new task as often as an answer. So a question that a DONE left open closes only by words that name it, or on its card. Words name it when each topic word in them is one of the question's own: "Blue for the header" does, "Blue for the header, and look at the logs" does not. The very words that a question asks for name it too, such as "ship it" after: Reply "ship it" to release. They do so only while the agent asked nothing else since. Words that name a question left open, and none of the talk, close no newer question either, also when they say more than that: "Red for the label, and look at the logs" leaves both cards. When the agent only answered a question back, the talk goes on.

**Words typed under the newest question.** They count for it when they name no other one, once the agent is done with them: with the DONE of their own run or of a later one. A DONE to an answer on another card, behind which they still wait, says nothing about them. A plain thanks counts for nothing. "Go ahead" does, because that is an answer.

**The thread is read with its cards.** A question that was closed on its card would otherwise stand in the way of a yes typed in T3 for good, because the reading counts two open questions where the person sees one. So the reading is told which questions closed or opened on their cards, and when, and takes these in with the messages by time. A card that closed with its pull request closes only the question it showed: that close carries the time a sync saw it, and the agent can have asked the same again before that. Cards beyond the limit of ten per thread are judged by the same reading.

**Nothing comes back with the update.** The time of the first start with this rule is kept in the store, also for a new inbox. What an agent wrote before is read by the old rule, by which a DONE closes the thread. Without that, old questions would come back in a wave, and with every first install.

**How far back a sync reads.** A sync reads 60 messages of a thread, and more when they hold no DONE. A DONE no longer proves that nothing older waits. It still ends the reading when an earlier sync read the thread whole and began after the oldest of these messages: what is older was read then. That time is kept for each long thread. So when more than 60 messages came while Dusk was off, or the read of the older ones failed, the next sync reads on in that thread, and in no other. It also reads on, each time the thread changes, while a question from before these 60 messages waits: a yes typed under it, and the message that led to a DONE, can lie in between. The same holds for a thread with a question that the limit left out and that has no card yet. When a reading begins in the middle of the run that ends with a DONE, it does not show who led to that DONE. Then a default that was due closes nothing.

**A card opened again.** The card keeps the time it was opened by hand, and each step that closes a card asks for something newer. An answer, a DONE or a settled thread has a time of its own. A step that only puts away has none, so it leaves such a card alone: a rule, a merged pull request, a duplicate, the limit per thread, a source that reads differently. The reading of the thread opens the question again at that time, so an answer typed later still closes it. The time goes with the answer. When the agent asks the same again, the card shows the newer question, a DONE is weighed against that one, and what only puts away still leaves the card alone: the person wanted to see it, and nobody answered it since. A health alert, a tracker card, an item of a linked service and a request of T3 follow their source, as before.

**A card that holds a draft and asks for more.** It stays open when its draft is confirmed or sent back in Comms, as it did when the draft was archived there. Nobody answered the rest. A card asks for more when it has more points than its message has drafts, so two points for two drafts still close with the first one, and the second draft waits in Comms.

**Linked machines.** Dusk keeps the asks of a linked machine itself, one question at a time per thread. A later question still takes the place of the one before. A closing block that asks for nothing closes a question in two cases: the agent wrote both in one go, or it went on by itself after the default was due. RUNNING never closes one. Two kinds of messages are no answer: a prompt that T3's scheduler sends, which T3's own list does not count for the person either, and an answer from Dusk to another card of the thread. When a run fails after the agent went on from an open question, the failure shows beside the question, not in its place.

**A linked card opened again.** Its ask opens again, whatever closed it, and keeps the newest time T3 showed on its thread. After that only a message of a person from after that time closes it, or its thread leaving T3's list. A DONE and a new question do not, because on this way nothing tells which question they are about. While T3 does not list the thread, or the machine is not in Connections, the card stays open and an answer says why it cannot go out. A question or an approval of T3's own closes again once T3 does not wait for it, because nothing takes an answer then.

**A machine that is connected now.** What its agents passed over before that, and Dusk never stored, is read by the old rule. So connecting a machine brings no wave of old questions, and connecting it once more closes none that Dusk has.

## What stays

- One question at a time per thread on a linked machine. A second question takes the card of the first one away, and any words a person types in T3 count as the answer, also a question back. T3's list says that a person wrote before it shows the message. Without the history reader this holds for the threads of this computer as well. More than one would need another way to store linked asks.
- Words typed in T3 that name no question and were not typed under the newest one. They close nothing, and the card stays until it is answered or marked done.
- Words typed in T3 after the newest question of the talk was marked done on its card. They can be for that one or for an older one, and nothing tells which, so the older card stays.
- A closed question whose card was cleared away after 30 days. The reading then no longer knows that it was closed. No question that this rule reads can be that old in the first 30 days, and the repair comes before that, as a change of its own.
- An agent that lists all its open questions again in each closing block. When the list gets shorter, the older one can stay beside the newer one until it is marked done.
- A draft that came without a question. It leaves Comms with the next DONE of the thread, as before.
- A card that holds a draft and asks for more, when the draft is confirmed on the card itself. That closes the whole card, as before. The page has no way to answer the rest apart from the draft.
- A default without a time. It never counts as due.
- A question whose default was due closes when the agent goes on by itself and says DONE, also when it did not take the default.
- A question more than 500 messages back when Dusk was off for all of them. A sync reads no further back.
- The clocks of two machines. The first start is noted by this computer's clock, and a linked machine's messages have their own. A clock that is minutes off moves the start by minutes.
