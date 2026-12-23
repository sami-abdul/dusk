## Rules

The rule from the last change stands: refuse on facts, ask when something came after the draft, send otherwise. Nothing here reads meaning out of wording.

**A note is a record.** Before a note goes out, `dispatched_replies` gets a row with the draft's ID and, for a change, a hash of the note. A later try reads that row and looks in T3: by message ID when T3 gave one, else by the exact words since the row was made. The words name the draft, so equal words mean the same note.

- Found, and the operator was told it failed: finish as sent. Nothing is posted.
- Found, and the operator was told it was sent: a confirm finishes as sent, a change gets the question.
- Not found: post again, under the same record and as the same request. T3 takes a request ID once, so when it still takes the first one late, the two are one message. The `t3` command has no such ID, so it stays out for two minutes after a try without an answer.

**The hold is in memory.** The draft stays for 30 minutes after a question, and after a note that failed or got no answer. A note that goes through ends it. A restart in that time drops the hold, and the draft can still be confirmed because an archived draft is no longer refused. A column would add a state to clean up for a case that needs a DONE inside one sync, an unanswered question and a restart.

**Paired by ID.** A card holds the ID of the draft it shows. Only that draft moves with the card. Another draft of the same message stays in Comms. A card with a second ask stays open when its draft is archived in Comms, because that ask is still unanswered.

**What a DONE closes.** When the last message to the agent was a note about a draft, its DONE finishes every draft of the thread that had a note, and every ask except one whose message holds a draft without a note. So the second of two drafts waits, and an older version that was sent back does not stay behind. After any other message a DONE closes the whole thread, as before. A sync that took its list of notes before this one went out cannot tell what the DONE answers, so it leaves the thread's drafts to the next sync. On a real T3 with 80 threads on a busy machine a sync took 14 to 20 s, longer than the agent's answer.

**Which way a note goes.** A note goes over the connection to this device's T3. The `t3` command takes over when that connection is offline, is slow before it sends, or does not list the thread, as with a settled one. Once the message may have left, nothing sends it again.

## What stays, with numbers

- A replacement that lands between the last read and the post. The note now names the draft, so the agent knows which text went out, and the newer draft stays open in Comms. The gap was the start of the `t3` command: 0.8 s on a quiet machine, 4 to 9 s on a busy one. Over the connection T3 had the note 0.11 to 0.42 s after the last read, in 8 confirms on a busy machine.
- A first try through the `t3` command that lands after a second one was posted. Over the connection this cannot happen, because both are the same request. For the command, T3 has to stop for longer than 60 s inside the moment between its last answer and storing the message. T3 was stopped at 12 points between 450 and 1000 ms after the press: 4 tries got no answer in 60 s and never landed, 8 had already been sent and were answered as sent, none landed late.
- A T3 that hangs makes a confirm wait about 68 s for "no answer": 8 s on the connection, then 60 s in the command. The command stays, because it is the only way into a thread that is too slow to read over the connection.
- An answer in the operator's own words, on the card or in T3, closes the card and leaves the draft in Comms until the agent writes a new version or DONE. It is still the newest draft, and the operator may still send it.
- A finished message that changes its text. T3 has no such step for an agent's message: it changes only while it is written, when T3 recovers after a crash, and by a rollback.
- An ask at the end of a message that the agent was still writing when the operator wrote gets no Inbox card. The draft now shows in Comms. The ask rules serve every card and are not changed here.
